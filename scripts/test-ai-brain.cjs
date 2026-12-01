/* Règles du « cerveau » de l'IA alignées sur la vraie Aura (bilan de 535 consultations, 18 300 messages).
   Sans réseau : node scripts/test-ai-brain.cjs (après npm run build). Même logique que tests/test_brain.py de l'agent Voyance Tchat. */
const assert = require('node:assert/strict');
const b = require('../dist/ai-brain');
const ai = require('../dist/ai');
const { LAURA_FEW_SHOTS, LAURA_SYSTEM_PROMPT, DISTRESS_RE } = require('../dist/laura-persona');

const C = (body) => ({ id: String(Math.random()), sender: 'client', body, created_at: '' });
const L = (body) => ({ id: String(Math.random()), sender: 'laura', body, created_at: '' });
const P = (o = {}) => ({ memory: '', visits: 0, hoursSinceLast: null, lastTopic: '', ...o });
const runs = (n, f) => Array.from({ length: n }, f);

// Oracle : jamais d'arcane majeur ; les saisons servent seulement à dater.
for (let i = 0; i < 200; i++) {
  const cards = b.drawCards(3);
  assert.ok(cards.every((c) => b.ORACLE.includes(c) && !b.namesMajor(c)), cards.join());
  assert.ok(!cards.some((c) => b.SEASON_CARDS.includes(c)));
}
assert.ok(runs(20, () => b.drawCards(26, Math.random, [L("J'ai la carte du désert")])).every((cs) => !cs.includes('le désert')), 'jamais deux fois la même carte');
assert.equal(b.cardLabel('le désert'), 'la carte du désert');
assert.equal(b.cardLabel("l'intrigue"), "la carte de l'intrigue");
assert.equal(b.cardLabel('les festivités'), 'la carte des festivités');
assert.deepEqual([...b.cardNames("J'ai la carte de la temporalité et le lien qui ressort")].sort(), ['lien', 'temporalite']);
assert.ok(!b.namesACard('Le lien est bien présent, la loi du silence'), 'mots courants : pas des cartes sans « carte »');
assert.ok(b.namesMajor('Le Chariot sort') && b.namesMajor("j'ai la carte de la lune") && !b.namesMajor('tout le monde le sait'));
assert.ok(b.replyProblems(["J'ai l'Empereur qui sort"], [], 'carte').problems.some((x) => x.includes('arcane')));
assert.ok(b.replyProblems(['La carte du désert montre un blocage'], [], 'carte').problems.some((x) => x.includes('montre')));
assert.ok(!b.seasonMismatch("En temporalité j'ai la carte du printemps donc c'est courant avril"));
assert.ok(b.seasonMismatch("J'ai la carte de l'hiver donc courant juillet"));
for (let k = 1; k <= 4; k++) { const [card, month] = b.seasonCardFor(k); assert.ok(b.SEASON_MONTHS[card].includes(['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'].indexOf(month) + 1)); }
assert.ok(b.timeInstruction([C('il revient quand ?')], () => 0.95).includes('carte de saison'));

// Une carte dans environ une conversation sur deux, pas à chaque lecture ; approche « question » et style « curieuse » rares.
const plain = [C('x'), L('Je le vois revenir vers vous très vite, sur la fin du mois'), C('et lui ?')];
for (const style of Object.keys(b.STYLES)) {
  const picks = runs(2000, () => b.pickApproach(plain, style));
  const share = picks.filter((x) => b.CARD_APPROACHES.has(x)).length / picks.length;
  assert.ok(share > 0.08 && share < 0.45, `${style} ${share}`);
  assert.ok(picks.filter((x) => x === 'question').length / picks.length <= 0.07, style);
}
assert.ok(runs(50, () => b.pickApproach([C('x'), L("J'ai la carte du désert qui ressort"), C('et ?')], 'tarologue')).every((x) => x === 'simple'));
const styles = runs(2000, (_, i) => b.conversationStyle(`p|${i}`));
assert.ok(new Set(styles).size === 4 && styles.filter((s) => s === 'curieuse').length / styles.length <= 0.07);

