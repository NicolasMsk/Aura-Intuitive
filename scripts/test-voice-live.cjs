'use strict';
// Paid provider integration with synthetic speech. No real telephone call or MSV connection.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { configuration, voiceSettings } = require('./voice-test.cjs');
const { CallSession, providers } = require('./voice-bridge.cjs');
async function main() {
  if (process.argv[2] !== '--run') { console.log('Usage: node scripts/test-voice-live.cjs --run (consomme des credits API, aucun appel telephonique)'); return; }
  const env = configuration();
  if (!env.ELEVENLABS_API_KEY || !env.XAI_API_KEY) throw new Error('Missing API configuration');
  const config = { account: env.TWILIO_ACCOUNT_SID, eleven: env.ELEVENLABS_API_KEY, grok: env.XAI_API_KEY,
    voice: env.VOICE_TEST_VOICE_ID, ttsModel: env.VOICE_TEST_TTS_MODEL, grokModel: env.VOICE_TEST_GROK_MODEL || 'grok-4.5', settings: voiceSettings(env), maxMs: 60000 };
  const api = providers(config), events = [], transcripts = [];
  const chunks = [];
  for await (const chunk of api.speech('Bonjour, pouvez-vous m expliquer comment se passe notre échange ?', AbortSignal.timeout(20000))) chunks.push(chunk);
  const audio = Buffer.concat(chunks);
  let marks = 0, outputBytes = 0, session;
  const stt = api.openStt;
  api.openStt = (receive, fail) => stt(event => { if (event.message_type === 'committed_transcript' && event.text?.trim()) transcripts.push(event.text); receive(event); }, fail);
  const socket = { readyState: WebSocket.OPEN, bufferedAmount: 0,
    send(raw) { const event = JSON.parse(raw); if (event.event === 'media') outputBytes += Buffer.from(event.media.payload, 'base64').length;
      if (event.event === 'mark') { marks++; setImmediate(() => session.mark(event.mark.name)); } },
    close() { this.readyState = WebSocket.CLOSED; } };
  session = new CallSession(socket, config, api, { write: (...args) => events.push(args) });
  const started = Date.now();
  try {
    session.start({ accountSid: config.account, callSid: 'CA' + '1'.repeat(32), streamSid: 'MZ' + '2'.repeat(32), mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000, channels: 1 } }, 'CA' + '1'.repeat(32));
    while (!marks && !session.closed && Date.now() - started < 20000) { if (session.sid) session.media(Buffer.alloc(1600, 255).toString('base64')); await sleep(200); }
    if (!marks || session.closed) throw new Error('Welcome or STT unavailable');
    for (let offset = 0; offset < audio.length; offset += 1600) {
      if (session.closed) throw new Error('Session closed while sending synthetic audio');
      session.media(audio.subarray(offset, offset + 1600).toString('base64'));
      await sleep(200);
    }
    while (marks < 2 && !session.closed && Date.now() - started < 50000) { session.media(Buffer.alloc(1600, 255).toString('base64')); await sleep(200); }
    if (marks < 2 || !transcripts.length || !events.some(event => event[1] === 'grok_result')) throw new Error('Provider roundtrip incomplete');
    const result = { at: new Date().toISOString(), scope: 'synthetic_integration_no_phone_call', voice: 'Nathalie', model: config.ttsModel,
      transcripts, grok_results: events.filter(event => event[1] === 'grok_result').map(event => event[2]), synthesized_audio_bytes: outputBytes,
      simulated_playback_acknowledgments: marks, elapsed_ms: Date.now() - started, audio_encoding: 'ulaw_8000', phone_transport_tested: false };
    const out = path.join(__dirname, '..', 'output', 'voice-test'); fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'live-integration.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally { session.close('integration_finished'); }
}
main().catch(error => { console.error('Synthetic integration failed (' + error.name + ')'); process.exitCode = 1; });
