const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { aiCovering } = require('../dist/ai');
const { aiTurn, cancelAiTurn, clearAiTyping, typingRooms, waitAiTurn, sendAiMessage, setAiPaused, aiTurnCurrent } = require('../dist/ai-control');

async function run() {
  const savedMode = process.env.AI_MODE;
  process.env.AI_MODE = 'auto';
  let present = true;
  const presenceDb = { from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { available: present, heartbeat: new Date().toISOString() } }) }) }) }) };
  assert.equal(await aiCovering(presenceDb), true, 'Opening Aura’s console keeps automatic coverage available');
  present = false;
  assert.equal(await aiCovering(presenceDb), false, 'An offline status still prevents new automatic consultations');
  process.env.AI_MODE = 'draft';
  assert.equal(await aiCovering(presenceDb), false);
  if (savedMode === undefined) delete process.env.AI_MODE; else process.env.AI_MODE = savedMode;
  const rooms = new Map([
    ['first', { state: 'active', ai_paused: false, ai_generation: 0 }],
    ['other', { state: 'active', ai_paused: false, ai_generation: 0 }],
  ]);
  const sent = [];
  const db = {
    from() {
      let id;
      const q = { select() { return q; }, eq(_column, value) { id = value; return q; }, async single() { return { data: { ...rooms.get(id) } }; } };
      return q;
    },
    async rpc(name, args) {
      const r = rooms.get(args.p_room);
      if (name === 'chat_ai_control') {
        if (r.ai_paused !== args.p_paused) r.ai_generation++;
        r.ai_paused = args.p_paused;
        return { data: { ...r } };
      }
      assert.equal(name, 'chat_ai_send_guarded', 'All automated messages use the database guard');
      const accepted = !r.ai_paused && r.state === 'active' && r.ai_generation === args.p_generation;
      if (accepted) sent.push(args);
      return { data: { sent: accepted } };
    },
  };
  const old = aiTurn('first', 0), other = aiTurn('other', 0);
  typingRooms.add('first'); typingRooms.add('other');
  const waiting = waitAiTurn(old, 60000);
  await setAiPaused(db, 'first', true);
  assert.equal(await waiting, false, 'Taking over interrupts a pending typing delay immediately');
  assert.equal(typingRooms.has('first'), false);
  assert.equal(typingRooms.has('other'), true, 'Other conversations keep running');
  assert.equal(await aiTurnCurrent(db, old), false);
  assert.equal(await sendAiMessage(db, old, 'Stale reply', 'old'), false);
  assert.equal(await sendAiMessage(db, other, 'Other reply', 'other'), true);
  await setAiPaused(db, 'first', false);
  const resumed = aiTurn('first', rooms.get('first').ai_generation);
  assert.equal(await sendAiMessage(db, old, 'Reply prepared before takeover', 'old-again'), false, 'A rapid pause/resume never revives an old reply');
  assert.equal(await aiTurnCurrent(db, resumed), true);
  const staleTick = aiTurn('first', 0);
  assert.equal(staleTick.controller.signal.aborted, true);
  assert.equal(resumed.controller.signal.aborted, false, 'An old worker tick cannot cancel a newer turn');
  typingRooms.add('first'); clearAiTyping(old);
  assert.equal(typingRooms.has('first'), true, 'Old cleanup cannot erase a newer typing indicator');
  assert.equal(await sendAiMessage(db, resumed, 'Fresh reply', 'new'), true);
  // A worker on another process has no local cancellation signal: its captured generation is still checked in the RPC.
  const remoteOld = { roomId: 'first', generation: 0, controller: new AbortController() };
  assert.equal(await sendAiMessage(db, remoteOld, 'Remote stale reply', 'remote'), false);
  assert.deepEqual(sent.map(s => s.p_body), ['Other reply', 'Fresh reply']);
  const failingDb = { rpc: async () => ({ error: { message: 'Unavailable' } }) };
  await assert.rejects(() => setAiPaused(failingDb, 'first', true), /Unavailable/);
  assert.equal(await aiTurnCurrent(db, resumed), true, 'A rejected control request does not cancel the active turn');
  cancelAiTurn('first'); cancelAiTurn('other');
  await workerWhileObserving();
  await workerOneReplyAtATime();
  await workerSilentClient();
  console.log('AI control: pending delay cancellation, room isolation, rapid resume, stale reply guard, typing ownership, failed control and one reply at a time passed.');
}

