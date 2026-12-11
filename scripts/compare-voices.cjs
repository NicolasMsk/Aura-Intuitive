'use strict';
// Same text/model/settings for each candidate: compare timbre without another Grok call.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { configuration, requestJson } = require('./voice-test.cjs');
const ROOT = path.resolve(__dirname, '..');
const CANDIDATES = [
  { key: 'ophelie', prefix: 'Ophélie' },
  { key: 'nathalie', prefix: 'Nathalie' },
  { key: 'lola', prefix: 'Lola' },
];
const TEXT = "Bonjour, je suis l'assistante vocale d'Aura. Prenez votre temps, je vous écoute. Qu'est-ce qui vous amène aujourd'hui ?";
const MODEL = 'eleven_v4_turbo';
const SETTINGS = { stability: 0.4, similarity_boost: 0.65 };
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--generate') {
    console.log('Usage : node scripts/compare-voices.cjs --generate');
    console.log('Genere trois courts extraits et consomme les credits ElevenLabs correspondants.');
    return;
  }
  const env = configuration();
  if (!env.ELEVENLABS_API_KEY) throw new Error('Cle ElevenLabs absente.');
  const headers = { 'xi-api-key': env.ELEVENLABS_API_KEY };
  const data = await requestJson('https://api.elevenlabs.io/v2/voices?page_size=100', { headers });
  const models = await requestJson('https://api.elevenlabs.io/v1/models', { headers });
  if (!models.some(model => model.model_id === MODEL && model.can_do_text_to_speech)) throw new Error('Modele de comparaison indisponible.');
  const selected = CANDIDATES.map(candidate => ({ ...candidate, voice: data.voices.find(voice => voice.name.startsWith(candidate.prefix) && voice.labels?.language === 'fr') }));
  if (selected.some(candidate => !candidate.voice)) throw new Error('Une voix de comparaison est absente.');
  const output = path.join(ROOT, 'output', 'voice-test', 'soft-voices');
  fs.mkdirSync(output, { recursive: true });
  const results = [];
  for (const candidate of selected) {
    const started = performance.now();
    try {
      const response = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(candidate.voice.voice_id) + '/stream?output_format=mp3_44100_128', {
        method: 'POST', signal: AbortSignal.timeout(45000),
        headers: { ...headers, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({ text: TEXT, model_id: MODEL, language_code: 'fr', voice_settings: SETTINGS }),
      });
      if (!response.ok) throw new Error('ElevenLabs HTTP ' + response.status);
      if (!response.headers.get('content-type')?.includes('audio/')) throw new Error('Contenu non audio.');
      const chunks = [];
      let firstBytesMs = null;
      let bytes = 0;
      for await (const chunk of response.body) {
        if (!chunk.length) continue;
        if (firstBytesMs === null) firstBytesMs = Math.round(performance.now() - started);
        bytes += chunk.length;
        if (bytes > 2 * 1024 * 1024) throw new Error('Extrait trop volumineux.');
        chunks.push(Buffer.from(chunk));
      }
      if (bytes === 0) throw new Error('Audio vide.');
      const filename = candidate.key + '.mp3';
      fs.writeFileSync(path.join(output, filename), Buffer.concat(chunks));
      const result = { candidate: candidate.key, voice: candidate.voice.name, voice_id: candidate.voice.voice_id, filename,
        model: MODEL, settings: SETTINGS, text: TEXT, at: new Date().toISOString(), first_bytes_ms: firstBytesMs,
        total_ms: Math.round(performance.now() - started), audio_bytes: bytes, characters: TEXT.length,
        latency_note: 'Premiers octets, hors lecture et telephonie. Une seule mesure.' };
      fs.writeFileSync(path.join(output, candidate.key + '.json'), JSON.stringify(result, null, 2));
      results.push(result);
      console.log(JSON.stringify({ candidate: result.candidate, voice: result.voice, audio_bytes: bytes, first_bytes_ms: firstBytesMs }));
    } catch (error) {
      const message = /^(ElevenLabs HTTP|Contenu non audio|Extrait trop volumineux|Audio vide)/.test(error.message || '') ? error.message : error.name;
      results.push({ candidate: candidate.key, error: message });
      console.log(JSON.stringify({ candidate: candidate.key, error: message }));
      process.exitCode = 1;
    }
  }
  fs.writeFileSync(path.join(output, 'comparison.json'), JSON.stringify(results, null, 2));
}
main().catch(error => { console.error(/^(Cle ElevenLabs|Modele de comparaison|Une voix)/.test(error.message || '') ? error.message : error.name); process.exitCode = 1; });
