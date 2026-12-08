const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const { EmailAssistant, eligibleEmail, emailFingerprint, chooseExamples, styleExample, emailMessages, callEmailModel } = require('../dist/email-ai');
const { emailAiRouter } = require('../dist/email-ai-admin');
process.env.XAI_API_KEY = 'offline-test-key';
process.env.EMAIL_AI_ENABLED = 'true';
const clone = value => value == null ? value : structuredClone(value);
const fixture = (extra = {}) => ({ id:'11111111-1111-4111-a111-111111111111', service:'Réponse Oui / Non', amount:1, status:'submitted',
  name:'Camille Dupont', email:'camille@example.test', birthdate:'1990-01-02', person_concerned:'Maxime', message:'Vais-je retrouver un emploi ?',
  lang:'fr', submitted_at:'2026-12-05T10:00:00Z', created_at:'2026-12-05T09:00:00Z', response:null, ...extra });
const persona = () => ({ version:'v1', savedAt:'2026-12-05T09:00:00Z', sourceBefore:'2026-12-05T09:00:00Z', sourceCount:2,
  counts:{'Réponse Oui / Non':1,'Consultation Ressenti':1}, persona:'Ton chaleureux, direct, concret. '.repeat(15), examples:[
    { id:'old-yes', service:'Réponse Oui / Non', lang:'fr', question:'Vais-je retrouver un emploi ?', answer:'Bonjour, le projet semble avancer. Courage :)' },
    { id:'old-reading', service:'Consultation Ressenti', lang:'fr', question:'Ma situation professionnelle ?', answer:'Une réponse plus détaillée.' }
  ] });
class MemoryStore {
  files = new Map([['persona/current.json', persona()]]);
  async read(path) { return clone(this.files.get(path) || null); }
  async write(path, value, create = false) { if (create && this.files.has(path)) return false; this.files.set(path, clone(value)); return true; }
  async latest(folder) { const key = [...this.files.keys()].filter(k => k.startsWith(folder + '/')).sort().at(-1); return key ? this.read(key) : null; }
}
function database(rows) {
  return { from(table) {
    assert.equal(table, 'consultations');
    let filtered = [...rows], count;
    const q = {
      select(columns) { assert.notEqual(columns,'*'); return q; },
      eq(k,v) { filtered = filtered.filter(r => r[k] === v); return q; },
      neq(k,v) { filtered = filtered.filter(r => r[k] !== v); return q; },
      lt(k,v) { filtered = filtered.filter(r => r[k] != null && r[k] < v); return q; },
      in(k,v) { filtered = filtered.filter(r => v.includes(r[k])); return q; },
      not(k,_op,v) { filtered = filtered.filter(r => r[k] !== v); return q; },
      order(k, options = {}) { filtered.sort((a,b) => String(a[k]).localeCompare(String(b[k])) * (options.ascending === false ? -1 : 1)); return q; },
      range(a,b) { filtered = filtered.slice(a,b+1); return q; },
      limit(n) { count=n; return q; },
      async maybeSingle() { return { data:clone(filtered[0] || null), error:null }; },
      then(resolve,reject) { return Promise.resolve({ data:clone(count ? filtered.slice(0,count) : filtered), error:null }).then(resolve,reject); },
      update() { throw new Error('An AI draft must never publish a response'); },
      insert() { throw new Error('An AI draft must never create a consultation'); },
    };
    return q;
  } };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve=r; }); return { promise, resolve }; };

test('only submitted email services are eligible, including the reading promotion', () => {
  assert.ok(eligibleEmail(fixture()));
  assert.ok(eligibleEmail(fixture({ service:'Consultation Ressenti', amount:10 })));
  assert.ok(eligibleEmail(fixture({ service:'Consultation Ressenti', amount:5 })));
  for (const extra of [{status:'paid'}, {status:'answered'}, {service:'Chat'}, {message:' '}]) assert.equal(eligibleEmail(fixture(extra)),false);
  assert.notEqual(emailFingerprint(fixture()), emailFingerprint(fixture({message:'Autre question'})));
});

