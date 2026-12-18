/* Isolated integration tests: PostgreSQL in memory, fake Stripe and fake email only. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { installCalls, normalizeCallPhone } = require('../dist/calls');
const U1='11111111-1111-4111-8111-111111111111', U2='22222222-2222-4222-8222-222222222222';
const requestId='44444444-4444-4444-8444-444444444444';

/** Small PostgREST-shaped adapter, backed by actual PostgreSQL rather than a copy of the booking logic. */
function client(pg) {
  const identifier=s=>{if(!/^[a-z_][a-z0-9_]*$/.test(s))throw Error('invalid_identifier');return '"'+s+'"';};
  return {
    from(table) {
      identifier(table);
      let columns='*',filters=[],sort=[],max,patch,singular=false,optional=false,head=false,count=false;
      const q={
        select(c,opts={}) { columns=c.split(',').map(identifier).join(',');head=!!opts.head;count=!!opts.count;return q; },
        eq(k,v){filters.push([k,'=',v]);return q;}, gte(k,v){filters.push([k,'>=',v]);return q;},
        in(k,v){filters.push([k,'in',v]);return q;},
        order(k,opts={}){sort.push(identifier(k)+(opts.ascending===false?' DESC':' ASC'));return q;},
        limit(n){max=n;return q;}, update(p){patch=p;return q;},
        single(){singular=true;return run();}, maybeSingle(){singular=true;optional=true;return run();},
        then(resolve,reject){return run().then(resolve,reject);},
      };
      async function run(){
        try{
          const args=[];const param=v=>{args.push(v);return '$'+args.length;};
          const set=patch?Object.entries(patch).map(([k,v])=>identifier(k)+'='+param(v)).join(','):'';
          const where=filters.map(([k,op,v])=>op==='in'?identifier(k)+' IN ('+v.map(param).join(',')+')':identifier(k)+op+param(v)).join(' AND ');
          let sql=patch?`UPDATE ${identifier(table)} SET ${set}`:`SELECT ${head?'count(*) AS count':columns} FROM ${identifier(table)}`;
          if(where)sql+=' WHERE '+where;
          if(!patch&&sort.length)sql+=' ORDER BY '+sort.join(',');
          if(!patch&&max)sql+=' LIMIT '+Number(max);
          if(patch)sql+=' RETURNING '+columns;
          const result=await pg.query(sql,args);
          if(singular&&result.rows.length!==1&&!(optional&&!result.rows.length))return {data:null,error:{message:'not_single'}};
          return {data:head?null:singular?(result.rows[0]??null):result.rows,error:null,...(count?{count:Number(result.rows[0]?.count??result.rows.length)}:{})};
        }catch(e){return {data:null,error:{message:e.message}};}
      }
      return q;
    },
    async rpc(name,args={}){
      try {const entries=Object.entries(args);const result=await pg.query(`SELECT ${identifier(name)}(${entries.map(([k],i)=>identifier(k)+'=> $'+(i+1)).join(',')}) AS value`,entries.map(([,v])=>v));return {data:result.rows[0].value,error:null};}
      catch(e){return {data:null,error:{message:e.message}};}
    },
  };
}
async function fixture({sos=true}={}){
 const pg=new PGlite();
 await pg.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE TABLE users(id uuid PRIMARY KEY,email text,name text);INSERT INTO users VALUES('${U1}','cliente@example.test','Camille'),('${U2}','autre@example.test','Nina');`);
 await pg.exec(fs.readFileSync('migrations/20261214_aura_calls.sql','utf8'));
 if(sos)await pg.exec(fs.readFileSync('migrations/20261217_sos_aura_offers.sql','utf8'));
 const db=client(pg), sessions=new Map(),checkoutRequests=[],emails=[];let emailFailure=false;
 const userFor=req=>{const match=(req.headers.cookie||'').match(/(?:^|;\s*)test_user=([a-f0-9-]+)/);return match?.[1];};
 const account={currentUser:async req=>{const id=userFor(req);return (await pg.query('SELECT id,email,name FROM users WHERE id=$1',[id||null])).rows[0]||null;}};
 let seq=0;
 const stripe={checkout:{sessions:{
   create:async (args,opts)=>{checkoutRequests.push({args,opts});const id='cs_test_call'+(++seq);sessions.set(id,{id,mode:'payment',currency:'eur',amount_total:args.line_items[0].price_data.unit_amount,payment_status:'unpaid',payment_intent:'pi_testcall'+seq,metadata:args.metadata});return {id,url:'https://checkout.stripe.com/c/pay/'+id};},
   retrieve:async id=>{if(!sessions.has(id))throw Error('unknown_session');return sessions.get(id);},
 }}};
 const app=express();app.use(express.json());app.use((req,_res,next)=>{req.session={admin:/(?:^|;\s*)test_admin=1(?:;|$)/.test(req.headers.cookie||'')};next();});
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const url='http://127.0.0.1:'+server.address().port;
 const calls=installCalls({db,stripe,account,appUrl:url,resend:{emails:{send:async (mail,opts)=>{if(emailFailure)return {error:{message:'simulated'}};emails.push({mail,opts});return {data:{id:'fake_mail'}};}}},emailFrom:'test@example.test',notifyEmail:'aura@example.test'});
 app.use('/api/calls',calls.router);
 app.get('/api/account/me',async(req,res)=>{const u=await account.currentUser(req);res.json({user:u?{...u,balance_seconds:0,created_at:new Date().toISOString()}:null,packages:[{id:'minutes_5',kind:'minutes',minutes:5,price_cents:500,name:'5 minutes'}],consultations:[],transactions:[],chat_sessions:[],welcome_offer:true});});
 for(const route of ['/api/account/login','/api/account/register'])app.post(route,(_req,res)=>{res.cookie('test_user',U1);res.json({success:true});});
 app.get('/api/chat/status',(_req,res)=>res.json({enabled:false,available:false,status:'offline'}));
 app.get('/__test/pay',(req,res)=>{const s=sessions.get(req.query.session);if(!s){res.status(404).end();return;}s.payment_status='paid';res.redirect('/appel?paiement='+s.id);});
 app.use(express.static(path.resolve('public'),{extensions:['html']}));
 async function req(route,body,user=U1,admin=false){const r=await fetch(url+'/api/calls'+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Cookie:(user?'test_user='+user:'')+(admin?';test_admin=1':'')},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,body:await r.json()};}
 const rpc=async(name,args)=>{const r=await db.rpc(name,args);if(r.error)throw Error(r.error.message);return r.data;};
 return {pg,db,calls,url,server,req,rpc,sessions,checkoutRequests,emails,setEmailFailure:v=>{emailFailure=v;},close:async()=>{await new Promise(r=>server.close(r));await pg.close();}};
}
function session(user=U1,id='cs_test_verified',amount=7000,offer){return {id,mode:'payment',currency:'eur',amount_total:amount,payment_status:'paid',payment_intent:'pi_'+id.replace(/_/g,''),metadata:{flow:'aura_call',user_id:user,duration_minutes:'30',...(offer?{offer}:{})}};}
async function main(){
 const f=await fixture();
 if(process.argv.includes('--serve')){
   for(const d of [2,3,4,9])for(const h of [7,12]){const start=new Date(Date.now()+d*86400000);start.setUTCHours(h,0,0,0);await f.rpc('aura_call_slot_add',{p_start:start.toISOString(),p_count:10});}await f.rpc('aura_call_settings_set',{p_enabled:true});
   console.log(JSON.stringify({port:f.server.address().port,user:U1}));
   process.on('SIGINT',()=>{void f.close().then(()=>process.exit());});return;
 }
 try{
  f.setEmailFailure(true);
  for(const [input,expected] of [['06 12 34 56 78','+33612345678'],['+33 (0)6 12 34 56 78','+33612345678'],['0032 470 12 34 56','+32470123456'],['+331234567',null],['06foo12345678',null],['++33612345678',null],['112',null]])assert.equal(normalizeCallPhone(input),expected);
  assert.equal((await f.req('/me',undefined,null)).status,401);
  assert.equal((await f.req('/admin',undefined,U1)).status,401);
  assert.equal((await f.req('/book',{phone:'0612345678'},null)).status,401);
  assert.equal((await f.req('/offer',undefined,null)).body.enabled,false);
  assert.equal((await f.req('/checkout',{request_id:requestId,accept_terms:true})).status,409);
  assert.equal((await f.req('/admin/settings',{enabled:'yes'},U1,true)).status,400);
  assert.equal((await f.req('/admin/settings',{enabled:true},U1,true)).status,200);
  assert.equal((await f.req('/checkout',{request_id:requestId})).status,400,'Purchase terms need an explicit acceptance');
  assert.equal((await f.req('/checkout',{request_id:requestId,accept_terms:true})).status,409,'No charge without an available slot');
  const start=new Date(Date.now()+2*86400000).toISOString();
  assert.equal((await f.req('/admin/slots',{starts_at:start,count:3},U1,true)).status,200);
  { // 18/12 : pas de réservation pour le jour même (heure de Paris)
    const day=d=>new Date(d).toLocaleDateString('en-CA',{timeZone:'Europe/Paris'});
    const soon=new Date(Date.now()+90*60000);
    if(day(soon)===day(new Date())){
      const {rows:[s]}=await f.pg.query("INSERT INTO aura_call_slots(starts_at,ends_at) VALUES($1,$1::timestamptz+interval '30 minutes') RETURNING id",[soon.toISOString()]);
      assert.ok(!(await f.req('/offer',undefined,null)).body.slots.some(x=>x.id===s.id),'Same-day slot hidden');
      assert.equal((await f.req('/book',{purchase_id:'00000000-0000-4000-8000-000000000001',slot_id:s.id,phone:'0612345678',accept_masked:true})).status,409,'Same-day slot refused');
      await f.pg.query('DELETE FROM aura_call_slots WHERE id=$1',[s.id]);
    }
    // 18/12 : le planning ne montre que les deux semaines à venir
    const far=new Date(Date.now()+16*86400000);far.setUTCHours(10,0,0,0);
    const {rows:[s]}=await f.pg.query("INSERT INTO aura_call_slots(starts_at,ends_at) VALUES($1,$1::timestamptz+interval '30 minutes') RETURNING id",[far.toISOString()]);
    assert.ok(!(await f.req('/offer',undefined,null)).body.slots.some(x=>x.id===s.id),'Slot beyond two weeks hidden');
    assert.equal((await f.req('/book',{purchase_id:'00000000-0000-4000-8000-000000000001',slot_id:s.id,phone:'0612345678',accept_masked:true})).status,409,'Slot beyond two weeks refused');
    await f.pg.query('DELETE FROM aura_call_slots WHERE id=$1',[s.id]);
  }
  const before=await f.pg.query('SELECT count(*) FROM aura_call_slots');
  assert.equal((await f.req('/admin/slots',{starts_at:new Date(Date.parse(start)+15*60000).toISOString(),count:3},U1,true)).status,409);
  assert.equal((await f.pg.query('SELECT count(*) FROM aura_call_slots')).rows[0].count,before.rows[0].count,'Overlap rejection is atomic');
  const slots=(await f.req('/offer',undefined,null)).body.slots;
  assert.equal(slots.length,3);assert.equal(JSON.stringify(slots).includes('phone'),false);
  assert.equal((await f.req('/checkout',{request_id:requestId,accept_terms:true,slot_id:'pas-un-uuid'})).status,400,'A malformed chosen slot is refused');
  assert.equal((await f.req('/checkout',{request_id:requestId,accept_terms:true,slot_id:'00000000-0000-4000-8000-000000000000'})).status,409,'A chosen slot that is not free never opens a payment');
  assert.equal(f.checkoutRequests.length,0,'No Stripe session for a slot that is already taken');
  assert.equal((await f.req('/checkout',{request_id:requestId,amount:1,accept_terms:true,slot_id:slots[0].id})).status,200);
  const checkout=f.checkoutRequests[0];assert.equal(checkout.args.metadata.slot_id,slots[0].id,'The chosen slot travels with the payment');assert.ok(checkout.opts.idempotencyKey.endsWith(slots[0].id),'Changing the slot never reuses a Stripe idempotency key');assert.equal(checkout.args.line_items[0].price_data.unit_amount,7000);assert.equal(checkout.args.line_items[0].quantity,1);assert.equal(checkout.args.metadata.flow,'aura_call');assert.ok(checkout.opts.idempotencyKey.includes(U1));
  assert.equal((await f.req('/confirm',{session_id:'cs_test_call1'})).body.paid,false);
  assert.equal((await f.req('/me')).body.available.length,0);
  await assert.rejects(f.calls.fulfill(session(U1,'cs_test_wrong',1)),/incohérent/);
  assert.equal(await f.calls.fulfill({...session(),payment_status:'unpaid'}),null);
  const purchase=await f.calls.fulfill(session());
  const repeated=await f.calls.fulfill(session());assert.equal(repeated.inserted,false);assert.equal(repeated.purchase_id,purchase.purchase_id);
  assert.equal((await f.req('/checkout',{request_id:requestId,accept_terms:true})).status,409,'Existing unused purchase prevents accidental repurchase');
  f.sessions.set('cs_test_verified',session());
  assert.equal((await f.req('/confirm',{session_id:'cs_test_verified'},U2)).status,404);
  assert.equal((await f.req('/confirm',{session_id:'cs_test_verified'})).body.paid,true);
  const purchase2=await f.calls.fulfill(session(U2,'cs_test_second'));
  assert.equal((await f.req('/book',{purchase_id:purchase.purchase_id,slot_id:slots[0].id,phone:'0612345678',accept_masked:true,early_execution:true},U2)).status,409,'Foreign purchase cannot be spent');
  assert.equal((await f.req('/book',{purchase_id:purchase.purchase_id,slot_id:slots[0].id,phone:'bad',accept_masked:true,early_execution:true})).status,400);
  assert.equal((await f.req('/book',{purchase_id:purchase.purchase_id,slot_id:slots[0].id,phone:'0612345678',accept_masked:false})).status,400);
  assert.equal((await f.req('/book',{purchase_id:purchase.purchase_id,slot_id:slots[0].id,phone:'0612345678',accept_masked:true})).status,409,'A call within 14 days requires express execution consent');
  const body=(p)=>({purchase_id:p,slot_id:slots[0].id,phone:'0612345678',accept_masked:true,early_execution:true});
  const race=await Promise.all([f.req('/book',body(purchase.purchase_id)),f.req('/book',body(purchase2.purchase_id),U2)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409],'Two requests for one slot produce one booking');
  const winningIndex=race.findIndex(r=>r.status===200),winner=winningIndex===0?U1:U2,winningPurchase=winningIndex===0?purchase:purchase2;
  const booking=race[winningIndex].body.booking;
  const adminSnapshot=await f.req('/admin',undefined,U1,true);
  assert.equal(adminSnapshot.status,200);
  assert.equal(adminSnapshot.body.bookings.find(b=>b.id===booking.id).phone,'+33612345678');
  assert.ok(adminSnapshot.body.bookings.find(b=>b.id===booking.id).customer.name);
  assert.equal(adminSnapshot.body.awaiting_booking,1);
  assert.equal((await f.req('/book',body(winningPurchase.purchase_id),winner)).body.booking.id,booking.id,'Retry returns the same booking');
  assert.equal((await f.req('/admin/slots/'+slots[0].id,{available:false},U1,true)).status,409);
  assert.equal((await f.req('/admin/bookings/'+booking.id,{status:'completed'},U1,true)).status,409,'Cannot complete a future call');
  assert.equal((await f.req('/offer',undefined,null)).body.slots.length,1,'The slot right after a booked call is closed');
  assert.equal((await f.req('/offer',undefined,null)).body.slots.some(s=>s.id===slots[1].id),false);
  { const loser=winner===U1?U2:U1,loserPurchase=winningIndex===0?purchase2:purchase;
    assert.equal((await f.req('/book',{...body(loserPurchase.purchase_id),slot_id:slots[1].id},loser)).status,409,'No two calls in a row'); }
  const other=(await f.req('/me',undefined,winner===U1?U2:U1)).body;assert.equal(other.bookings.length,0,'Customer data are isolated');
  assert.equal(JSON.stringify(other).includes('stripe_session_id'),false,'Private provider references are not exposed');
  assert.equal((await f.req('/admin/bookings/'+booking.id,{status:'cancelled'},U1,true)).status,200);
  assert.equal((await f.req('/me',undefined,winner)).body.available.length,1);
  assert.equal((await f.req('/offer',undefined,null)).body.slots.some(s=>s.id===slots[0].id),false,'Cancelled slot stays closed until Aura reopens it');
  assert.ok((await f.req('/offer',undefined,null)).body.slots.some(s=>s.id===slots[1].id),'Neighbour reopens once the call is cancelled');
  const rebook=await f.req('/book',{...body(winningPurchase.purchase_id),slot_id:slots[1].id},winner);assert.equal(rebook.status,200);
  await f.calls.refund({refunded:true,amount_refunded:7000,amount:7000,payment_intent:session(winner,winner===U1?'cs_test_verified':'cs_test_second').payment_intent});
  assert.equal((await f.req('/me',undefined,winner)).body.available.length,0,'Refunded call cannot be booked again');
  assert.equal((await f.req('/me',undefined,winner)).body.bookings.find(b=>b.id===rebook.body.booking.id).status,'cancelled');
  const earlyRefund=session(U1,'cs_test_earlyrefund');
  await f.calls.refund({refunded:true,amount_refunded:7000,amount:7000,payment_intent:earlyRefund.payment_intent});
  assert.equal((await f.calls.fulfill(earlyRefund)).status,'refunded','A refund arriving before the paid webhook must never create usable credit');
  await f.rpc('aura_call_settings_set',{p_enabled:false});
  await f.pg.exec(fs.readFileSync('migrations/20261214_aura_calls.sql','utf8'));
  await f.pg.exec(fs.readFileSync('migrations/20261217_sos_aura_offers.sql','utf8'));
  assert.equal((await f.req('/offer',undefined,null)).body.enabled,false,'Migration rerun preserves closed state and data');
  await f.calls.deliverNotifications();
  await f.pg.query("UPDATE aura_call_mail SET next_attempt_at=now() WHERE state='queued'");
  const claim=await f.rpc('aura_call_mail_claim',{});assert.ok(claim?.lease_token);
  await f.rpc('aura_call_mail_finish',{p_id:claim.id,p_token:'99999999-9999-4999-8999-999999999999',p_success:true});
  assert.equal((await f.pg.query('SELECT state FROM aura_call_mail WHERE id=$1',[claim.id])).rows[0].state,'processing','A stale worker cannot finish another lease');
  await f.rpc('aura_call_mail_finish',{p_id:claim.id,p_token:claim.lease_token,p_success:false});
  await f.pg.query("UPDATE aura_call_mail SET next_attempt_at=now(),state='queued',lease_until=NULL,lease_token=NULL");
  f.setEmailFailure(false);
  await f.calls.deliverNotifications();
  assert.ok(f.emails.length>0);assert.ok(f.emails.every(e=>e.opts.idempotencyKey.startsWith('aura-call-mail-')));
  const sentBefore=f.emails.length;await f.calls.deliverNotifications();assert.equal(f.emails.length,sentBefore,'Sent notifications are not replayed');
  assert.equal((await f.pg.query("SELECT has_function_privilege('anon','aura_call_book(uuid,uuid,uuid,text,boolean)','EXECUTE') AS allowed")).rows[0].allowed,false);
  const csrf=await fetch(f.url+'/api/calls/admin/settings',{method:'POST',headers:{'Content-Type':'application/json',Cookie:'test_admin=1',Origin:'https://foreign.invalid'},body:JSON.stringify({enabled:true})});assert.equal(csrf.status,403);
  assert.equal(new Date('2027-03-28T00:30:00Z').toLocaleTimeString('fr-FR',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit'}),'01:30');
  assert.equal(new Date('2027-03-28T01:00:00Z').toLocaleTimeString('fr-FR',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit'}),'03:00');
  // SOS Aura: two formulas, the amount must match the formula.
  const offers=(await f.req('/offer',undefined,null)).body.offers;
  assert.deepEqual(offers.map(o=>[o.id,o.price_cents]),[['ecoute',3000],['voyance',7000]]);
  await assert.rejects(f.calls.fulfill(session(U2,'cs_test_mismatch',3000,'voyance')),/incohérent/,'A 30 € payment cannot buy the 70 € formula');
  await assert.rejects(f.calls.fulfill(session(U2,'cs_test_mismatch2',7000,'ecoute')),/incohérent/);
  await assert.rejects(f.calls.fulfill(session(U2,'cs_test_other',5000,'ecoute')),/incohérent/);
  const sos=await f.calls.fulfill(session(U2,'cs_test_sos',3000,'ecoute'));assert.equal(sos.status,'paid');
  assert.equal((await f.req('/me',undefined,U2)).body.available.find(p=>p.id===sos.purchase_id).amount_cents,3000);
  await f.pg.exec(fs.readFileSync('migrations/20261217_sos_aura_offers.sql','utf8'));
  assert.equal((await f.pg.query('SELECT amount_cents FROM aura_call_purchases WHERE id=$1',[sos.purchase_id])).rows[0].amount_cents,3000,'Migration rerun keeps purchases');
  console.log('Calls: real PostgreSQL + HTTP integration passed (auth, fixed price, payment confirmation/idempotency, ownership, concurrent booking, overlap, cancellation, refund, persistence, notification leases and Paris daylight saving).');
 }finally{await f.close();}
}
async function sosCheckout(){
 // Before the SOS migration: only the 70 € formula is sold, and the 30 € one never opens a payment.
 const old=await fixture({sos:false});
 try{
  await old.rpc('aura_call_settings_set',{p_enabled:true});
  const start=new Date(Date.now()+2*86400000).toISOString();await old.req('/admin/slots',{starts_at:start,count:2},U1,true);
  const o=(await old.req('/offer',undefined,null)).body;assert.deepEqual(o.offers.map(x=>x.id),['voyance']);
  assert.equal((await old.req('/checkout',{request_id:requestId,accept_terms:true,slot_id:o.slots[0].id,offer:'ecoute'})).status,409);
  assert.equal(old.checkoutRequests.length,0,'No 30 € payment before the database accepts it');
 }finally{await old.close();}
 const f=await fixture();
 try{
  await f.rpc('aura_call_settings_set',{p_enabled:true});
  const start=new Date(Date.now()+2*86400000).toISOString();await f.req('/admin/slots',{starts_at:start,count:3},U1,true);
  const slots=(await f.req('/offer',undefined,null)).body.slots;
  assert.equal((await f.req('/checkout',{request_id:requestId,accept_terms:true,slot_id:slots[0].id,offer:'toString'})).status,400);
  assert.equal((await f.req('/checkout',{request_id:requestId,accept_terms:true,slot_id:slots[0].id,offer:'ecoute'})).status,200);
  const c=f.checkoutRequests[0];assert.equal(c.args.line_items[0].price_data.unit_amount,3000);assert.equal(c.args.metadata.offer,'ecoute');assert.match(c.args.line_items[0].price_data.product_data.name,/Copine/);
  const paid=f.sessions.get('cs_test_call1');paid.payment_status='paid';
  assert.equal((await f.req('/confirm',{session_id:'cs_test_call1'})).body.paid,true);
  const purchase=(await f.req('/me')).body.available[0];assert.equal(purchase.amount_cents,3000);
  const b=await f.req('/book',{purchase_id:purchase.id,slot_id:slots[0].id,phone:'0612345678',accept_masked:true,early_execution:true});assert.equal(b.status,200);
  assert.equal((await f.req('/me')).body.bookings[0].amount_cents,3000);
  assert.equal((await f.req('/admin',undefined,U1,true)).body.bookings[0].amount_cents,3000,'Aura sees the formula');
  await f.calls.deliverNotifications();
  assert.ok(f.emails.length>=3);assert.ok(f.emails.every(e=>e.mail.html.includes('SOS Aura Copine')),'Every e-mail names the 30 € formula');
  assert.ok(f.emails.some(e=>e.mail.html.includes('30 €')));
  assert.equal((await f.req('/checkout',{request_id:'55555555-5555-4555-8555-555555555555',accept_terms:true,slot_id:slots[1].id},U2)).status,409,'No payment for the slot right after a booked call');
  const c2=await f.req('/checkout',{request_id:'55555555-5555-4555-8555-555555555555',accept_terms:true,slot_id:slots[2].id},U2);assert.equal(c2.status,200);
  assert.equal(f.checkoutRequests[1].args.line_items[0].price_data.unit_amount,7000,'Without a choice, the 70 € formula is kept');
  console.log('SOS Aura: 30 € and 70 € formulas passed (gate before migration, price/formula match, booking, admin, e-mails).');
 }finally{await f.close();}
}
module.exports={fixture,client,session};
if(require.main===module)main().then(()=>process.argv.includes('--serve')?null:sosCheckout()).catch(e=>{console.error(e);process.exitCode=1;});
