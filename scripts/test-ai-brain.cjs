/* IA du chat : l'IA écrit tout elle-même (persona tirée des vraies consultations d'Aura + conversations d'exemple inventées) ;
   le code ne tire rien au hasard et n'applique que des règles fixes. Sans réseau : node scripts/test-ai-brain.cjs (après npm run build).
   Même logique que tests/test_brain.py de l'agent Voyance Tchat. */
const assert = require('node:assert/strict');
const b = require('../dist/ai-brain');
const ai = require('../dist/ai');
const persona = require('../dist/laura-persona');
const { LAURA_SYSTEM_PROMPT, LAURA_EXAMPLES, examplesText, DISTRESS_RE } = persona;

const C = (body) => ({ id: String(Math.random()), sender: 'client', body, created_at: '' });
const L = (body) => ({ id: String(Math.random()), sender: 'laura', body, created_at: '' });
const P = (o = {}) => ({ memory: '', visits: 0, hoursSinceLast: null, lastTopic: '', ...o });
const runs = (n, f) => Array.from({ length: n }, f);

// Plus aucun tirage sur le texte ni consigne tirée au hasard : styles, approches, cartes, astrologie, formules, formes imposées.
for (const f of ['drawCards', 'pickApproach', 'conversationStyle', 'STYLES', 'astroInstruction', 'timeInstruction', 'lauraPhrasesInstruction', 'tarotMove',
  'LIMITS', 'RULES', 'chatWriting', 'receivedLine', 'turnParts', 'shapeInstruction', 'addReaction', 'readingShape', 'oneMessage', 'chunkLong', 'fitParts', 'ensureHelpline', 'guardReply'])
  assert.equal(b[f], undefined, f);
assert.equal(persona.LAURA_FEW_SHOTS, undefined);
assert.equal(persona.DISTRESS_REPLY, undefined); assert.equal(persona.MINOR_REPLY, undefined);
assert.equal(new Set(runs(200, () => b.fallbackGreeting('', P({ visits: 6 })))).size, 1);
assert.equal(new Set(runs(50, () => b.situation('minutes'))).size, 1);
const outs = runs(300, () => ai.humanize(['C’est clair qu’il pense à vous', 'Il revient', 'Bonjour enchantée 😌']));
assert.ok(outs.every((o) => JSON.stringify(o) === JSON.stringify(["C'est clair qu'il pense à vous", 'Il revient', 'Bonjour enchantée 😌'])));

// Bulles : chaque ligne écrite par l'IA est un message, 3 au plus ; au-delà, la suite est reliée à la 3e par une virgule (rien n'est perdu).
assert.deepEqual(ai.splitParts('Oui pour moi il revient\n\nIl pense à vous\nFaut pas le relancer'), ['Oui pour moi il revient', 'Il pense à vous', 'Faut pas le relancer']);
assert.deepEqual(ai.splitParts('Oui\n\nIl pense à vous\nFaut pas le relancer.\nIl reviendra\nCourant avril'), ['Oui', 'Il pense à vous', 'Faut pas le relancer, il reviendra, courant avril']);
assert.equal(ai.splitParts(Array.from({ length: 12 }, (_, i) => 'm' + i).join('\n')).length, 3);
// Pas de pavé quand il reste de la place : une bulle trop longue est coupée à une fin de phrase.
const long = "Avec Nathalie collée à toi ça va être un vrai test, reste cool et distant avec Julie sinon ça pète. Tu vas pas pouvoir éviter les regards croisés, je ressens que Sébastien va te tester un peu avec des piques donc fais profil bas toute la soirée";
const cut = ai.splitParts(long);
assert.equal(cut.length, 2); assert.ok(cut.every((p) => p.length <= ai.LONG_PART)); assert.equal(cut.join(' '), long);
assert.deepEqual(ai.splitParts('Oui\n\nNon\n\n' + long).length, 3, 'never more than 3 bubbles');
const commaOnly = 'a'.repeat(120) + ', ' + 'b'.repeat(120);
assert.deepEqual(ai.splitParts(commaOnly), ['a'.repeat(120), 'B' + 'b'.repeat(119)]);
// Une bulle longue attend son temps de frappe (le 11/12 : 286 caractères envoyés 9 s après la précédente).
const bubble286 = 'x'.repeat(286);
for (const r of [0, 0.5, 0.999]) {
  const ms = ai.nextPartDelayMs('Il sent déjà un truc bizarre', bubble286, () => r);
  assert.ok(ms >= 15000 && ms <= ai.LONG_PART_DELAY_MAX_MS, String(ms));
}
assert.ok(ai.nextPartDelayMs('Ok', 'Oui il revient', () => 0.5) <= 9000, 'short bubbles keep the usual pace');
// Petits messages qui ne font pas refaire une réponse prête ; un vrai message, si.
for (const t of ['ok', 'Merci beaucoup !', '??', 'Ah oui', '😭😭', 'D’accord']) assert.equal(ai.isTrivial(t), true, t);
for (const t of ['Il m’a écrit hier soir', 'Et pour mon travail ?', 'non mais il est marié']) assert.equal(ai.isTrivial(t), false, t);
// Message écrit pendant les bulles d'Aura : il passe après elles, pour qu'elle y réponde maintenant.
{
  const h = [C('Il revient ?'), L('Oui'), C('Et quand ?'), L('Pour moi il revient'), L('Courant avril')];
  assert.deepEqual(ai.unansweredLast(h, h[0].id).map((m) => m.body), ['Il revient ?', 'Oui', 'Pour moi il revient', 'Courant avril', 'Et quand ?']);
  assert.deepEqual(ai.unansweredLast(h, undefined), h);
  assert.deepEqual(ai.unansweredLast(h, 'inconnu'), h);
}