test('examples are scrubbed, selected by service, and kept separate from current client facts', () => {
  const c = fixture({ message:'Camille Dupont 02/01/1990 camille@example.test demande pour Maxime', response:'Bonjour Camille, pour Maxime voici ma réponse' });
  const e = styleExample(c);
  assert.doesNotMatch(JSON.stringify(e), /Camille|Dupont|Maxime|1990|camille@example/);
  assert.equal(chooseExamples(persona(), fixture()).length,1);
  assert.equal(chooseExamples(persona(), fixture({ service:'Consultation Ressenti' }))[0].id,'old-reading');
  const messages = emailMessages(persona(), fixture());
  assert.match(messages[0].content,/BROUILLON privé/);
  assert.match(messages[1].content,/CONSULTATION À TRAITER/);
  assert.doesNotMatch(messages[1].content,/old-reading/);
  // An old question answered today: the model knows both dates and never places a prediction in a past month.
  const late = emailMessages(persona(), fixture({ submitted_at:'2026-09-21T05:44:15Z' }), [], new Date('2026-12-05T12:00:00Z'));
  assert.match(late[0].content,/5 décembre 2026/);
  assert.match(late[1].content,/écrit le 21 septembre 2026/);
  assert.match(late[1].content,/jamais dans un mois déjà passé/);
  // A real reading: the fixed rules ask for a clear answer, never a refusal or a reminder that it is only a feeling.
  assert.match(late[0].content,/Réponds à chaque question posée/);
  assert.doesNotMatch(late[0].content,/marge d'incertitude/);
});

test('each offer gets its own prompt, its own persona section and only its own past answers', () => {
  const sections = '# Persona\n\n## Traits communs\nVoix chaleureuse.\n\n## Section A — Réponse Oui / Non (1 €)\nTranche net, une haleine.\n\n'
    + '## Section B — Consultation Ressenti (10 €)\nGuidance développée par pans.\n\n## Synthèse d’usage\nGarde-fous.';
  const p = { ...persona(), persona: sections, examples: [
    ...Array.from({ length: 12 }, (_, i) => ({ id:`yn${i}`, service:'Réponse Oui / Non', lang:'fr', question:'Va-t-il revenir ?', answer:`REPONSE_UN_EURO_${i}` })),
    ...Array.from({ length: 12 }, (_, i) => ({ id:`rs${i}`, service:'Consultation Ressenti', lang:'fr', question:'Que ressent-il ?', answer:`REPONSE_RESSENTI_${i}` })) ] };
  const yn = emailMessages(p, fixture()), rs = emailMessages(p, fixture({ service:'Consultation Ressenti', amount:5 }));
  assert.match(yn[0].content, /OFFRE À TRAITER : RÉPONSE OUI \/ NON À 1 €/);
  assert.match(yn[0].content, /Tranche net/); assert.doesNotMatch(yn[0].content, /Guidance développée par pans/);
  assert.match(yn[0].content, /Voix chaleureuse/); assert.match(yn[0].content, /Garde-fous/);
  assert.match(rs[0].content, /OFFRE À TRAITER : CONSULTATION RESSENTI À 10 €/);
  assert.match(rs[0].content, /Guidance développée par pans/); assert.doesNotMatch(rs[0].content, /Tranche net/);
  assert.equal((yn[1].content.match(/REPONSE_UN_EURO_/g) || []).length, 8); assert.doesNotMatch(yn[1].content, /REPONSE_RESSENTI_/);
  assert.equal((rs[1].content.match(/REPONSE_RESSENTI_/g) || []).length, 5); assert.doesNotMatch(rs[1].content, /REPONSE_UN_EURO_/);
  assert.match(yn[1].content, /VRAIES RÉPONSES D'AURA .*« Réponse Oui \/ Non \(1 €\) »/);
  // Persona réécrite dans l'admin sans sections : gardée entière.
  assert.match(emailMessages(persona(), fixture())[0].content, /Ton chaleureux/);
});

test('two servers claim one generation and reuse the saved draft after restart', async () => {
  const c=fixture(), store=new MemoryStore(), gate=deferred(); let calls=0;
  const model=async () => { calls++; await gate.promise; return 'Bonjour, voici une proposition.'; };
  const a=new EmailAssistant(database([c]),store,model), b=new EmailAssistant(database([c]),store,model);
  await Promise.all([a.request(c),b.request(c)]);
  gate.resolve(); await Promise.all([a.settled(),b.settled()]);
  assert.equal(calls,1); assert.equal((await a.draft(c)).status,'ready');
  await new EmailAssistant(database([c]),store,model).request(c);
  assert.equal(calls,1); assert.equal(c.response,null); assert.equal(c.status,'submitted');
});

test('client history is found by email (both fields, any case), includes later answers and keeps the 8 latest', async () => {
  const c=fixture({ email:'Camille@Example.test', customer_email:'Camille@Example.test' });
  const past=Array.from({length:10},(_,i)=>fixture({ id:'past-'+i, status:'answered', email:i%2?'camille@example.test':'other@x.test',
    customer_email:i%2?null:'camille@example.test', message:'Question '+i, response:'Réponse '+i, answered_at:`2026-${String(i+1).padStart(2,'0')}-15T10:00:00Z` }));
  const stranger=fixture({ id:'stranger', status:'answered', email:'someone@else.test', response:'Autre cliente', answered_at:'2026-11-30T10:00:00Z' });
  let prompt='';
  const a=new EmailAssistant(database([c,...past,stranger]),new MemoryStore(),async messages=>{ prompt=messages[1].content; return 'Brouillon'; });
  await a.request(c); await a.settled();
  const d=await a.draft(c);
  assert.equal(d.previousCount,8);
  assert.match(prompt,/Réponse 9/,'An answer given after her question was submitted is included');
  assert.doesNotMatch(prompt,/Réponse 1"/,'Only the 8 latest exchanges');
  assert.doesNotMatch(prompt,/Autre cliente/);
});

test('an expired worker cannot replace a newer draft', async () => {
  const c=fixture(), store=new MemoryStore(), gate=deferred();
  const a=new EmailAssistant(database([c]),store,async()=>{ await gate.promise; return 'Ancienne proposition'; });
  await a.request(c);
  const path=a.folder(c)+'/00000001.json';
  store.files.get(path).startedAt=new Date(Date.now()-600000).toISOString();
  const b=new EmailAssistant(database([c]),store,async()=> 'Nouvelle proposition');
  await b.request(c); await b.settled();
  gate.resolve(); await a.settled();
  assert.equal((await a.draft(c)).revision,2);
  assert.equal((await a.draft(c)).body,'Nouvelle proposition');
});

test('answering manually or changing the question while Grok works discards the old result', async () => {
  for (const change of [c=>{c.status='answered';c.response='Réponse humaine';},c=>{c.message='Une nouvelle question';}]) {
    const c=fixture(), store=new MemoryStore(), gate=deferred();
    const a=new EmailAssistant(database([c]),store,async()=>{ await gate.promise; return 'Brouillon'; });
    await a.request(clone(c)); const originalFolder=a.folder(c);
    change(c); gate.resolve(); await a.settled();
    assert.equal((await store.latest(originalFolder)).status,'discarded');
  }
});

test('provider failures persist, do not loop or prevent an explicit retry', async () => {
  const c=fixture(), store=new MemoryStore(); let calls=0;
  const a=new EmailAssistant(database([c]),store,async()=>{ calls++; if(calls===1) throw new Error('Grok indisponible'); return 'Nouvelle réponse'; });
  await a.request(c); await a.settled();
  assert.equal((await a.draft(c)).status,'error');
  await a.request(c); assert.equal(calls,1);
  await assert.rejects(a.request(c,true,0),/nouveau brouillon/);
  await a.request(c,true,1); await a.settled();
  assert.equal((await a.draft(c)).body,'Nouvelle réponse');
});

test('persona initialization includes all human answers and keeps the frozen archive', async () => {
  const rows=Array.from({length:503},(_,i)=>fixture({id:String(i),status:'answered',answered_at:'2026-01-01',response:'Réponse historique assez longue numéro '+i}));
  const store=new MemoryStore(); store.files.clear(); let input='';
  const a=new EmailAssistant(database(rows),store,async messages=>{input+=messages[1].content; return persona().persona;});
  const p=await a.buildPersona();
  assert.equal(p.sourceCount,503); assert.match(input,/numéro 502/);
  rows.push(fixture({id:'later',status:'answered',answered_at:'2026-12-06',response:'Réponse générée ultérieurement'}));
  assert.equal((await a.buildPersona()).sourceCount,503);
  await a.savePersona('Style modifié '.repeat(40),p.version);
  assert.equal((await a.persona()).sourceCount,503);
});

test('Grok errors and truncated output fail without exposing provider response details', async () => {
  const original=global.fetch;
  try {
    global.fetch=async()=>({ok:false,status:401,json:async()=>({error:'secret'})});
    await assert.rejects(callEmailModel([],1000),e=>/HTTP 401/.test(e.message)&&!e.message.includes('secret'));
    global.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'length',message:{content:'unfinished'}}]})});
    await assert.rejects(callEmailModel([],1000),/incomplète/);
  } finally { global.fetch=original; }
});

