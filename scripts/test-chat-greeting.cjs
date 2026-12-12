/* Une seule salutation : quand Aura a déjà salué et que la personne lui dit bonsoir, Aura ne resalue pas.
   Et la consigne envoyée au modèle le lui dit, sans lui imposer de phrase. Sans réseau : node scripts/test-chat-greeting.cjs (après npm run build). */
const assert = require('node:assert/strict');
process.env.AI_PROVIDER = 'grok'; process.env.XAI_API_KEY = 'test';
let sent = null, reply = '';
globalThis.fetch = async (_url, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: reply } }] }) }; };
const ai = require('../dist/ai');
const M = (sender, body) => ({ id: String(Math.random()), sender, body, created_at: new Date().toISOString() });
const override = { persona: 'Tu es Aura.', examples: '' };

(async () => {
  // Cas réel du test admin : Aura salue, la personne répond « Bonsoir », Aura disait « Bonsoir » une deuxième fois.
  reply = 'Bonsoir :)\n\nDites-moi ce qui vous amène';
  const h = [M('laura', 'Bonsoir :)'), M('laura', 'Comment puis-je vous aider ?'), M('client', 'Bonsoir')];
  const r = await ai.generateReply(h, 'Nicolas', undefined, 'no', override);
  assert.ok(!/^\s*bonsoir/i.test(r.body), 'Pas de deuxième Bonsoir : ' + r.body);
  assert.match(r.body, /Dites-moi ce qui vous amène/);
  assert.match(sent.messages[0].content, /déjà salué/, 'Le modèle sait qu\'il a déjà salué');

  // Une salutation plus longue en tête de phrase est retirée, le reste de la phrase est gardé.
  reply = 'Bonsoir oui ça va très bien merci\n\nEt vous ?';
  const r2 = await ai.generateReply([M('laura', 'Bonsoir :)'), M('client', 'Bonsoir Aura ça va ?')], 'Nicolas', undefined, 'no', override);
  assert.ok(!/^\s*bonsoir/i.test(r2.body), r2.body);

  // Première réponse d'Aura (elle n'a pas encore salué) : sa salutation est gardée, et pas de consigne « déjà salué ».
  reply = 'Bonsoir :)\n\nComment puis-je vous aider ?';
  const r3 = await ai.generateReply([M('client', 'Bonsoir')], 'Nicolas', undefined, 'no', override);
  assert.match(r3.body, /^Bonsoir/);
  assert.doesNotMatch(sent.messages[0].content, /déjà salué/);
  // Messages collés par le modèle : remis à la ligne, sans couper TikTok ni iPhone.
  assert.deepEqual(ai.splitParts('Raconte-moi tout je suis choquéeAh ouais franchement'), ['Raconte-moi tout je suis choquée', 'Ah ouais franchement']);
  assert.deepEqual(ai.splitParts('Ça bouge courant janvierIl pense à vous'), ['Ça bouge courant janvier', 'Il pense à vous']);
  assert.deepEqual(ai.splitParts('Je te suis sur TikTok depuis longtemps'), ['Je te suis sur TikTok depuis longtemps']);
  assert.deepEqual(ai.splitParts('Il a un iPhone et il le cache'), ['Il a un iPhone et il le cache']);
  console.log('Chat greeting: one greeting only, even when the client greets back; first greeting kept; no set phrase imposed passed.');
})().catch((e) => { console.error(e); process.exit(1); });