// Persona : façon d'écrire de la vraie Aura, déroulé, prénom demandé avant toute prédiction, garde-fous.
for (const w of ['COMMENT ELLE ÉCRIT', 'LE DÉROULÉ', 'ne prédit RIEN avant de l\'avoir', 'JAMAIS de point', 'GROSSESSE', 'RITUELS', 'MANIPULATION', 'DÉNIGREMENT', 'HOMME MARIÉ', 'PRÉDICTION CONTESTÉE', 'JAMAIS de message tout fait', 'dans son contexte', '3114'])
  assert.ok(LAURA_SYSTEM_PROMPT.includes(w), w);
assert.ok(/la temporalité/.test(LAURA_SYSTEM_PROMPT) && /Jamais une carte du tarot/.test(LAURA_SYSTEM_PROMPT));

// Conversations d'exemple : inventées, à son rythme (messages courts), sans 🙏 ✨, sans jour précis ni mois (ils ne collent pas à la date du jour).
assert.ok(LAURA_EXAMPLES.length >= 4);
const auraLines = LAURA_EXAMPLES.flatMap((ex) => ex.turns.filter(([c]) => !c).flatMap(([, t]) => t.split(/\n\s*\n/)));
assert.ok(auraLines.every((l) => l.split(/\s+/).length <= 25), 'messages courts');
assert.ok(auraLines.every((l) => !/\.$/.test(l.trim())), 'jamais de point final');
const exText = examplesText();
assert.ok(!/[🙏✨]/u.test(exText) && !b.hasExactDate(exText.replace(/\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2} \w+ \d{4}/g, '')));
assert.ok(!/(?<![a-zà-ÿ])(janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)(?![a-zà-ÿ])/i.test(auraLines.join(' ')), 'pas de mois dans les réponses d\'exemple');
assert.ok(LAURA_EXAMPLES.some((ex) => ex.turns.some(([c, t]) => !c && /prénom/.test(t))), 'un exemple demande le prénom');

// Jamais de date au jour près (règle fixe).
for (const t of ['vers le 12 décembre', 'mi-février', 'Il revient le 15', 'autour du 20']) {
  assert.ok(b.hasExactDate(t), t);
  assert.ok(!b.hasExactDate(b.softenDates(t)), b.softenDates(t));
}
for (const t of ['dans les 10 jours environ', 'courant décembre', 'Julien, né le 3 mai 1990', 'sur la fin du mois']) assert.ok(!b.hasExactDate(t), t);
assert.equal(b.softenDates('Vers le 12 décembre il écrit'), 'courant décembre il écrit');
assert.equal(b.softenDates('Appelez le 112 ou le 15, tout de suite'), 'Appelez le 112 ou le 15, tout de suite');
assert.ok(!/(^|[^a-z])mi-/.test(b.nowContext()), 'repères calculés sans « mi-mois »');

// Tutoiement seulement si la cliente tutoie, jamais à cause du nombre de visites.
assert.equal(b.usesTu([C('Bonjour, il va revenir ?')], P({ visits: 168 })), false);
assert.equal(b.usesTu([C('tu peux regarder pour lui ?')], P()), true);
// « te » et « t' » tutoient aussi (cas réel : « je te suis sur tiktok », « faut que je te raconte »).
for (const s of ['coucou Aura !! je te suis sur tiktok depuis longtemps', 'faut que je te raconte un truc', "je t'écris parce que j'ai besoin de toi", "je t’avais déjà contactée"])
  assert.equal(b.usesTu([C(s)], P()), true, s);
for (const s of ['Bonsoir, va-t-il revenir ?', "Est-ce qu'il va m'écrire ?", 'Vous pensez que ça va marcher ?', 'Il est en retard cette semaine'])
  assert.equal(b.usesTu([C(s)], P()), false, s);

