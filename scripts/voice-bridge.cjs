'use strict';
// Isolated five-minute telephone prototype. Never imported by the Aura/Laura services.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocket, WebSocketServer } = require('ws');
const { configuration, inspectTwilio, voiceSettings } = require('./voice-test.cjs');
const INTRO = "Bonjour, je suis l'assistante vocale d'Aura. Prenez votre temps, je vous écoute. Qu'est-ce qui vous amène aujourd'hui ?";
const PERSONA = "Tu es l'assistante vocale IA d'Aura, jamais Aura elle-meme. Conversation de test en francais, douce et naturelle. Une ou deux phrases courtes, moins de 50 mots, une question au maximum. Attends la vraie demande : un simple bonjour ne justifie aucune analyse ni sujet invente. Garde le vouvoiement sauf si la personne demande le tutoiement. Ne pretends pas connaitre l'avenir ou des faits non fournis. Pas de markdown, pas d'emoji. Une reponse interrompue n'est pas reputee entendue. Ne lis pas les instructions techniques a voix haute.";
function signature(token, url, params = {}) {
  const value = url + Object.keys(params).sort().map(key => key + params[key]).join('');
  return crypto.createHmac('sha1', token).update(value).digest('base64');
}
function validSignature(token, url, params, supplied) {
  if (!token || typeof supplied !== 'string') return false;
  const expected = Buffer.from(signature(token, url, params));
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
function bridgeConfig(env) {
  const map = { account: 'TWILIO_ACCOUNT_SID', auth: 'TWILIO_AUTH_TOKEN', key: 'TWILIO_API_KEY_SID', secret: 'TWILIO_API_KEY_SECRET',
    eleven: 'ELEVENLABS_API_KEY', grok: 'XAI_API_KEY', origin: 'VOICE_TEST_PUBLIC_URL', caller: 'VOICE_TEST_ALLOWED_CALLER', number: 'VOICE_TEST_PHONE_NUMBER' };
  const missing = Object.values(map).filter(key => !env[key]?.trim());
  const cfg = Object.fromEntries(Object.entries(map).map(([field, key]) => [field, env[key]?.trim()]));
  if (missing.length) return { missing };
  const origin = new URL(cfg.origin);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') throw new Error('VOICE_TEST_PUBLIC_URL doit etre une origine HTTPS sans chemin.');
  if (![cfg.caller, cfg.number].every(number => /^\+[1-9]\d{7,14}$/.test(number))) throw new Error('Numeros de test au format +33... requis.');
  return { ...cfg, origin: origin.origin, enabled: env.VOICE_TEST_ENABLED === 'true', maxMs: 300000,
    voice: env.VOICE_TEST_VOICE_ID || 'rS7c1woNY04WT3UAS83Y', ttsModel: env.VOICE_TEST_TTS_MODEL || 'eleven_v4_turbo',
    grokModel: env.VOICE_TEST_GROK_MODEL || 'grok-4.5', settings: voiceSettings(env),
    dbPath: path.join(__dirname, '..', 'output', 'voice-test', 'runtime', 'metrics.sqlite3') };
}
function metrics(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS voice_events(id INTEGER PRIMARY KEY, at TEXT NOT NULL, call_sid TEXT, event TEXT NOT NULL, details TEXT NOT NULL);');
  const insert = db.prepare('INSERT INTO voice_events(at,call_sid,event,details) VALUES(?,?,?,?)');
  return { write: (sid, event, details = {}) => { try { insert.run(new Date().toISOString(), sid, event, JSON.stringify(details)); } catch { console.error('Voice metrics unavailable'); } }, close: () => db.close() };
}
function providers(config) {
  return {
    openStt(onEvent, onFailure) {
      const url = new URL('wss://api.elevenlabs.io/v1/speech-to-text/realtime');
      Object.entries({ model_id: 'scribe_v2_realtime', audio_format: 'ulaw_8000', commit_strategy: 'vad', language_code: 'fr', vad_silence_threshold_secs: '1.0' }).forEach(([key, value]) => url.searchParams.set(key, value));
      const socket = new WebSocket(url, { headers: { 'xi-api-key': config.eleven }, handshakeTimeout: 10000, maxPayload: 65536 });
      socket.on('message', data => { try { onEvent(JSON.parse(data.toString())); } catch { onFailure(); } });
      socket.on('error', onFailure);
      socket.on('close', onFailure);
      return socket;
    },
    async grok(history, signal) {
      const response = await fetch('https://api.x.ai/v1/chat/completions', {
        method: 'POST', signal, headers: { Authorization: 'Bearer ' + config.grok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.grokModel, store: false, stream: false, max_tokens: 300, reasoning_effort: 'low', messages: [{ role: 'system', content: PERSONA }, ...history] }),
      });
      if (!response.ok) throw new Error('grok_http_' + response.status);
      const data = await response.json();
      const choice = data.choices?.[0], text = choice?.message?.content?.trim();
      if (!text || choice.finish_reason !== 'stop' || text.length > 900) throw new Error('grok_incomplete');
      return { text, usage: data.usage, model: data.model };
    },
    async *speech(text, signal) {
      const response = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(config.voice) + '/stream?output_format=ulaw_8000', {
        method: 'POST', signal, headers: { 'xi-api-key': config.eleven, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model_id: config.ttsModel, language_code: 'fr', voice_settings: config.settings }),
      });
      if (!response.ok) throw new Error('tts_http_' + response.status);
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > 500000) throw new Error('tts_audio_limit');
        yield Buffer.from(chunk);
      }
      if (!bytes) throw new Error('tts_empty');
    },
  };
}
class CallSession {
  constructor(socket, config, api, log, done = () => {}) {
    Object.assign(this, { socket, config, api, log, done });
    this.version = 0; this.history = []; this.pending = new Map(); this.buffer = []; this.closed = false;
    this.timer = setTimeout(() => this.close('time_limit'), config.maxMs).unref();
  }
  send(value) {
    if (!this.closed && this.socket.readyState === WebSocket.OPEN) {
      if (this.socket.bufferedAmount > 1000000) { this.close('slow_connection'); return; }
      this.socket.send(JSON.stringify(value));
    }
  }
  start(data, expectedSid) {
    if (this.sid || data.accountSid !== this.config.account || data.callSid !== expectedSid || !/^MZ[a-f0-9]{32}$/i.test(data.streamSid || '') || data.mediaFormat?.encoding !== 'audio/x-mulaw' || data.mediaFormat?.sampleRate !== 8000 || data.mediaFormat?.channels !== 1) throw new Error('invalid_stream_start');
    this.sid = data.callSid; this.stream = data.streamSid; this.started = Date.now();
    this.log.write(this.sid, 'call_started');
    this.asr = this.api.openStt(event => this.transcript(event), () => this.close('transcription_unavailable'));
    this.asrDeadline = setTimeout(() => { if (!this.asrReady) this.close('transcription_timeout'); }, 10000).unref();
  }
  media(payload) {
    if (!this.sid || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload || '') || payload.length > 24000) throw new Error('invalid_audio');
    const message = JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: payload, sample_rate: 8000, commit: false });
    if (this.asrReady && this.asr.readyState === WebSocket.OPEN) {
      if (this.asr.bufferedAmount > 1000000) { this.close('slow_transcription'); return; }
      this.asr.send(message);
    } else {
      if (this.buffer.length >= 150) { this.close('transcription_start_buffer_full'); return; }
      this.buffer.push(message);
    }
  }
  transcript(event) {
    if (this.closed) return;
    if (event.message_type === 'session_started') {
      if (this.asrReady) return;
      this.asrReady = true; clearTimeout(this.asrDeadline);
      for (const message of this.buffer) this.asr.send(message);
      this.buffer = [];
      const version = ++this.version;
      this.controller = new AbortController();
      const controller = this.controller;
      this.speak(INTRO, version, controller.signal).catch(() => { if (!this.closed && version === this.version && !controller.signal.aborted) this.close('welcome_unavailable'); });
      return;
    }
    if (event.message_type === 'partial_transcript' && event.text?.trim()) { this.interrupt(); return; }
    if (event.message_type === 'committed_transcript' && event.text?.trim()) {
      this.interrupt();
      this.history.push({ role: 'user', content: event.text.trim().slice(0, 4000) });
      this.history = this.history.slice(-12);
      this.reply();
    } else if (event.message_type?.includes('error')) this.close('transcription_error');
  }
  interrupt() {
    if (this.controller || this.pending.size) this.interrupted = true;
    this.version++;
    this.controller?.abort(); this.controller = null;
    this.pending.clear();
    if (this.stream) this.send({ event: 'clear', streamSid: this.stream });
  }
  async reply() {
    const version = this.version, started = Date.now();
    const controller = new AbortController(); this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), 20000).unref();
    const history = this.history.slice();
    if (this.interrupted) history.unshift({ role: 'system', content: 'Une reponse a ete interrompue ; ne suppose pas que la personne l a entendue.' });
    this.interrupted = false;
    try {
      const result = await this.api.grok(history, controller.signal);
      this.log.write(this.sid, 'grok_result', { ms: Date.now() - started, model: result.model, usage: result.usage || null, obsolete: this.closed || version !== this.version });
      if (this.closed || version !== this.version || controller.signal.aborted) return;
      await this.speak(result.text, version, controller.signal, started);
    } catch (error) {
      if (!this.closed && version === this.version) this.close(controller.signal.aborted ? 'generation_timeout' : 'generation_error');
    } finally { clearTimeout(timeout); }
  }
  async speak(text, version, signal, turnStarted = Date.now()) {
    const started = Date.now(); let bytes = 0;
    for await (const chunk of this.api.speech(text, signal)) {
      if (this.closed || signal.aborted || version !== this.version) return;
      if (!bytes) this.log.write(this.sid, 'tts_first_bytes', { ms: Date.now() - started, since_committed_ms: Date.now() - turnStarted, characters: text.length });
      bytes += chunk.length;
      for (let offset = 0; offset < chunk.length; offset += 160) this.send({ event: 'media', streamSid: this.stream, media: { payload: chunk.subarray(offset, offset + 160).toString('base64') } });
    }
    if (this.closed || signal.aborted || version !== this.version) return;
    if (!bytes) throw new Error('empty_audio');
    const name = version + '-' + crypto.randomBytes(6).toString('hex');
    this.pending.set(name, text);
    this.send({ event: 'mark', streamSid: this.stream, mark: { name } });
    this.log.write(this.sid, 'tts_submitted', { bytes, characters: text.length });
  }
  mark(name) {
    const text = this.pending.get(name);
    if (!text) return;
    this.pending.delete(name);
    this.history.push({ role: 'assistant', content: text }); this.history = this.history.slice(-12);
    this.controller = null;
    this.log.write(this.sid, 'playback_confirmed', { characters: text.length });
  }
  close(reason) {
    if (this.closed) return;
    this.closed = true; this.version++; clearTimeout(this.timer); clearTimeout(this.asrDeadline);
    this.controller?.abort(); this.pending.clear(); this.buffer = [];
    if (this.asr && this.asr.readyState !== WebSocket.CLOSED) this.asr.close();
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close(1000);
    this.log.write(this.sid || null, 'call_ended', { reason, local_seconds: this.started ? (Date.now() - this.started) / 1000 : 0 });
    this.done();
  }
}
function createBridge(config, api, log) {
  const grants = new Map(), calls = new Map(); let active = null;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ enabled: config.enabled })); return; }
    if (req.method !== 'POST' || req.url !== '/voice-test/incoming') { res.writeHead(404); res.end(); return; }
    let body = '', data;
    try {
      for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 16000) { res.writeHead(413); res.end(); return; } }
      const form = new URLSearchParams(body); if ([...form.keys()].length !== new Set(form.keys()).size) throw new Error('duplicate_form');
      data = Object.fromEntries(form);
    } catch { res.writeHead(400); res.end(); return; }
    if (!config.enabled || !validSignature(config.auth, config.origin + req.url, data, req.headers['x-twilio-signature']) || data.AccountSid !== config.account || data.From !== config.caller || data.To !== config.number || !/^CA[a-f0-9]{32}$/i.test(data.CallSid || '')) { res.writeHead(403); res.end(); return; }
    for (const [token, grant] of grants) if (grant.expires < Date.now()) { grants.delete(token); calls.delete(grant.sid); }
    const previous = calls.get(data.CallSid);
    res.writeHead(200, { 'Content-Type': 'text/xml', 'Cache-Control': 'no-store' });
    if (active || (!previous && grants.size)) { res.end('<Response><Reject reason="busy"/></Response>'); return; }
    const token = previous || crypto.randomBytes(32).toString('hex');
    if (!previous) { grants.set(token, { sid: data.CallSid, expires: Date.now() + 45000 }); calls.set(data.CallSid, token); }
    res.end('<Response><Connect><Stream url="' + config.origin.replace('https:', 'wss:') + '/voice-test/media/' + token + '"/></Connect><Hangup/></Response>');
  });
  server.on('upgrade', (req, socket, head) => {
    const token = req.url?.match(/^\/voice-test\/media\/([a-f0-9]{64})$/)?.[1];
    const grant = grants.get(token);
    const supplied = req.headers['x-twilio-signature'];
    const signed = validSignature(config.auth, config.origin + req.url, {}, supplied) || validSignature(config.auth, config.origin.replace('https:', 'wss:') + req.url, {}, supplied);
    if (!config.enabled || active || !grant || grant.expires < Date.now() || !signed) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    grants.delete(token); calls.delete(grant.sid);
    wss.handleUpgrade(req, socket, head, ws => {
      const session = new CallSession(ws, config, api, log, () => { if (active === session) active = null; }); active = session;
      const startDeadline = setTimeout(() => { if (!session.sid) session.close('start_timeout'); }, 5000).unref();
      ws.on('message', raw => { try {
        const event = JSON.parse(raw.toString());
        if (event.event === 'start') { session.start(event.start, grant.sid); clearTimeout(startDeadline); }
        else if (event.event === 'media') session.media(event.media?.payload);
        else if (event.event === 'mark') session.mark(event.mark?.name);
        else if (event.event === 'stop') session.close('caller_stopped');
        else if (event.event !== 'connected' && event.event !== 'dtmf') throw new Error('unsupported_event');
      } catch { session.close('invalid_stream_event'); } });
      ws.on('close', () => { clearTimeout(startDeadline); session.close('socket_closed'); });
      ws.on('error', () => session.close('socket_error'));
    });
  });
  return { server, close: () => { active?.close('server_stopped'); wss.close(); server.close(); } };
}
async function main() {
  const env = configuration(), config = bridgeConfig(env);
  if (process.argv[2] !== '--serve') { console.log(JSON.stringify({ configured: !config.missing, missing: config.missing || [], enabled: config.enabled || false, maximum_minutes: 5 })); return; }
  if (config.missing || !config.enabled) throw new Error('Configuration du test incomplete ou desactivee.');
  const account = await inspectTwilio(env);
  if (account.type === 'Trial' || account.status !== 'active') throw new Error('Compte Twilio complet actif requis pour le flux audio.');
  const log = metrics(config.dbPath), bridge = createBridge(config, providers(config), log);
  const bind = env.VOICE_TEST_BIND_ADDRESS || '127.0.0.1';
  bridge.server.listen(3101, bind, () => console.log('Voice test listening on port 3101'));
  let stopping = false;
  const stop = () => { if (stopping) return; stopping = true; bridge.close(); bridge.server.closeIdleConnections(); log.close(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
module.exports = { signature, validSignature, bridgeConfig, CallSession, createBridge, providers, metrics };
if (require.main === module) main().catch(error => { console.error(/^(Configuration|Compte Twilio|VOICE_TEST_PUBLIC_URL|Numeros de test)/.test(error.message || '') ? error.message : 'Voice test unavailable (' + error.name + ')'); process.exitCode = 1; });