// Jamais de date au jour près.
for (const t of ['vers le 12 décembre', 'mi-février', 'Il revient le 15', 'autour du 20']) {
  assert.ok(b.hasExactDate(t), t);
  assert.ok(!b.hasExactDate(b.softenDates(t)), b.softenDates(t));
}
for (const t of ['dans les 10 jours environ', 'courant décembre', 'Julien, né le 3 mai 1990', 'le 1er rendez-vous', 'sur la fin du mois']) assert.ok(!b.hasExactDate(t), t);
assert.equal(b.softenDates('Vers le 12 décembre il écrit'), 'courant décembre il écrit');
assert.ok(!b.hasExactDate("appelez le 3114 ou le 15 en cas d'urgence"), 'un numéro, pas une date');
assert.ok(b.languageInstruction([C('Hi, will my boyfriend propose to me this year?')]).includes('anglais'));
assert.equal(b.languageInstruction([C('Est-ce que Julien va revenir vers moi ?')]), '');
assert.ok(!b.situation('minutes').includes('temps qui reste') || b.situation('minutes').includes('ne parle pas du temps qui reste'));
assert.ok(b.timeInstruction([C('il revient quand ?')]).includes('JAMAIS de jour précis'));
assert.ok(!/(^|[^a-z])mi-/.test(b.nowContext()), 'repères calculés sans « mi-mois »');

// Tutoiement seulement si la cliente tutoie, jamais à cause du nombre de visites.
const regular = P({ visits: 168 });
assert.ok(b.relationRules(regular, false).includes('Vouvoie-la') && !b.relationRules(regular, false).includes('Tutoie-la.'));
assert.equal(b.usesTu([C('Bonjour, il va revenir ?')], regular), false);
assert.equal(b.usesTu([C('tu peux regarder pour lui ?')], P()), true);

// Ouvertures d'Aura, et seulement elles (aucune prédiction possible dans un accueil).
const evening = new Date('2026-12-01T18:30:00Z');
assert.deepEqual(b.openingLines(P(), Math.random, evening), ['Bonsoir enchantée 😌', 'Comment puis-je vous aider ?']);
assert.deepEqual(b.openingLines(P({ visits: 3, hoursSinceLast: 20 })), ['Re 😌']);
assert.equal(b.openingLines(P({ visits: 12 }))[0], 'Coucouuu');
assert.ok(['Des nouvelles ?', 'Alors quoi de neuf'].includes(b.openingLines(P({ visits: 12 }))[1]));
assert.deepEqual(b.OPEN_QUESTIONS.vous, ['Comment puis-je vous aider ?', 'Oui dites-moi 😌', 'Comment ça va ?']);

// Peu de questions : une au plus tous les 4 tours, jamais à la première lecture ; plus de question finale par défaut.
assert.equal(b.questionAllowed([L('Comment puis-je vous aider ?'), C('x'), L('Il revient'), C('y')]), false);
assert.equal(b.questionAllowed([L('Bonjour'), C('a'), L('Il revient'), C('b'), L('Oui'), C('c'), L("Pour moi c'est clair"), C('d')]), true);
assert.ok(b.questionInstruction('reading', [C('x')]).includes('AUCUNE question'));
assert.equal(b.endsWithQuestion, undefined);
assert.equal(b.endingInstruction, undefined);

// Limites de messages ; première lecture en un seul long message.
assert.equal(b.LIMITS.reading.parts, 2);
assert.ok(b.LIMITS.followup.parts <= 2);
const reading = "Alors je vois un vrai retour vers vous, il pense à vous mais il est freiné par des craintes, il a peur de mal faire, de son côté rien n'est terminé, sur la fin du mois j'ai des communications à venir et un rapprochement";
assert.deepEqual(b.oneMessage([reading]), [reading]);
assert.deepEqual(b.oneMessage(['Alors je vois un retour. Il pense à vous.', 'Sur la fin du mois un visuel']), ['Alors je vois un retour, il pense à vous, sur la fin du mois un visuel']);
assert.ok(b.chunkLong(reading).length > 1, 'les autres réponses restent découpées');

// Écriture de chat : apostrophe droite, minuscule initiale ≈ 40 %, jamais sur un prénom ; corrections « *mot » rares.
const outs = runs(600, () => ai.humanize(['C’est clair qu’il pense à vous', 'Il revient', 'Julien revient']));
assert.ok(!outs.flat().some((x) => x.includes('’')));
const low = outs.filter((o) => o.length === 3 && o[1] === 'il revient').length / outs.length;
assert.ok(low > 0.25 && low < 0.6, String(low));
assert.ok(!outs.flat().includes('julien revient'));
assert.ok(outs.flat().filter((x) => x.startsWith('*')).length / outs.flat().length < 0.02);
assert.ok(runs(300, () => b.chatWriting(["Ce n'est pas grave"])).flat().some((x) => x.includes("c'est pas")));

