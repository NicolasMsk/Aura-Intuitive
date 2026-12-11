'use strict';
// Isolated voice-provider probe. Default mode is read-only; --sample spends API credits.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const dotenv = require('dotenv');
const ROOT = path.resolve(__dirname, '..');

function configuration(root = ROOT) {
  const env = {};
  for (const name of ['.env', '.env.local']) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) Object.assign(env, dotenv.parse(fs.readFileSync(file)));
  }
  return Object.assign(env, process.env);
}
function need(env, names) {
  const missing = names.filter(name => !env[name]?.trim());
  if (missing.length) throw new Error('Configuration manquante : ' + missing.join(', '));
}
async function requestJson(url, options = {}, fetcher = fetch) {
  const response = await fetcher(url, { ...options, signal: options.signal || AbortSignal.timeout(30000) });
  // Provider response bodies and request headers are deliberately excluded from errors.
  if (!response.ok) throw new Error(new URL(url).hostname + ' : HTTP ' + response.status);
  return response.json();
}
async function inspectTwilio(env, fetcher = fetch) {
  need(env, ['TWILIO_ACCOUNT_SID', 'TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET']);
  const base = 'https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(env.TWILIO_ACCOUNT_SID);
  const options = { headers: { Authorization: 'Basic ' + Buffer.from(env.TWILIO_API_KEY_SID + ':' + env.TWILIO_API_KEY_SECRET).toString('base64') } };
  const [account, numbers] = await Promise.all([
    requestJson(base + '.json', options, fetcher),
    requestJson(base + '/IncomingPhoneNumbers.json?PageSize=100', options, fetcher),
  ]);
  return {
    status: account.status, type: account.type,
    voice_numbers: numbers.incoming_phone_numbers.filter(number => number.capabilities?.voice).map(number => ({
      sid: number.sid, suffix: number.phone_number.slice(-4),
      has_existing_routing: !!(number.voice_application_sid || (number.voice_url && !number.voice_url.startsWith('https://demo.twilio.com/'))),
    })),
    more_numbers: !!numbers.next_page_uri,
    webhook_auth_configured: !!env.TWILIO_AUTH_TOKEN,
    realtime_trial_restriction: account.type === 'Trial',
  };
}
async function inspectVoices(env, fetcher = fetch) {
  need(env, ['ELEVENLABS_API_KEY']);
  const data = await requestJson('https://api.elevenlabs.io/v2/voices?page_size=100', { headers: { 'xi-api-key': env.ELEVENLABS_API_KEY } }, fetcher);
  return data.voices.map(voice => ({ id: voice.voice_id, name: voice.name, language: voice.labels?.language, gender: voice.labels?.gender, states: voice.fine_tuning?.state || {} }));
}
function selectVoice(voices, configuredId) {
  const voice = configuredId ? voices.find(item => item.id === configuredId) :
    voices.find(item => item.language === 'fr' && item.gender === 'female' && item.name.startsWith('Nathalie')) ||
    voices.find(item => item.language === 'fr' && item.gender === 'female' && item.states.eleven_flash_v2_5 === 'fine_tuned');
  if (!voice) throw new Error('Voix francaise absente de cette page de resultats : renseigner VOICE_TEST_VOICE_ID.');
  return voice;
}
function voiceSettings(env) {
  const settings = { stability: Number(env.VOICE_TEST_STABILITY || '0.4'), similarity_boost: Number(env.VOICE_TEST_SIMILARITY || '0.65') };
  if (Object.values(settings).some(value => !Number.isFinite(value) || value < 0 || value > 1)) throw new Error('Configuration manquante ou invalide : reglages vocaux entre 0 et 1.');
  return settings;
}
async function sample(env, voices, fetcher = fetch) {
  need(env, ['XAI_API_KEY', 'ELEVENLABS_API_KEY']);
  const voice = selectVoice(voices, env.VOICE_TEST_VOICE_ID);
  const model = env.VOICE_TEST_GROK_MODEL || 'grok-4.5';
  const ttsModel = env.VOICE_TEST_TTS_MODEL || 'eleven_v4_turbo';
  const settings = voiceSettings(env);
  const started = performance.now();
  const data = await requestJson('https://api.x.ai/v1/chat/completions', {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.XAI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: false, store: false, reasoning_effort: 'low', max_tokens: 160, messages: [
      { role: 'system', content: "Tu es une assistante vocale IA pour un essai technique. Reponds en francais naturel, deux phrases courtes, moins de 40 mots. Presente-toi comme l'assistante vocale d'Aura, puis pose une question ouverte pour commencer le test. Ne pretends pas etre Aura ni avoir entendu un son : cette entree est un texte de demonstration. Aucune prediction, aucun sujet personnel invente, aucun emoji." },
      { role: 'user', content: 'Bonjour, je voudrais tester la conversation vocale.' },
    ] }),
  }, fetcher);
  const grokMs = performance.now() - started;
  const choice = data.choices?.[0];
  const text = choice?.message?.content?.trim();
  if (!text || choice.finish_reason !== 'stop' || text.length > 700) throw new Error('Reponse Grok absente, tronquee ou trop longue.');
  const ttsStarted = performance.now();
  const response = await fetcher('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voice.id) + '/stream?output_format=mp3_44100_128', {
    method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: ttsModel, language_code: 'fr', voice_settings: settings }),
  });
  if (!response.ok) throw new Error('ElevenLabs TTS : HTTP ' + response.status);
  if (!response.headers.get('content-type')?.includes('audio/')) throw new Error('ElevenLabs ne renvoie pas un contenu audio.');
  const chunks = [];
  let firstAudioMs = null;
  let bytes = 0;
  for await (const chunk of response.body) {
    if (!chunk.length) continue;
    if (firstAudioMs === null) firstAudioMs = performance.now() - ttsStarted;
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) throw new Error('Audio de demonstration trop volumineux.');
    chunks.push(Buffer.from(chunk));
  }
  if (!bytes) throw new Error('Audio vide.');
  const output = path.join(ROOT, 'output', 'voice-test');
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'sample.mp3'), Buffer.concat(chunks));
  const result = {
    at: new Date().toISOString(), scope: 'synthetic_voice_sample', model: data.model || model,
    voice_name: voice.name, tts_model: ttsModel, voice_settings: settings, text,
    grok_ms: Math.round(grokMs), tts_first_bytes_ms: Math.round(firstAudioMs),
    text_to_first_bytes_ms: Math.round(grokMs + firstAudioMs), total_ms: Math.round(performance.now() - started),
    audio_bytes: bytes, usage: data.usage || null,
    actual_total_cost: null, cost_note: 'Non fourni par cette mesure. Aucun cout total invente.',
    includes_phone_or_transcription_latency: false,
  };
  fs.writeFileSync(path.join(output, 'sample.json'), JSON.stringify(result, null, 2));
  return result;
}
async function main(args = process.argv.slice(2)) {
  if (args.some(arg => arg !== '--sample')) throw new Error('Usage : node scripts/voice-test.cjs [--sample]');
  const env = configuration();
  const [twilio, voices] = await Promise.all([inspectTwilio(env), inspectVoices(env)]);
  console.log(JSON.stringify({ twilio, french_voices: voices.filter(voice => voice.language === 'fr').map(({ name }) => name) }, null, 2));
  if (args.includes('--sample')) console.log(JSON.stringify(await sample(env, voices), null, 2));
}
module.exports = { configuration, requestJson, inspectTwilio, selectVoice, voiceSettings, sample };
if (require.main === module) main().catch(error => {
  const safe = /^(Configuration manquante|Voix francaise|Reponse Grok|ElevenLabs|Audio |api\.)/.test(error.message || '') ? error.message : 'Erreur reseau ou configuration (' + error.name + ')';
  console.error(safe); process.exitCode = 1;
});
