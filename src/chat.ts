import { Router, Request, Response, NextFunction } from 'express';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import rateLimit from 'express-rate-limit';
import type { AccountModule } from './account';
import { aiConfig, aiCovering, aiStart, requestIdFor, typingRooms, aiHealth, generateSafe, giftSeconds, isRegular, randomGiftSeconds, roomGiftKey, closeStopped, clientTyping } from './ai';
import { cancelAiTurn, setAiPaused } from './ai-control';
import { draftViews, sendDraft, dismissDraft, retryDraft, closeOpenDrafts, DraftError } from './ai-draft';
import { readNotes, saveNotes } from './client-notes';

/** Il faut au moins 5 minutes sur le compteur pour lancer un chat. */
export const MIN_START_SECONDS=300;
export const MIN_START_MESSAGE='Afin qu’Aura puisse se connecter à votre énergie et procéder à un tirage pour répondre au mieux à vos demandes, il faut disposer d’au moins 5 minutes sur votre compteur pour lancer un chat.';

export function installChat(db: SupabaseClient, stripe: Stripe, appUrl: string, account?: AccountModule) {
 const router=Router();
 const enabled=()=>process.env.CHAT_ENABLED==='true';
 const wrap=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response,next:NextFunction)=>{fn(req,res).catch(next);};
 const check=(result:any)=>{if(result.error) throw new Error('Chat indisponible. Réessayez dans un instant.'); return result.data;};
 const visitorTokens=new WeakMap<Request,string>();
 const hash=(req:Request)=>{
  let token=visitorTokens.get(req);
  if(!token){
   const raw=(req.headers.cookie??'').split(';').map(s=>s.trim()).find(s=>s.startsWith('aura_chat='))?.slice(10)??'';
   const parts=raw.split('.');const candidate=parts[0]??'';const signature=parts[1]??'';
   const sign=(s:string)=>createHmac('sha256',process.env.CHAT_COOKIE_SECRET||process.env.ADMIN_PASSWORD!).update(s).digest('hex');
   if(/^[a-f0-9]{64}$/.test(candidate)&&/^[a-f0-9]{64}$/.test(signature)&&timingSafeEqual(Buffer.from(signature),Buffer.from(sign(candidate))))token=candidate;
   else token=randomBytes(32).toString('hex');
   visitorTokens.set(req,token);
   req.res!.cookie('aura_chat',token+'.'+sign(token),{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production'||!!process.env.RAILWAY_ENVIRONMENT,maxAge:365*24*60*60*1000,path:'/'});
  }
  return createHash('sha256').update(token).digest('hex');
 };
 // Compte obligatoire : un client ne voit que les conversations de son compte.
 const owner=async(req:Request)=>{const u=account?await account.currentUser(req):null;return {user:u,filter:'user_id.eq.'+(u?.id??'00000000-0000-0000-0000-000000000000')};};
 // Conversations rattachées à un compte : le temps disponible est le solde du compte.
 const withBalances=async(rooms:any[])=>{const ids=[...new Set(rooms.filter(r=>r.user_id).map(r=>r.user_id))];if(!ids.length)return rooms;
  const users=check(await db.from('users').select('id,balance_seconds').in('id',ids));const bal=new Map(users.map((u:any)=>[u.id,u.balance_seconds]));
  return rooms.map(r=>r.user_id?{...r,remaining_seconds:bal.get(r.user_id)??0}:r);};
 const admin=(req:Request,res:Response,next:NextFunction)=>{if(!req.session?.admin){res.status(401).json({error:'Connectez-vous à l’administration.'});return;}next();};
 router.use((_req,res,next)=>{res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');next();});
 // Statut choisi par Aura : il reste tel quel jusqu'à ce qu'elle le change, console ouverte ou non.
 // La colonne mode (migration 20261128d) garde « Occupée » ; sans elle, repli en mémoire.
 let lauraMode:'online'|'busy'='online';
 const chosenStatus=async():Promise<'online'|'busy'|'offline'>=>{
  let r:any=await db.from('chat_presence').select('available,mode').eq('id',true).single();
  if(r.error)r=await db.from('chat_presence').select('available').eq('id',true).single();
  const p=check(r);if(!p.available)return 'offline';
  return p.mode==='busy'||(p.mode===undefined&&lauraMode==='busy')?'busy':'online';
 };
 // online : disponible · busy : en consultation (choisi, ou automatique si un échange est en cours) · offline
 router.get('/status',wrap(async(_req,res)=>{
  if(!enabled()){res.json({enabled:false,available:false,status:'offline'});return;}
  let status=await chosenStatus();const available=status!=='offline';
  const aiLive=available&&await aiCovering(db);
  // Une conversation en cours (Aura ou l'IA) : « Occupée » pour les autres, une seule cliente à la fois.
  if(status==='online'){const {count}=await db.from('chat_rooms').select('id',{count:'exact',head:true}).eq('state','active');if((count??0)>0)status='busy';}
  res.json({enabled:true,available,status,ai_live:aiLive,from_cents_per_minute:60,ai:aiConfig().mode!=='off'});
 }));
 router.use((req,res,next)=>{if(!enabled()){res.status(503).json({error:'Le chat sera bientôt disponible.'});return;}
  if(req.method!=='GET' && req.get('origin') && req.get('origin')!==new URL(appUrl).origin){res.status(403).json({error:'Origine refusée.'});return;} next();
 });
 // Côté client, toutes les routes exigent un compte connecté (l'administration a sa propre protection).
 router.use((req,res,next)=>{
  if(req.path.startsWith('/admin')){next();return;}
  (account?account.currentUser(req):Promise.resolve(null)).then(u=>{
   if(!u){res.status(401).json({error:'Connectez-vous à votre compte pour écrire à Aura.',login:true});return;}
   next();
  }).catch(next);
 });
 const visitor=wrap(async(req,res)=>{
  const o=await owner(req);
  const rooms=check(await db.from('chat_rooms').select('id,name,state,remaining_seconds,created_at,user_id').or(o.filter).neq('state','ended').order('created_at',{ascending:false}));res.json(await withBalances(rooms));
 });
 router.get('/rooms',visitor);
 router.post('/rooms',rateLimit({windowMs:60000,max:5}),wrap(async(req,res)=>{
  const o=await owner(req);
  const name=(typeof req.body.name==='string'?req.body.name.trim():'')||(o.user?.name??'');
  if(!name || name.length>80){res.status(400).json({error:'Indiquez votre prénom (80 caractères maximum).'});return;}
  const room=check(await db.from('chat_rooms').insert({name,visitor_hash:hash(req),user_id:o.user?.id??null}).select('id,name,state,remaining_seconds,user_id').single());res.json((await withBalances([room]))[0]);
 }));
 router.param('id',(req,res,next,id)=>{
  if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id)){res.status(400).json({error:'Identifiant invalide.'});return;}
  owner(req).then(o=>db.from('chat_rooms').select('id').eq('id',id).or(o.filter).maybeSingle()).then(result=>{
   if(result.error){next(new Error('Chat indisponible'));return;}
   if(!result.data){res.status(404).json({error:'Conversation introuvable.'});return;} next();
  }).catch(next);
 });
 // Plus de reprise : dès qu'un échange s'arrête (pause, crédit épuisé, absence), la conversation est terminée.
 const act=async(id:string,actor:string,action:string,body?:string,request?:string)=>{
  const room=check(await db.rpc('chat_action',{p_room:id,p_actor:actor,p_action:action,p_body:body??null,p_request:request??null}));
  if(room?.state==='paused'&&await closeStopped(db,id))room.state='ended';
  return room;
 };
 // Console d'Aura : la conversation et, en mode proposition, la proposition de Grok pour le dernier message.
 const adminSnapshot=async(id:string)=>{
  const snap:any=await snapshot(id,'laura');
  if(snap.ai_mode==='draft'&&snap.room?.state==='active'){
   // Une proposition par message de la cliente ; la plus récente en dernier (ai_draft : ancienne console encore ouverte).
   snap.ai_drafts=await draftViews(db,snap.messages,!!snap.room.ai_paused);
   const latest=[...snap.messages].reverse().find((m:any)=>m.sender==='client'&&!/^\[\[/.test(m.body));
   snap.ai_draft=snap.ai_drafts.find((v:any)=>v.client_message_id===latest?.id)??null;
  }
  if(snap.room?.state==='ended')snap.end_gift_seconds=await settleEndGifts(id);
  // Notes d'Aura sur la cliente et résumé de sa dernière conversation (null : pas de compte ou migration absente).
  const userId=snap.room?.user_id??(await db.from('chat_rooms').select('user_id').eq('id',id).maybeSingle()).data?.user_id;
  snap.notes=await readNotes(db,userId);
  return snap;
 };
 // Demandes refusées par Aura : le client voit un message clair (gardé en mémoire 1 h, le temps qu'il le lise).
 const declined=new Map<string,number>();
 const wasDeclined=(id:string)=>{const at=declined.get(id);if(at&&Date.now()-at>3600000){declined.delete(id);return false;}return !!at;};
 const snapshot=async(id:string,actor:string)=>{
  const room=await act(id,actor,'heartbeat');
  const messages=check(await db.from('chat_messages').select('id,sender,body,created_at,ai').eq('room_id',id).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(500));
  // Aura a relancé un client silencieux : secondes restantes avant la fermeture automatique.
  const idle_left=null; // plus de fermeture automatique du client silencieux
  return {room,messages:messages.reverse(),typing:!room.ai_paused&&typingRooms.has(id),idle_left,...(actor==='laura'?{ai_mode:aiConfig().mode}:{})};
 };
 const older=async(req:Request,res:Response,id:string)=>{
  const before=String(req.query.before??'');const beforeId=String(req.query.before_id??'');
  if(!/^\d{4}-\d{2}-\d{2}T[0-9:.+Z-]+$/.test(before)||Number.isNaN(Date.parse(before))||!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(beforeId)){res.status(400).json({error:'Curseur invalide.'});return;}
  const data=check(await db.from('chat_messages').select('id,sender,body,created_at,ai').eq('room_id',id)
   .or('created_at.lt.'+before+',and(created_at.eq.'+before+',id.lt.'+beforeId+')')
   .order('created_at',{ascending:false}).order('id',{ascending:false}).limit(500));res.json(data.reverse());
 };
 // Le client n'a plus accès au contenu d'une conversation terminée (Aura le garde dans sa console).
 const clientSnapshot=async(id:string)=>{const snap:any=await snapshot(id,'client');
  // Minutes cachées pendant le chat : en fin de conversation elles sont ajoutées au compteur (« pour la prochaine fois »).
  snap.messages=snap.messages.filter((m:any)=>!END_GIFT_RE.test(m.body));
  if(snap.room?.state==='ended'){snap.messages=[];if(wasDeclined(id))snap.declined=true;snap.end_gift_seconds=await settleEndGifts(id);}return snap;};
 // Minutes offertes « pour la fin » : créditées une seule fois par pastille, dès que la conversation est terminée.
 const END_GIFT_RE=/^\[\[cadeau-fin:(\d+)\]\]$/;
 const settleEndGifts=async(id:string):Promise<number>=>{
  const room=(await db.from('chat_rooms').select('state,user_id').eq('id',id).maybeSingle()).data;
  if(!room||room.state!=='ended'||!room.user_id)return 0;
  const marks=check(await db.from('chat_messages').select('id,body').eq('room_id',id).like('body','[[cadeau-fin:%'));
  let total=0;
  for(const m of marks){const s=Number(END_GIFT_RE.exec(m.body)?.[1]??0);if(!s)continue;await giftSeconds(db,room.user_id,s,'cadeau-fin:'+m.id);total+=s;}
  return total;
 };
 // Filet : une conversation terminée sans que personne ne la rouvre reçoit quand même ses minutes.
 setInterval(()=>{(async()=>{
  const since=new Date(Date.now()-3*86400000).toISOString();
  const {data}=await db.from('chat_messages').select('room_id').like('body','[[cadeau-fin:%').gte('created_at',since).limit(200);
  for(const rid of new Set((data??[]).map((m:any)=>m.room_id)))await settleEndGifts(rid);
 })().catch(e=>console.error('Minutes de fin :',e?.message??e));},60000).unref?.();
 router.get('/rooms/:id/history',wrap(async(req,res)=>{
  const st=check(await db.from('chat_rooms').select('state').eq('id',String(req.params.id)).single());
  if(st.state==='ended'){res.json([]);return;}
  await older(req,res,String(req.params.id));
 }));
 router.get('/rooms/:id',wrap(async(req,res)=>{
  const id=String(req.params.id);
  if(req.query.typing==='1')clientTyping.set(id,Date.now()); // le client écrit : il est présent
  res.json(await clientSnapshot(id));
 }));
 // Le client termine la conversation : définitif (le temps est arrêté, plus de reprise ni de message).
 router.post('/rooms/:id/end',wrap(async(req,res)=>{
  const id=String(req.params.id);
  const cur=check(await db.from('chat_rooms').select('state,user_id,name,used_seconds').eq('id',id).single());
  let gift=0;
  if(cur.state!=='ended'){
   if(cur.state==='active')await act(id,'client','stop');
   const up=await db.from('chat_rooms').update({state:'ended',ended_at:new Date().toISOString()}).eq('id',id).neq('state','active');
   if(up.error){console.error('Fin de conversation (migration 20261129b ?):',up.error.message);res.json({...(await snapshot(id,'client')),ended_pending:true});return;}
  }
  // Habitué(e) : Aura offre 1 ou 2 minutes pour la prochaine fois, si rien n'a été offert pendant la conversation.
  const after=check(await db.from('chat_rooms').select('used_seconds').eq('id',id).single());
  if(cur.user_id&&(after.used_seconds??0)>=180&&await isRegular(db,{id,name:cur.name,user_id:cur.user_id})){
   const s=randomGiftSeconds();if(await giftSeconds(db,cur.user_id,s,roomGiftKey(id)))gift=s;
  }
  res.json({...(await clientSnapshot(id)),gift_seconds:gift});
 }));
 router.post('/rooms/:id/begin',rateLimit({windowMs:60000,max:10}),wrap(async(req,res)=>{
  const id=String(req.params.id);
  const st=check(await db.from('chat_rooms').select('state').eq('id',id).single());
  if(st.state==='ended'){res.status(409).json({error:'Cette conversation est terminée. Ouvrez une nouvelle conversation.'});return;}
  if(!await aiCovering(db)){res.status(409).json({error:'Aura va accepter l’échange depuis sa console.'});return;}
  const room=check(await db.from('chat_rooms').select('id,name,user_id,remaining_seconds').eq('id',id).single());
  // 5 minutes minimum pour lancer un échange (demande du 12/12).
  const [withBal]=await withBalances([room]);
  if((withBal.remaining_seconds??0)<MIN_START_SECONDS){res.status(409).json({error:MIN_START_MESSAGE,code:'min_balance'});return;}
  await act(id,'client','heartbeat');
  try{await aiStart(db,room);}catch(e:any){res.status(409).json({error:/déjà en conversation/.test(e.message)?'Aura termine un autre échange. Réessayez dans quelques minutes.':'Impossible de commencer : vérifiez votre crédit et réessayez.'});return;}
  res.json(await snapshot(id,'client'));
 }));
 router.post('/rooms/:id/stop',wrap(async(req,res)=>{res.json(await act(String(req.params.id),'client','stop'));}));
 const message=async(req:Request,res:Response,id:string,actor:string)=>{
  const body=typeof req.body.body==='string'?req.body.body.trim():'';
  if(!body || body.length>2000 || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(req.body.request_id??'')){res.status(400).json({error:'Message invalide (2 000 caractères maximum).'});return;}
  if(actor==='laura'){
   // Mode proposition : Aura répond elle-même sans couper Grok, qui proposera au prochain message.
   if(aiConfig().mode==='draft'){await act(id,'laura','send',body,req.body.request_id);await closeOpenDrafts(db,id);res.json(await adminSnapshot(id));return;}
   check(await db.rpc('chat_human_send',{p_room:id,p_body:body,p_request:req.body.request_id}));
   cancelAiTurn(id);
   res.json(await snapshot(id,'laura'));return;
  }
  res.json(await act(id,actor,'send',body,req.body.request_id));
 };
 const sendLimiter=rateLimit({windowMs:60000,max:40,standardHeaders:true,legacyHeaders:false});
 router.post('/rooms/:id/messages',sendLimiter,wrap(async(req,res)=>{await message(req,res,String(req.params.id),'client');}));
 router.post('/rooms/:id/checkout',rateLimit({windowMs:60000,max:5}),wrap(async(req,res)=>{
  const minutes=req.body.minutes;
  if(minutes!==12){res.status(400).json({error:'Le chat se prend par 12 minutes.'});return;}
  // Les minutes sont créditées sur le compte, au tarif des packs (table packages).
  const user=(await account!.currentUser(req))!;
  res.json({url:await account!.createCheckout(user,'minutes_'+minutes,{roomId:String(req.params.id),successUrl:appUrl+'/chat?payment={CHECKOUT_SESSION_ID}'})});
 }));
 async function credit(session:Stripe.Checkout.Session){
  const minutes=Number(session.metadata?.minutes);const room=session.metadata?.room_id;
  if(session.metadata?.service!=='live_chat' || session.payment_status!=='paid')return;
  if(!room || ![5,10,20].includes(minutes) || session.currency!=='eur' || session.amount_total!==minutes*100)throw new Error('Paiement chat incohérent');
  check(await db.rpc('chat_credit',{p_session:session.id,p_room:room,p_seconds:minutes*60}));
 }
 router.post('/payment',wrap(async(req,res)=>{
  if(typeof req.body.session_id!=='string'){res.status(400).json({error:'Paiement invalide.'});return;}
  const session=await stripe.checkout.sessions.retrieve(req.body.session_id);
  if(session.metadata?.flow==='account'){
   const user=account?await account.currentUser(req):null;
   if(!user||session.metadata.user_id!==user.id){res.status(404).json({error:'Paiement introuvable.'});return;}
   await account!.fulfill(session);res.json({paid:session.payment_status==='paid',room_id:session.metadata.room_id??null,welcome:await account!.welcomeFor(user.id,session.id)});return;
  }
  const r=check(await db.from('chat_rooms').select('id').eq('id',session.metadata?.room_id??'00000000-0000-0000-0000-000000000000').eq('visitor_hash',hash(req)).maybeSingle());
  if(!r){res.status(404).json({error:'Paiement introuvable.'});return;}
  await credit(session);res.json({paid:session.payment_status==='paid',room_id:r.id});
 }));
 router.use('/admin',admin);
 router.post('/admin/presence',wrap(async(req,res)=>{
  // { status: 'online' | 'busy' | 'offline' } (ou l'ancien format { available: boolean }).
  const s=req.body.status??(req.body.available===true?'online':req.body.available===false?'offline':null);
  if(!['online','busy','offline'].includes(s)){res.status(400).json({error:'Disponibilité invalide.'});return;}
  const available=s!=='offline';if(available)lauraMode=s;
  const row:any={available,heartbeat:new Date().toISOString()};
  const r=await db.from('chat_presence').update(available?{...row,mode:s}:row).eq('id',true);
  if(r.error)check(await db.from('chat_presence').update(row).eq('id',true));
  if(!available){
   const active=check(await db.from('chat_rooms').select('id').eq('state','active'));
   for(const r of active)await act(r.id,'laura','stop');
  }
  res.json({success:true});
 }));
 // Diagnostic de l'IA (console d’Aura) : ?probe=1 fait un vrai appel de test. Aucune clé n'est renvoyée.
 router.get('/admin/ai-health',wrap(async(req,res)=>{
  const cfg=aiConfig();
  const out:any={mode:cfg.mode,provider:cfg.provider,model:process.env.AI_MODEL||null,key_present:cfg.provider==='openai'?!!process.env.OPENAI_API_KEY:cfg.provider==='grok'?!!process.env.XAI_API_KEY:null,...aiHealth};
  // En mode test : montrer la valeur reçue (pas un secret) pour voir tout de suite une faute de frappe dans Railway.
  if(cfg.provider==='mock') out.provider_setting=process.env.AI_PROVIDER===undefined?'(absente)':JSON.stringify(process.env.AI_PROVIDER);
  if(req.query.probe==='1'){
   const t=Date.now();
   const now=new Date().toISOString();
   const c=(id:string,body:string)=>({id,sender:'client' as const,body,created_at:now});
   try{
    const greet=await generateSafe([],'Camille');
    const ask=await generateSafe([c('p1',"Bonjour, est-ce qu'il va revenir vers moi ?")],'Camille');
    const reading=await generateSafe([c('p2',"Bonjour, est-ce que Julien va revenir vers moi ? Il est né le 12/03/1990, on ne se parle plus depuis trois semaines.")],'Camille');
    out.probe={ok:true,ms:Date.now()-t,provider:greet.provider,greeting_new_client:greet.body,question_without_context:ask.body,reading:reading.body};
   }
   catch(e:any){out.probe={ok:false,ms:Date.now()-t,error:String(e?.message??e).slice(0,300)};}
  }
  res.json(out);
 }));
 router.get('/admin/presence',wrap(async(_req,res)=>{res.json({status:await chosenStatus()});}));
 // Battement de la console ouverte : nécessaire pour démarrer un échange, ne change jamais le statut.
 router.post('/admin/heartbeat',wrap(async(_req,res)=>{
  check(await db.from('chat_presence').update({heartbeat:new Date().toISOString()}).eq('id',true));res.json({success:true});
 }));
 router.get('/admin/rooms',wrap(async(_req,res)=>{
  const active=check(await db.from('chat_rooms').select('id').eq('state','active'));
  for(const r of active)await act(r.id,'laura','heartbeat');
  const list=await withBalances(check(await db.from('chat_rooms').select('id,name,state,remaining_seconds,created_at,client_seen,user_id').order('created_at',{ascending:false}).limit(200)));
  // Demande de consultation : client présent sur sa page (signal de moins de 45 s), au moins 5 min de crédit, pas encore accueilli.
  const now=Date.now();
  // Une cliente qui ouvre le tchat sans avoir payé (moins de 5 min de crédit) n'est pas une demande : la console ne la montre pas.
  res.json(list.filter((r:any)=>!(r.state==='waiting'&&(r.remaining_seconds??0)<300))
   .map((r:any)=>({...r,requesting:r.state==='waiting'&&(r.remaining_seconds??0)>=300&&!!r.client_seen&&now-Date.parse(r.client_seen)<45000})));
 }));
 // Admin uses :room rather than :id to avoid the visitor-only parameter hook.
 router.get('/admin/rooms/:room/history',wrap(async(req,res)=>{await older(req,res,String(req.params.room));}));
 router.get('/admin/rooms/:room',wrap(async(req,res)=>{
  res.json(await adminSnapshot(String(req.params.room)));
 }));
 router.post('/admin/rooms/:room/:action',wrap(async(req,res)=>{
  const action=String(req.params.action),id=String(req.params.room);
  if(action==='messages'){await message(req,res,id,'laura');return;}
  // Propositions de Grok : envoyer, supprimer, en demander une autre.
  if(action==='draft-send'||action==='draft-dismiss'||action==='draft-retry'){
   const cm=String(req.body.client_message_id??'');
   if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(cm)){res.status(400).json({error:'Proposition invalide.'});return;}
   try{
    if(action==='draft-send')await sendDraft(db,id,cm);
    else if(action==='draft-dismiss')await dismissDraft(db,id,cm);
    else await retryDraft(db,id,cm);
   }catch(e:any){if(e instanceof DraftError){res.status(e.status).json({error:e.message,snapshot:await adminSnapshot(id)});return;}throw e;}
   res.json(await adminSnapshot(id));return;}
  if(action==='ai'){if(typeof req.body.paused!=='boolean'){res.status(400).json({error:'Valeur invalide.'});return;}
   await setAiPaused(db,id,req.body.paused);res.json(await snapshot(id,'laura'));return;}
  if(action==='gift'){
   // Aura offre des minutes au client (1 à 30 min) : tout de suite, ou à la fin de la consultation.
   const minutes=Number(req.body.minutes);
   if(!Number.isInteger(minutes)||minutes<1||minutes>30){res.status(400).json({error:'Choisissez entre 1 et 30 minutes.'});return;}
   if(req.body.when==='end'){
    const room=check(await db.from('chat_rooms').select('user_id,state').eq('id',id).single());
    if(!room.user_id){res.status(400).json({error:'Ce client n’a pas de compte : offrez les minutes tout de suite.'});return;}
    check(await db.from('chat_messages').insert({room_id:id,sender:'laura',body:'[[cadeau-fin:'+minutes*60+']]',request_id:requestIdFor('gift-end:'+id+':'+Date.now())}));
    if(room.state==='ended')await settleEndGifts(id);
    res.json(await adminSnapshot(id));return;
   }
   const rpc=await db.rpc('chat_gift',{p_room:id,p_seconds:minutes*60});
   if(rpc.error){
    if(!/chat_gift|function|schema cache/i.test(rpc.error.message))throw new Error(rpc.error.message);
    // Repli sans la migration 20261129.
    const room=check(await db.from('chat_rooms').select('user_id,remaining_seconds').eq('id',id).single());
    if(room.user_id){const u=check(await db.from('users').select('balance_seconds').eq('id',room.user_id).single());
     check(await db.from('users').update({balance_seconds:u.balance_seconds+minutes*60,updated_at:new Date().toISOString()}).eq('id',room.user_id));
     await db.from('transactions').insert({user_id:room.user_id,kind:'adjustment',seconds_delta:minutes*60});}
    else check(await db.from('chat_rooms').update({remaining_seconds:room.remaining_seconds+minutes*60}).eq('id',id));
   }
   // Pastille verte « Aura vous a ajouté X minutes » dans la conversation du client.
   await db.from('chat_messages').insert({room_id:id,sender:'laura',body:'[[cadeau:'+minutes*60+']]',request_id:requestIdFor('gift:'+id+':'+Date.now())});
   res.json(await adminSnapshot(id));return;}
  if(action==='notes'){
   const notes=typeof req.body.notes==='string'?req.body.notes:'';
   if(notes.length>5000){res.status(400).json({error:'5 000 caractères maximum.'});return;}
   const room=check(await db.from('chat_rooms').select('user_id').eq('id',id).single());
   if(!room.user_id){res.status(400).json({error:'Ce client n’a pas de compte : pas de notes possibles.'});return;}
   await saveNotes(db,room.user_id,notes);res.json({notes:await readNotes(db,room.user_id)});return;}
  if(action==='decline'){
   // Aura ne peut pas prendre la demande : la conversation se ferme, rien n'a été décompté.
   const up=check(await db.from('chat_rooms').update({state:'ended',ended_at:new Date().toISOString()}).eq('id',id).in('state',['waiting','paused']).select('id'));
   if(!up.length){res.status(409).json({error:'Cette demande a déjà commencé ou est terminée.',snapshot:await adminSnapshot(id)});return;}
   declined.set(id,Date.now());res.json(await adminSnapshot(id));return;}
  if(!['start','stop'].includes(action)){res.status(400).json({error:'Action invalide.'});return;}
  // Pas de consultation sans paiement : une cliente en attente doit avoir au moins 5 minutes de crédit.
  if(action==='start'){
   const room=check(await db.from('chat_rooms').select('id,state,remaining_seconds,user_id').eq('id',id).maybeSingle());
   const [r]=room?await withBalances([room]):[null];
   if(r&&r.state==='waiting'&&(r.remaining_seconds??0)<300){res.status(402).json({error:"Cette cliente n'a pas encore payé : la consultation ne peut pas commencer."});return;}
  }
  // Mode proposition : Grok continue de proposer quand Aura accueille la cliente (sinon aucune proposition n'arrive).
  if(action==='start'&&aiConfig().mode!=='draft')await setAiPaused(db,id,true);
  res.json(await act(id,'laura',action));
 }));
 router.use((err:Error,_req:Request,res:Response,_next:NextFunction)=>{console.error('Chat:',err.message);res.status(503).json({error:'Action impossible. Vérifiez la connexion, le crédit et la présence des deux participants.'});});
 return {router,credit};
}