// Mots : ses collocations permises, les formules vagues toujours interdites.
assert.deepEqual(b.hedges("Il faut patienter un peu, énergie tierce, dynamique évitante, N'hésitez pas à me tenir au courant"), []);
assert.deepEqual(b.hedges('Une énergie de blocage autour de lui'), []);
assert.deepEqual(b.hedges('Une énergie forte'), []);
assert.deepEqual(b.hedges('Une énergie forte', [L('Je sens une énergie lourde')]), ['energie']);
const bad = b.hedges("Patience, c'est un tournant, n'hésitez pas à revenir, je reste disponible, un bel équilibre");
for (const w of ['patience', 'tournant', "n'hesitez pas", 'je reste disponible', 'equilibre']) assert.ok(bad.includes(w), w);
assert.equal(b.cleanStockPhrases('Merci pour votre confiance'), '');
assert.equal(b.cleanStockPhrases('Merci pour votre confiance', true), 'Merci pour votre confiance');

// Accusé de réception : « Super merci » environ une fois sur deux.
const lines = runs(4000, () => b.receivedLine());
const share = lines.filter((x) => x.startsWith('Super merci') && !x.includes('concentre')).length / lines.length;
assert.ok(share > 0.42 && share < 0.58, String(share));
for (const x of ['Allez je regarde ça 😌', 'Ok je regarde', "Allez c'est parti"]) assert.ok(lines.includes(x), x);

// Détresse : le 3114 seulement sur un signal explicite ; tristesse ambiguë = question douce.
for (const t of ['je sombre complètement', "je suis déprimée depuis qu'il est parti", "j'ai envie de pleurer"]) {
  assert.ok(!DISTRESS_RE.test(t), t);
  assert.ok(b.sadnessInstruction([C(t)]).includes('question douce'), t);
}
assert.ok(DISTRESS_RE.test("j'ai envie de mourir"));
// Jamais de message tout fait déclenché par un mot : le modèle rassure dans le contexte.
const persona = require('../dist/laura-persona');
assert.equal(persona.DISTRESS_REPLY, undefined); assert.equal(persona.MINOR_REPLY, undefined); assert.equal(b.guardReply, undefined);
assert.match(LAURA_SYSTEM_PROMPT, /JAMAIS de message tout fait/); assert.match(LAURA_SYSTEM_PROMPT, /dans son contexte/);

// Messages fixes et exemples : pas de 🙏 ni ✨, pas de « ma belle », pas de messagerie gratuite sur le site ; garde-fous présents.
const fixed = JSON.stringify([ai.IDLE_VARIANTS, ai.GOODBYE_MESSAGES, ai.AI_TROUBLE_MESSAGE, LAURA_FEW_SHOTS, b.OPEN_QUESTIONS, b.RECEIVED_LINES]);
assert.ok(!fixed.includes('🙏') && !fixed.includes('✨') && !fixed.includes('ma belle') && !fixed.includes('messagerie gratuite'));
assert.ok(!LAURA_FEW_SHOTS.some((m) => m.role === 'assistant' && (b.namesMajor(m.content) || b.hasExactDate(m.content))));
for (const w of ['GROSSESSE', 'RITUELS', 'MANIPULATION', 'DÉNIGREMENT', 'HOMME MARIÉ', 'PRÉDICTION CONTESTÉE']) assert.ok(LAURA_SYSTEM_PROMPT.includes(w), w);
assert.ok(b.RULES.includes("Je n'ai pas la reprise de couple mais je n'ai pas la rupture de lien non plus"));
assert.ok(!b.situation('thanks').includes('messagerie gratuite'));

// Délai redemandé : redit mot pour mot (jamais « précisé »), redite permise.
const h = [C('Antoine va revenir ?'), L('alors oui, une reprise de contact courant février, par message'), C('Et ce sera quand exactement ?')];
assert.equal(b.saidDelay(h), 'courant février');
assert.ok(b.repeatRequest(h) && b.timeInstruction(h).includes('« courant février »'));
assert.ok(b.repeatRequest([...h.slice(0, 2), C('Vous êtes sûre ? Vous aviez dit quoi déjà comme date ?')]));
assert.ok(!b.repeatRequest([...h.slice(0, 2), C('Et pour mon travail ?')]));
assert.equal(b.replyProblems(['Je reste sur courant février, une reprise de contact'], h, 'simple', true).problems.length, 0);
// Consignes : réponse fixe dans le rôle ; prénom déjà demandé : situation dédiée.
assert.ok(b.NO_NAME_NOTE.includes('Ne le redemande pas') && b.NO_NAME_NOTE.includes('énergie tierce'));
assert.ok(b.askedNameAlready([L("Il s'appelle comment ?")]));

