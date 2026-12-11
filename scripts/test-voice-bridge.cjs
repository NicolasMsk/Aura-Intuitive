'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { signature, validSignature, bridgeConfig, CallSession, createBridge } = require('./voice-bridge.cjs');
const { WebSocket } = require('ws');
const sid = 'CA' + '1'.repeat(32), stream = 'MZ' + '2'.repeat(32);
const config = { enabled: true, auth: 'test-secret', account: 'ACtest', caller: '+33123456789', number: '+33987654321', origin: 'https://test.example', maxMs: 300000 };
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(api = {}) {
  const messages = [], events = [];
  const socket = { readyState: WebSocket.OPEN, bufferedAmount: 0, send: text => messages.push(JSON.parse(text)), close() { this.readyState = WebSocket.CLOSED; } };
  const session = new CallSession(socket, config, api, { write: (...args) => events.push(args) });
  session.sid = sid; session.stream = stream; session.started = Date.now();
  return { session, socket, messages, events };
}
test('signature rejects altered URL, form and missing secret', () => {
  const url = config.origin + '/voice-test/incoming', params = { From: config.caller, To: config.number };
  const signed = signature(config.auth, url, params);
  assert.ok(validSignature(config.auth, url, params, signed));
  assert.ok(!validSignature(config.auth, url + '?x=1', params, signed));
  assert.ok(!validSignature(config.auth, url, { ...params, From: '+33100000000' }, signed));
  assert.ok(!validSignature('', url, params, signed));
});
test('unconfigured bridge is disabled and identifies missing inputs without values', () => {
  const cfg = bridgeConfig({});
  assert.ok(cfg.missing.includes('TWILIO_AUTH_TOKEN'));
  assert.ok(cfg.missing.includes('VOICE_TEST_ALLOWED_CALLER'));
});
test('interruption discards old Grok result even when provider ignores abort', async () => {
  let finish, speechCalls = 0;
  const { session, messages } = fixture({ grok: () => new Promise(resolve => { finish = resolve; }), speech: async function* () { speechCalls++; yield Buffer.from([255]); } });
  session.history.push({ role: 'user', content: 'Test' });
  const running = session.reply(); session.interrupt();
  finish({ text: 'Obsolete', model: 'fake' }); await running;
  assert.equal(speechCalls, 0); assert.ok(!messages.some(message => message.event === 'media'));
  session.close('test');
});
test('only confirmed playback enters assistant history, including after clear acknowledgments', async () => {
  const { session, messages } = fixture({ speech: async function* () { yield Buffer.from([255, 255]); } });
  const controller = new AbortController();
  await session.speak('First', session.version, controller.signal);
  const first = messages.find(message => message.event === 'mark').mark.name;
  assert.equal(session.history.length, 0);
  session.interrupt(); session.mark(first);
  assert.equal(session.history.length, 0);
  await session.speak('Second', session.version, controller.signal);
  const last = messages.filter(message => message.event === 'mark').at(-1).mark.name;
  session.mark(last);
  assert.deepEqual(session.history, [{ role: 'assistant', content: 'Second' }]);
  session.close('test');
});
test('interrupting the welcome does not terminate the call', async () => {
  let fail;
  const { session } = fixture({ speech: async function* (_text, signal) { await new Promise((_resolve, reject) => { fail = reject; signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); }); } });
  session.asr = { readyState: WebSocket.OPEN, send() {}, close() {} };
  session.transcript({ message_type: 'session_started' });
  await tick(); assert.ok(fail);
  session.transcript({ message_type: 'partial_transcript', text: 'Bonjour' });
  await tick(); assert.equal(session.closed, false);
  session.close('test');
});
test('closing call invalidates in-flight speech before any further media', async () => {
  let finish;
  const { session, messages } = fixture({ speech: async function* () { await new Promise(resolve => { finish = resolve; }); yield Buffer.from([255]); } });
  const running = session.speak('Pending', session.version, new AbortController().signal);
  session.close('test'); finish(); await running;
  assert.ok(!messages.some(message => message.event === 'media'));
});
test('wrong account or format cannot open transcription', () => {
  let opened = false;
  const { session } = fixture({ openStt() { opened = true; } });
  session.sid = null;
  assert.throws(() => session.start({ accountSid: 'wrong', callSid: sid, streamSid: stream }, sid), /invalid_stream_start/);
  assert.equal(opened, false); session.close('test');
});
test('signed incoming webhook permits only configured caller and number; no unauthenticated call', async t => {
  const bridge = createBridge(config, {}, { write() {} });
  await new Promise(resolve => bridge.server.listen(0, '127.0.0.1', resolve));
  t.after(() => bridge.close());
  const base = 'http://127.0.0.1:' + bridge.server.address().port;
  const params = { AccountSid: config.account, CallSid: sid, From: config.caller, To: config.number };
  const post = (values, sign = true) => fetch(base + '/voice-test/incoming', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(sign ? { 'x-twilio-signature': signature(config.auth, config.origin + '/voice-test/incoming', values) } : {}) }, body: new URLSearchParams(values) });
  assert.equal((await post(params, false)).status, 403);
  assert.equal((await post({ ...params, From: '+33100000000' })).status, 403);
  const response = await post(params); assert.equal(response.status, 200);
  const xml = await response.text(); assert.match(xml, /wss:\/\/test.example\/voice-test\/media\/[a-f0-9]{64}/);
  assert.match(xml, /<Hangup\/>/);
  const repeat = await post(params); assert.equal(await repeat.text(), xml);
});