test('all email AI endpoints require admin authentication; invalid and answered requests are rejected', async () => {
  const c=fixture({status:'answered'}), a=new EmailAssistant(database([c]),new MemoryStore(),async()=> 'unused');
  const app=express(); app.use(express.json());
  app.use('/ai',emailAiRouter(a,(req,res,next)=>req.headers['x-test-admin']==='yes'?next():res.sendStatus(401)));
  const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
  const url=`http://127.0.0.1:${server.address().port}/ai`;
  try {
    for (const [path,method] of [['/drafts','GET'],['/persona','GET'],['/persona','PUT'],['/persona/build','POST'],['/drafts/'+c.id,'POST']]) {
      assert.equal((await fetch(url+path,{method})).status,401);
    }
    assert.equal((await fetch(url+'/drafts/bad',{method:'POST',headers:{'x-test-admin':'yes','Content-Type':'application/json'},body:'{"revision":0}'})).status,400);
    assert.equal((await fetch(url+'/drafts/'+c.id,{method:'POST',headers:{'x-test-admin':'yes','Content-Type':'application/json'},body:'{"revision":0}'})).status,409);
  } finally { await new Promise(r=>server.close(r)); }
});

test('admin polling, filtering, reload and regeneration preserve human edits; sending freezes the editor', async () => {
  const c=fixture(), elements=new Map(), listeners={}, storage=new Map();
  const node=()=>({value:'',textContent:'',hidden:false,disabled:false,style:{},scrollHeight:180});
  for(const name of ['resp','draft-status','draft-retry','draft-use','draft-preview','draft-body','send-response']) elements.set(name+'-'+c.id,node());
  let state={revision:1,status:'ready',body:'Proposition initiale',exampleCount:6};
  const document={hidden:false,getElementById:id=>elements.get(id)||null,addEventListener:(name,fn)=>{listeners[name]=fn;}};
  const sessionStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const context={window:{},document,sessionStorage,setInterval:()=>0,Date,Map,Set,console,confirm:()=>true,alert:()=>{},
    fetch:async(_url,options)=>({ok:true,status:200,json:async()=>options?{draft:state}:{enabled:true,drafts:{[c.id]:state}}})};
  vm.createContext(context); const code=fs.readFileSync('public/email-drafts.js','utf8');
  vm.runInContext(code,context); let ui=context.window.EmailDrafts;
  ui.mount([c]); await new Promise(r=>setImmediate(r));
  assert.equal(elements.get('resp-'+c.id).value,'Proposition initiale');
  elements.get('resp-'+c.id).value='Retouche humaine';
  listeners.input({target:{id:'resp-'+c.id,value:'Retouche humaine'}});
  ui.mount([c]); assert.equal(elements.get('resp-'+c.id).value,'Retouche humaine');
  state={...state,revision:2,body:'Autre proposition'};
  await ui.regenerate(c.id);
  assert.equal(elements.get('resp-'+c.id).value,'Retouche humaine');
  assert.equal(elements.get('draft-use-'+c.id).hidden,false);
  // Reload in the same authenticated tab restores the editor from session storage.
  elements.get('resp-'+c.id).value=''; vm.runInContext(code,context); ui=context.window.EmailDrafts;
  ui.mount([c]); await new Promise(r=>setImmediate(r));
  assert.equal(elements.get('resp-'+c.id).value,'Retouche humaine');
  assert.equal(ui.beginSend(c.id),true); assert.equal(ui.beginSend(c.id),false);
  assert.equal(elements.get('resp-'+c.id).disabled,true);
  ui.endSend(c.id); assert.equal(elements.get('resp-'+c.id).disabled,false);
});

test('admin and persona inline scripts are syntactically valid', () => {
  for (const path of ['public/admin.html','public/email-persona.html']) {
    const html=fs.readFileSync(path,'utf8');
    for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) new vm.Script(match[1],{filename:path});
  }
});
