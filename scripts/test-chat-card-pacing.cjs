const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {isCardDrawResult}=require('../dist/ai-brain');
const ai=require('../dist/ai');

test('card results are detected without slowing offers, questions, or unrelated cards',()=>{
  for(const text of ["J'ai la carte de la réflexion qui ressort sur lui",'J’ai tiré trois cartes pour cette question',
    'La carte du lien ressort', 'Je viens de retourner une carte'])assert.equal(isCardDrawResult(text),true,text);
  for(const text of ['Je vais tirer les cartes','Vous voulez un tirage ?', 'Tu peux tirer les cartes ?',
    'Merci pour le tirage', 'Ma carte bancaire ne fonctionne pas',"J'ai une carte cadeau",'Oui il va vous écrire'])
    assert.equal(isCardDrawResult(text),false,text);
});

test('first card result has a bounded target delay, ordinary replies retain their pacing',()=>{
  const normal=ai.replyDelayMs('ok','Oui',()=>0);
  assert.equal(normal,Math.max(3000,(3200+2*36+1600+3*112)*0.7*0.6));
  assert.equal(ai.replyDelayMs('ok',"J'ai la carte du lien",()=>0),15000);
  const long=ai.replyDelayMs('x'.repeat(1000),"J'ai la carte du lien "+'x'.repeat(1000),()=>0.999);
  assert.ok(long>=24000&&long<28000);
});

function fixture(onWait){
  const waits=[],sent=[];
  const turn={roomId:'test-cards',generation:0,controller:new AbortController()};
  const localRequire=createRequire(require.resolve('../dist/ai'));
  const module={exports:{}};
  const control={typingRooms:new Set(),clearAiTyping(){},
    aiTurnCurrent:async()=>!turn.controller.signal.aborted,
    waitAiTurn:async(_turn,ms)=>{waits.push(ms);await onWait?.(waits.length,turn);return !turn.controller.signal.aborted;},
    sendAiMessage:async(_db,_turn,body)=>{if(turn.controller.signal.aborted)return false;sent.push(body);return true;}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/ai'),'utf8')+'\nmodule.exports.testSendParts=sendParts;',{
    module,exports:module.exports,require:name=>name==='./ai-control'?control:localRequire(name),process,console,
    AbortController,setTimeout,clearTimeout,setInterval,clearInterval});
  return {waits,sent,turn,send:(parts,firstDelay=100,newMessage)=>module.exports.testSendParts({},turn,parts,'fixture',firstDelay,newMessage)};
}

test('a card announced in the second bubble waits longer, once per response',async()=>{
  const f=fixture();
  assert.equal(await f.send(['Il reste réservé',"J'ai la carte de la réflexion","J'ai la carte du lien"]),'sent');
  assert.equal(f.waits[0],100);
  assert.ok(f.waits[1]>=15000&&f.waits[1]<19000);
  assert.ok(f.waits[2]>=3000&&f.waits[2]<=9000,'A second card does not add another draw pause');
  assert.equal(f.sent.length,3);
});

test('slow generation is already counted; no extra full draw pause for the first bubble',async()=>{
  const f=fixture();
  const target=ai.replyDelayMs('ok',"J'ai la carte du lien",()=>0);
  await f.send(["J'ai la carte du lien"],target-22000);
  assert.equal(f.waits[0],-7000);
  assert.equal(f.sent.length,1);
});

test('human takeover during the draw pause prevents the remaining result',async()=>{
  const f=fixture((count,turn)=>{if(count===2)turn.controller.abort();});
  assert.equal(await f.send(['Je regarde votre question',"J'ai la carte du lien"]),'stopped');
  assert.deepEqual(f.sent,['Je regarde votre question']);
});

test('a new message before the first result requests regeneration without sending it',async()=>{
  const f=fixture();
  assert.equal(await f.send(["J'ai la carte du lien"],15000,async()=>true),'redo');
  assert.equal(f.sent.length,0);
});