async function workerWhileObserving() {
  const control = require('../dist/ai-control');
  const localRequire = createRequire(require.resolve('../dist/ai'));
  const module = { exports: {} }, sends = [];
  let drafts = 0;
  const room = { id: 'observed', name: 'Camille', state: 'active', ai_paused: false, ai_generation: 0, segment_seconds: 0 };
  const db = {
    from(table) {
      const filters = [];
      const rows = () => table === 'chat_presence' ? [{ id: true, available: true, heartbeat: new Date().toISOString() }]
        : table === 'chat_rooms' ? [room].filter(r => filters.every(([key, value]) => r[key] === value))
        : table === 'chat_messages' ? [{ id: 'question', sender: 'client', body: 'Bonjour, je voudrais parler de mon travail', created_at: new Date(Date.now() - 15000).toISOString() }] : [];
      const q = { select() { return q; }, eq(k,v) { filters.push([k,v]); return q; }, order() { return q; }, limit() { return q; },
        single: async () => ({ data: rows()[0] }), maybeSingle: async () => ({ data: rows()[0] || null }),
        upsert: async () => { drafts++; return {}; }, then(resolve, reject) { return Promise.resolve({ data: rows() }).then(resolve, reject); } };
      return q;
    },
    async rpc(name, args) {
      if (name === 'chat_action') return { data: { ...room } };
      assert.equal(name, 'chat_ai_send_guarded'); sends.push(args); return { data: { sent: true } };
    },
  };
  const sandbox = { module, exports: module.exports,
    require: name => name === './ai-control' ? { ...control, waitAiTurn: async () => true } : localRequire(name),
    process: { env: { AI_MODE: 'auto', AI_PROVIDER: 'mock' } }, console: { log() {}, error: console.error },
    setInterval: () => ({ unref() {} }), setTimeout() {}, clearTimeout() {}, AbortController,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/ai'), 'utf8'), sandbox);
  await sandbox.module.exports.startAiWorker(db).tick();
  for (let i = 0; i < 250; i++) await Promise.resolve();
  assert.ok(sends.length > 0, 'Bot still sends replies while Aura observes with a fresh console heartbeat');
  assert.equal(drafts, 0, 'Opening the console does not switch the automatic worker to draft mode');
  control.cancelAiTurn('observed');
}
/** Cliente silencieuse depuis plusieurs minutes : Aura attend, sans « vous êtes toujours là ? » ni fermeture automatique. */
async function workerSilentClient() {
  const control = require('../dist/ai-control');
  const localRequire = createRequire(require.resolve('../dist/ai'));
  const module = { exports: {} }, calls = [];
  const room = { id: 'silent', name: 'Camille', state: 'active', ai_paused: false, ai_generation: 0, segment_seconds: 0, remaining_seconds: 1200 };
  const at = (ago) => new Date(Date.now() - ago).toISOString();
  const msgs = [{ id: 'c1', sender: 'client', body: 'Il va revenir ?', created_at: at(240000) }, { id: 'l1', sender: 'laura', body: 'Oui je le vois revenir courant janvier', created_at: at(220000) }];
  const db = {
    from(table) {
      const filters = [];
      const rows = () => table === 'chat_presence' ? [{ id: true, available: true, heartbeat: new Date().toISOString() }]
        : table === 'chat_rooms' ? [room].filter(r => filters.every(([key, value]) => r[key] === value))
        : table === 'chat_messages' ? [...msgs].reverse() : [];
      const q = { select() { return q; }, eq(k,v) { filters.push([k,v]); return q; }, order() { return q; }, limit() { return q; }, in() { return q; }, gt() { return q; }, lt() { return q; }, neq() { return q; },
        single: async () => ({ data: rows()[0] }), maybeSingle: async () => ({ data: rows()[0] || null }),
        upsert: async () => ({}), then(resolve, reject) { return Promise.resolve({ data: rows() }).then(resolve, reject); } };
      return q;
    },
    async rpc(name, args) { calls.push([name, args]); return name === 'chat_action' ? { data: { ...room } } : { data: { sent: true } }; },
  };
  const sandbox = { module, exports: module.exports,
    require: name => name === './ai-control' ? { ...control, waitAiTurn: async () => true } : localRequire(name),
    process: { env: { AI_MODE: 'auto', AI_PROVIDER: 'mock' } }, console: { log() {}, error: console.error },
    setInterval: () => ({ unref() {} }), setTimeout() {}, clearTimeout() {}, AbortController,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/ai'), 'utf8'), sandbox);
  await sandbox.module.exports.startAiWorker(db).tick();
  for (let i = 0; i < 250; i++) await Promise.resolve();
  const sent = calls.filter(([n]) => n === 'chat_ai_send_guarded').map(([, a]) => JSON.stringify(a));
  assert.equal(sent.length, 0, 'No "are you still there" message to a silent client: ' + sent.join(' | '));
  assert.ok(!calls.some(([n, a]) => n === 'chat_action' && /stop|end/.test(JSON.stringify(a))), 'A silent client is never disconnected');
  control.cancelAiTurn('silent');
}
/** Elle écrit pendant que la réponse se prépare : rien ne part, une seule réponse refaite avec ses deux messages.
 *  Elle écrit pendant les bulles : la réponse finit, puis son message reçoit la sienne (avant, il restait sans réponse). */
async function workerOneReplyAtATime() {
  const control = require('../dist/ai-control');
  const localRequire = createRequire(require.resolve('../dist/ai'));
  const module = { exports: {} }, sent = [];
  const room = { id: 'burst', name: 'Camille', state: 'active', ai_paused: false, ai_generation: 0, segment_seconds: 0 };
  const t0 = Date.now() - 20000; let seq = 0; // horloge logique : messages dans l'ordre, assez anciens pour la rafale de 4 s, assez récents pour ne pas relancer (1 min)
  const msgs = [];
  const add = (sender, body) => msgs.push({ id: sender + (++seq), sender, body, created_at: new Date(t0 + seq * 100).toISOString() });
  add('client', 'Bonjour, il va revenir Marc ?');
  let reads = 0; const onRead = {}; const onSend = {};
  const db = {
    from(table) {
      const filters = [];
      const rows = () => table === 'chat_presence' ? [{ id: true, available: true, heartbeat: new Date().toISOString() }]
        : table === 'chat_rooms' ? [room].filter(r => filters.every(([key, value]) => r[key] === value))
        : table === 'chat_messages' ? (onRead[++reads]?.(), [...msgs].reverse()) : [];
      const q = { select() { return q; }, eq(k, v) { filters.push([k, v]); return q; }, order() { return q; }, limit() { return q; },
        single: async () => ({ data: rows()[0] }), maybeSingle: async () => ({ data: rows()[0] || null }),
        then(resolve, reject) { return Promise.resolve({ data: rows() }).then(resolve, reject); } };
      return q;
    },
    async rpc(name, args) {
      if (name === 'chat_action') return { data: { ...room } };
      assert.equal(name, 'chat_ai_send_guarded');
      sent.push(args.p_body); add('laura', args.p_body); onSend[sent.length]?.();
      return { data: { sent: true } };
    },
  };
  const sandbox = { module, exports: module.exports,
    require: name => name === './ai-control' ? { ...control, waitAiTurn: async () => true } : localRequire(name),
    process: { env: { AI_MODE: 'auto', AI_PROVIDER: 'mock' } }, console: { log() {}, error: console.error },
    setInterval: () => ({ unref() {} }), setTimeout() {}, clearTimeout() {}, AbortController,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/ai'), 'utf8'), sandbox);
  const worker = sandbox.module.exports.startAiWorker(db);
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  // 1re lecture : l'historique ; 2e : le chat relu avant la 1re bulle, où son nouveau message vient d'arriver.
  onRead[2] = () => add('client', 'Il m’a écrit hier soir en fait');
  await worker.tick(); await settle();
  assert.deepEqual(sent, [], 'Nothing is sent when she writes something real while the reply is being prepared');
  // Pendant la réponse refaite, elle écrit encore (après la 1re bulle) : la réponse n'est pas refaite une 2e fois, elle part.
  onSend[1] = () => add('client', 'Et pour le travail ?');
  await worker.tick(); await settle();
  const first = sent.length;
  assert.ok(first >= 1 && first <= 3, 'One reply of at most 3 bubbles: ' + first);
  assert.equal(msgs.filter((m) => m.sender === 'laura').length, first);
  // Son message écrit pendant les bulles reçoit sa réponse juste après (le dernier message affiché était celui d'Aura).
  await worker.tick(); await settle();
  assert.ok(sent.length > first, 'A message written during the bubbles is answered right after');
  const order = msgs.map((m) => m.sender);
  const lastClient = order.lastIndexOf('client');
  assert.ok(order.slice(lastClient + 1).length >= 1 && order.slice(lastClient + 1).length <= 3);
  // Plus rien d'autre : pas de réponse en double au tick suivant.
  const total = sent.length;
  await worker.tick(); await settle();
  assert.equal(sent.length, total, 'No duplicate reply: ' + JSON.stringify(sent));
  control.cancelAiTurn('burst');
}
const result = run();
module.exports = result;
if (require.main === module) result.catch(error => { console.error(error); process.exitCode = 1; });