// Irrégulier comme Aura (actions 1 à 6) : forme des tours tirée selon ses chiffres, réactions, tics, entrées variées, rythme, emojis.
const mid = [C("Il m'a écrit hier soir, il veut me revoir")];
const draws = runs(4000, () => b.turnParts(mid));
const one = draws.filter((n) => n === 1).length / draws.length;
assert.ok(one > 0.42 && one < 0.54 && draws.includes(4), String(one));
const short = runs(2000, () => b.turnParts([C('ok merci')]));
assert.ok(short.filter((n) => n === 1).length / short.length > 0.58 && !short.includes(4));
assert.ok(b.shapeInstruction(1).includes('1 message') && b.shapeInstruction(3).includes('3 messages'));
assert.deepEqual(b.fitParts(['Oui il pense à vous', 'Il hésite encore', 'Faut pas le relancer'], 2), ['Oui il pense à vous', 'Il hésite encore, faut pas le relancer']);
assert.deepEqual(b.fitParts(["Pour moi c'est oui", 'Il revient'], 1), ["Pour moi c'est oui, il revient"]);
assert.deepEqual(b.addReaction(["Pour moi c'est clair"], mid, 2, () => 0), ["D'accord je vois", "Pour moi c'est clair"]);
assert.equal(b.addReaction(["Pour moi c'est non"], [C('Il va revenir ?')], 2, () => 0)[0], 'Alors');
assert.deepEqual(b.addReaction(["Pour moi c'est clair"], [C("Je suis déprimée depuis qu'il est parti")], 2, () => 0), ["Pour moi c'est clair"]);
for (const t of ['Je suis là pour vous aider', "Je ne peux pas conclure qu'il vous trompe", 'Il faut privilégier une conversation avec lui', 'Je ne donne jamais de jour précis']) assert.ok(b.hedges(t).length, t);
assert.deepEqual(b.hedges("Pour moi c'est oui, il revient courant février"), []);
assert.ok(new Set(runs(300, () => b.readingShape(''))).size > 10);
const mem = '[Chats précédents]\nClient (1 décembre 2026) : il revient ?\nAura (1 décembre 2026) : Alors oui il revient, courant mars';
assert.deepEqual(b.pastOpeners(mem), ['Alors oui il revient']);
assert.ok(runs(200, () => b.readingShape(mem)).every((x) => !x.includes('« Alors »')));
assert.ok(runs(50, () => ai.nextPartDelayMs('Super merci', 'Alors je vois un retour')).every((ms) => ms >= 20000 && ms <= 45000));
const delays = runs(300, () => ai.replyDelayMs('ok', 'Oui'));
assert.ok(Math.min(...delays) >= 3000 && Math.max(...delays) <= 18000 && Math.max(...delays) - Math.min(...delays) > 1000);
assert.ok(b.laughInstruction([C('mdr il est trop bête')]).includes('ris avec elle') && b.laughInstruction([C('il revient ?')]) === '');
assert.deepEqual(b.lauraEmojis(['Courage 💛', 'je suis avec vous 🙏😌', 'trop bien 😂']), ['Courage', 'je suis avec vous 😌', 'trop bien']);
assert.deepEqual(b.lauraEmojis(['Ptdrrr 😂😂😂']), ['Ptdrrr 😂😂😂']);
// Détresse explicite : détectée en coulisse seulement ; « en finir avec lui » n'est pas un signal.
assert.ok(b.explicitDistress([C("je veux plus vivre, j'ai envie de mourir")]) && b.explicitDistress([C('je vais disparaître et ce sera mieux pour tout le monde')]));
assert.ok(!b.explicitDistress([C("j'ai envie d'en finir avec lui, il me tue")]) && !b.explicitDistress([C('je veux disparaître de sa vie')]));
assert.equal(b.ensureHelpline, undefined); // jamais de 3114 ajouté par le code
assert.equal(b.softenDates('Appelez le 112 ou le 15, tout de suite'), 'Appelez le 112 ou le 15, tout de suite');
// Jamais de « hein » ajouté au hasard (il tombait sur l'accueil : « Bonjour enchantée 😌 hein »).
assert.ok(runs(3000, () => b.chatWriting(['Bonjour enchantée 😌', 'Il revient'], Math.random).join(' ')).every((x) => !/hein/.test(x)));

console.log('AI brain: oracle cards, no major arcana, no exact dates, tu only if the client says tu, straight apostrophes, message limits, allowed and banned words passed.');
