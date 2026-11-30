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
  console.log('AI control: pending delay cancellation, room isolation, rapid resume, stale reply guard, typing ownership and failed control passed.');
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
const result = run();
module.exports = result;
if (require.main === module) result.catch(error => { console.error(error); process.exitCode = 1; });