// Accueil de secours (si l'IA ne répond pas) : les ouvertures d'Aura, fixes.
const evening = new Date('2026-12-01T18:30:00Z');
assert.deepEqual(b.openingLines(P(), evening), ['Bonsoir enchantée 😌', 'Comment puis-je vous aider ?']);
// « Re » seulement si le dernier échange date de moins de 8 h, pas parce qu'il y a un historique
assert.equal(b.RE_H, 8);
assert.deepEqual(b.openingLines(P({ visits: 3, hoursSinceLast: 7.9 }), evening), ['Re 😌']);
assert.deepEqual(b.openingLines(P({ visits: 3, hoursSinceLast: 8.5 }), evening), ['Bonsoir 😌', 'Comment ça va ?']);
assert.deepEqual(b.openingLines(P({ visits: 3, hoursSinceLast: 20 }), evening), ['Bonsoir 😌', 'Comment ça va ?']);
assert.deepEqual(b.openingLines(P({ visits: 12, hoursSinceLast: 26 }), evening), ['Coucouuu', 'Des nouvelles ?']);
assert.match(LAURA_SYSTEM_PROMPT, /« Re 😌 » seulement si vous vous êtes parlé il y a moins de 8 heures/);
assert.deepEqual(b.openingLines(P({ visits: 12 })), ['Coucouuu', 'Des nouvelles ?']);

// Emojis : seulement les siens ; mot inquiétant : alerte e-mail seulement.
assert.deepEqual(b.lauraEmojis(['Courage 💛', 'je suis avec vous 🙏😌', 'trop bien 😂']), ['Courage', 'je suis avec vous 😌', 'trop bien']);
assert.deepEqual(b.lauraEmojis(['Ptdrrr 😂😂😂']), ['Ptdrrr 😂😂😂']);
assert.deepEqual(b.lauraEmojis(['sinon ça pète💥Tu vas pas pouvoir']), ['sinon ça pète Tu vas pas pouvoir'], 'a removed emoji never glues two words');
// Accueil d'une habituée : ses accueils précédents (à ne pas reprendre) et le dernier sujet, jamais de mot imposé.
const regular = P({ visits: 12, hoursSinceLast: 30, lastTopic: 'Il m’a pas répondu depuis lundi', openings: ['Coucouuu / Quoi de neuf ??', 'Coucou toi / Alors ?'] });
const note = ai.momentNote([], regular, 'no');
assert.match(note, /« Coucouuu \/ Quoi de neuf \?\? » ; « Coucou toi \/ Alors \? »\. N'en reprends aucun/);
assert.match(note, /La dernière fois, elle t'a parlé de : « Il m’a pas répondu depuis lundi »/);
assert.ok(!/plutôt « Coucou/.test(note), 'no imposed greeting word');
assert.ok(!/accueils des dernières fois|dernière fois, elle/.test(ai.momentNote([], P(), 'no')), 'first visit: nothing to vary from');
assert.ok(DISTRESS_RE.test("j'ai envie de mourir") && !DISTRESS_RE.test('je sombre complètement'));
assert.equal(b.cleanStockPhrases('Merci pour votre confiance'), '');

// Messages fixes (relance, au revoir de secours, panne) : pas de 🙏 ni ✨, pas de messagerie gratuite.
const fixed = JSON.stringify([ai.IDLE_VARIANTS, ai.GOODBYE_MESSAGES, ai.AI_TROUBLE_MESSAGE]);
assert.ok(!fixed.includes('🙏') && !fixed.includes('✨') && !fixed.includes('messagerie gratuite'));

// Rythme (le temps seulement, jamais le texte).
const delays = runs(300, () => ai.replyDelayMs('ok', 'Oui'));
assert.ok(Math.min(...delays) >= 3000 && Math.max(...delays) <= 18000);

// Persona modifiable dans /persona : format des exemples (une ligne par message), garde-fous, version du code par défaut.
const store = require('../dist/persona-store');
assert.match(exText, /^=== Exemple 1 : .+ ===\n(Personne|Aura) : /);
assert.ok(exText.split('\n').every((l) => /^(=== .+ ===|Personne : .+|Aura : .+|)$/.test(l)), 'une ligne par message');
assert.equal(store.DEFAULT_PERSONA.persona, LAURA_SYSTEM_PROMPT);
assert.equal(store.DEFAULT_PERSONA.examples, exText);
assert.equal(store.personaError({ persona: LAURA_SYSTEM_PROMPT, examples: exText }), '');
assert.equal(store.personaError({ persona: LAURA_SYSTEM_PROMPT, examples: '' }), '');
assert.match(store.personaError({ persona: '', examples: exText }), /trop court/);
assert.match(store.personaError({ persona: 'x'.repeat(60001), examples: '' }), /trop long/);
assert.match(store.personaError({ persona: LAURA_SYSTEM_PROMPT }), /manquantes/);
assert.match(LAURA_SYSTEM_PROMPT, /les oiseaux \(la communication orale\)/);

console.log('AI brain: no random text or instructions, one bubble per line, persona and invented examples in her rhythm, no exact dates, tu only if the client says tu, her emojis only, editable persona format and guards passed.');