test('websocket call receives audio, acknowledges playback and frees the next call', async t => {
  let onTranscript, received = 0, grokCalls = 0;
  const api = {
    openStt(callback) {
      onTranscript = callback;
      process.nextTick(() => callback({ message_type: 'session_started' }));
      return { readyState: WebSocket.OPEN, bufferedAmount: 0, send() { received++; }, close() { this.readyState = WebSocket.CLOSED; } };
    },
    async grok() { grokCalls++; return { text: 'Reponse fictive', model: 'fake' }; },
    async *speech() { yield Buffer.alloc(160, 255); },
  };
  const bridge = createBridge(config, api, { write() {} });
  await new Promise(resolve => bridge.server.listen(0, '127.0.0.1', resolve));
  t.after(() => bridge.close());
  const base = 'http://127.0.0.1:' + bridge.server.address().port;
  async function incoming(callSid) {
    const values = { AccountSid: config.account, CallSid: callSid, From: config.caller, To: config.number };
    const response = await fetch(base + '/voice-test/incoming', { method: 'POST', headers: { 'x-twilio-signature': signature(config.auth, config.origin + '/voice-test/incoming', values) }, body: new URLSearchParams(values) });
    return response.text();
  }
  const xml = await incoming(sid), route = xml.match(/\/voice-test\/media\/[a-f0-9]{64}/)[0];
  const socket = new WebSocket(base.replace('http:', 'ws:') + route, { headers: { 'x-twilio-signature': signature(config.auth, config.origin + route) } });
  t.after(() => socket.close());
  let acknowledgments = 0;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('WS roundtrip timeout')), 3000);
    socket.on('error', reject);
    socket.on('open', () => socket.send(JSON.stringify({ event: 'start', start: { accountSid: config.account, callSid: sid, streamSid: stream, mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000, channels: 1 } } })));
    socket.on('message', raw => {
      const message = JSON.parse(raw);
      if (message.event === 'mark') {
        acknowledgments++;
        socket.send(JSON.stringify({ event: 'mark', mark: message.mark }));
        if (acknowledgments === 1) {
          socket.send(JSON.stringify({ event: 'media', media: { payload: Buffer.alloc(160, 255).toString('base64') } }));
          setTimeout(() => onTranscript({ message_type: 'committed_transcript', text: 'Question fictive' }), 10);
        } else { clearTimeout(timeout); resolve(); }
      }
    });
  });
  assert.equal(grokCalls, 1); assert.equal(received, 1);
  socket.close(); await new Promise(resolve => socket.once('close', resolve)); await tick();
  const next = await incoming('CA' + '3'.repeat(32));
  assert.match(next, /<Connect>/);
});

test('SQLite stores technical metrics without transcripts and closes cleanly', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-voice-metrics-'));
  const file = path.join(directory, 'metrics.sqlite3');
  const { metrics } = require('./voice-bridge.cjs');
  const log = metrics(file);
  log.write(sid, 'grok_result', { ms: 12, usage: { prompt_tokens: 10 } });
  log.close();
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  const row = db.prepare('SELECT event, details FROM voice_events').get();
  assert.equal(row.event, 'grok_result'); assert.equal(JSON.parse(row.details).usage.prompt_tokens, 10);
  db.close(); fs.unlinkSync(file); fs.rmdirSync(directory);
});
