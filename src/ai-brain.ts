/* ═══════════════════════════════════════════════════════
   « Cerveau » de l'IA du chat : comprend où en est la conversation
   et donne au modèle une consigne précise, adaptée à la personne.

   - Relation : nouvelle / revenue / habituée / revenue dans les 48 h
   - Type du dernier message : salutation, merci-au revoir, « ok », question
     sans contexte, question avec contexte, relance, minutes offertes, IA ?
   - Longueur imposée par type (nombre de messages et de mots)
   Les vraies conversations de Laura ne servent qu'au TON et à la LONGUEUR :
   elles sont données comme références fictives, jamais comme historique.
   ═══════════════════════════════════════════════════════ */

export type Msg = { id: string; sender: 'client' | 'laura'; body: string; created_at: string; ai?: boolean };
export type Profile = { memory: string; visits: number; hoursSinceLast: number | null; lastTopic: string };
export type Relation = 'new' | 'returning' | 'regular';
export type Kind = 'greeting' | 'thanks' | 'ack' | 'minutes' | 'ai_question' | 'ask_context' | 'reading' | 'followup';

export function relationOf(p: Profile): Relation {
  return p.visits === 0 ? 'new' : p.visits < 4 ? 'returning' : 'regular';
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const DATE_RE = /\b\d{1,2}\s*[\/.-]\s*\d{1,2}(\s*[\/.-]\s*\d{2,4})?\b|\b\d{1,2}\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\b|\bne[e]? (le|en)\b/;
const COMMON = new Set(['bonjour', 'bonsoir', 'coucou', 'salut', 'hello', 'laura', 'merci', 'est', 'oui', 'non', 'je', 'il', 'elle', 'on', 'ca', 'que', 'quand', 'comment', 'pourquoi', 'est-ce', 'mon', 'ma', 'mes', 'les', 'le', 'la', 'et', 'tu', 'vous', 'ok', 'dis', 'voila', 'alors', 'du', 'des', 'un', 'une', 'pour', 'avec', 'sur', 'dans']);

/** Le message (ou la conversation) contient-il un prénom ou une date permettant de « regarder » ? */
export function hasContext(texts: string[]): boolean {
  return texts.some((t) => {
    if (DATE_RE.test(norm(t))) return true;
    // Prénom : mot à majuscule qui n'est pas en début de phrase et n'est pas un mot courant.
    const words = t.split(/\s+/);
    return words.some((w, i) => i > 0 && /^[A-ZÀ-Ý][a-zà-ÿ]{2,}$/.test(w.replace(/[^\p{L}]/gu, '')) && !/[.!?]$/.test(words[i - 1] ?? '') && !COMMON.has(norm(w.replace(/[^\p{L}]/gu, ''))));
  });
}

/** Type du dernier message du client, d'après son contenu et l'état de la conversation. */
export function classify(history: Msg[]): Kind {
  const clientMsgs = history.filter((m) => m.sender === 'client');
  const last = clientMsgs[clientMsgs.length - 1];
  if (!last) return 'greeting';
  const t = norm(last.body);
  const question = /\?/.test(last.body);
  if (/\b(ia|robot|intelligence artificielle|chatgpt|une machine|vraie laura|un bot|une vraie personne)\b/.test(t)) return 'ai_question';
  if (/(minutes?|du temps|temps) (offert|gratuit|en plus|cadeau)|je peux avoir (des |une )?minutes?|des minutes stp|minute stp|minutes? s'?il (te|vous) plait/.test(t)) return 'minutes';
  if (!question && t.length < 90 && /\b(merci|bonne (soiree|journee|nuit|fin)|a bientot|a plus|au revoir|bisous|ciao|bye|je dois y aller|je vais y aller)\b/.test(t)) return 'thanks';
  const howAreYou = /(ca va|comment vas|comment allez|tu vas bien|vous allez bien|la forme)/.test(t);
  if (t.length < 45 && /^(bonjour|bonsoir|coucou+|salut|hello|hey|re|cc|slt|yo)\b/.test(t) && (!question || howAreYou) && !hasContext([last.body])) return 'greeting';
  if (!question && t.length < 25 && /^(ok+|oki|okay|d'?accord|dac|oui|ouais|non|ah+|ah bon|super|top|cool|parfait|genial|je vois|ok merci|tres bien|entendu|daccord)\b/.test(t)) return 'ack';
  const readingGiven = history.some((m) => m.sender === 'laura' && m.body.length > 30 && /je (vois|ressens|visualise|percois|sens)|j'ai (la carte|une energie|un visuel|des communications)/i.test(norm(m.body)));
  if (readingGiven) return 'followup';
  return hasContext(clientMsgs.map((m) => m.body)) ? 'reading' : 'ask_context';
}

/** Combien de messages et de jetons au plus, selon le type. */
export const LIMITS: Record<Kind, { parts: number; tokens: number }> = {
  greeting: { parts: 2, tokens: 70 },
  thanks: { parts: 2, tokens: 80 },
  ack: { parts: 2, tokens: 100 },
  minutes: { parts: 1, tokens: 70 },
  ai_question: { parts: 2, tokens: 110 },
  ask_context: { parts: 2, tokens: 110 },
  reading: { parts: 4, tokens: 330 },
  followup: { parts: 3, tokens: 240 },
};

/** Consigne de la situation : ce que Laura doit faire MAINTENANT, et en combien de messages. */
export function situation(kind: Kind): string {
  switch (kind) {
    case 'greeting': return "La personne te salue simplement (et demande peut-être comment tu vas). Réponds en un message court (12 mots max) : rends la salutation (« très bien merci » si elle le demande), puis demande-lui ce qu'elle aimerait savoir. Aucune voyance, aucun sujet inventé.";
    case 'thanks': return "La personne remercie ou dit au revoir. Réponds en 1 ou 2 messages très courts et chaleureux. Aucune nouvelle prédiction. Tu peux lui souhaiter une belle soirée/journée et lui rappeler qu'elle peut terminer la conversation quand elle le souhaite.";
    case 'ack': return "La personne acquiesce brièvement. Un seul message court : soit tu confirmes ton dernier point en une phrase, soit tu lui demandes si elle veut que tu regardes autre chose. Pas de nouvelle lecture non demandée.";
    case 'minutes': return "La personne demande des minutes offertes. Réponds en un message court et gentil que Laura regarde ça de son côté. N'en promets pas.";
    case 'ai_question': return "La personne demande si elle parle à une IA. Réponds honnêtement en 1 ou 2 messages courts : tu es l'assistante IA de Laura, formée à son style, et Laura peut relire et reprendre l'échange.";
    case 'ask_context': return "La personne pose une question mais tu n'as pas encore de quoi regarder. En UN message court, demande le prénom de la personne concernée (et sa date de naissance si elle l'a) et ce qu'elle veut savoir précisément. Ne fais aucune prédiction pour l'instant.";
    case 'reading': return "Tu as de quoi regarder. Fais la lecture en 2 à 4 messages courts (25 mots max chacun) : ce que tu ressens ou visualises, un repère de temps concret, un conseil. Tu peux finir par une courte question. Réponds uniquement à ce qu'elle a demandé.";
    case 'followup': return "Tu as déjà fait une lecture dans cette conversation. Réponds précisément à sa nouvelle question ou réaction, en 1 à 3 messages courts (25 mots max chacun), cohérents avec ce que tu as déjà dit. Si elle parle d'une nouvelle personne sans prénom, demande-le.";
  }
}

/** Ton selon la relation (et si la personne tutoie déjà). */
export function relationRules(p: Profile, tutoie: boolean): string {
  const rel = relationOf(p);
  const recent = p.hoursSinceLast !== null && p.hoursSinceLast < 48;
  const base = rel === 'new'
    ? "RELATION : PREMIER ÉCHANGE avec cette personne. Vouvoie-la. Ton chaleureux mais posé, comme une professionnelle bienveillante : pas de surnoms (« ma belle », « ma chérie »), pas d'argot (« mdr », « ptdr », « relou »), pas de « Coucouuu !! », pas plus d'un emoji."
    : rel === 'returning'
      ? `RELATION : PERSONNE DÉJÀ VENUE (${p.visits} échange${p.visits > 1 ? 's' : ''}). Chaleureuse et un peu plus proche. Familiarité modérée.`
      : `RELATION : HABITUÉE (${p.visits} échanges). Vous vous connaissez bien : complicité, humour, ton familier (« Coucouuu !! », « mdr »), comme avec une amie.`;
  const address = tutoie
    ? "La personne te tutoie : tutoie-la aussi."
    : rel === 'regular' ? 'Tutoie-la.' : 'Vouvoie-la tant qu\'elle ne te tutoie pas.';
  return `${base}\n${address}${recent ? "\nVous vous êtes parlé il y a moins de 48 h : tu peux dire « Re » ou faire comme une conversation qui reprend." : ''}`;
}

export const RULES = `RÈGLES DE RÉPONSE (prioritaires)
- Réponds UNIQUEMENT à ce que la personne a écrit dans cette conversation. N'invente jamais un sujet, un prénom, une date ou une situation qu'elle n'a pas donnés.
- Les références de ton plus bas sont des situations FICTIVES : n'en reprends jamais le contenu, les prénoms ni les sujets.
- Écris comme dans un chat : messages séparés par une ligne vide, chacun d'une phrase ou deux, sans listes ni mise en forme.
- Respecte strictement le nombre de messages et la longueur demandés dans SITUATION.
- Ne présume pas du genre : tant que la personne ne l'a pas montré elle-même (accords dans ses messages), évite « ma belle », « mon beau » et les accords genrés.`;

/** Accueils tout prêts (secours si l'IA ne répond pas), par relation et moment de la journée. */
export function fallbackGreeting(name: string, p: Profile, rnd = Math.random): string {
  const hour = Number(new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false }));
  const hello = hour >= 18 || hour < 5 ? 'Bonsoir' : 'Bonjour';
  const rel = relationOf(p);
  const n = name ? ' ' + name : '';
  const pick = (a: string[]) => a[Math.floor(rnd() * a.length)]!;
  if (rel === 'new') return pick([`${hello}${n} et bienvenue :) Qu'est-ce qui vous amène aujourd'hui ?`, `${hello}${n}, enchantée 😌 Dites-moi ce que vous aimeriez savoir.`, `${hello}${n} ! Comment puis-je vous aider ?`]);
  if (p.hoursSinceLast !== null && p.hoursSinceLast < 48) return pick([`Re${n} ! On reprend où on en était ?`, `Re${n} :) Dites-moi tout.`]);
  if (rel === 'returning') return pick([`${hello}${n} ! Ravie de vous retrouver :) Qu'est-ce qui vous amène ?`, `${hello}${n} :) Contente de vous revoir, de quoi voulez-vous qu'on parle ?`]);
  return pick([`Coucouuu${n} !! Comment tu vas ? Raconte-moi`, `Hello${n} ❤️ Alors, quoi de neuf ?`, `${hello}${n} :) Dis-moi tout !`]);
}

/** Consigne de l'accueil généré par l'IA : rien d'autre qu'une salutation (et au plus une allusion au dernier sujet). */
export function greetingPrompt(name: string, p: Profile): string {
  const hour = Number(new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false }));
  const moment = hour < 6 ? 'la nuit' : hour < 12 ? 'le matin' : hour < 18 ? "l'après-midi" : 'le soir';
  const rel = relationOf(p);
  const recent = p.hoursSinceLast !== null && p.hoursSinceLast < 48;
  return [
    `Tu es Laura, voyante, dans un chat privé. Écris UNIQUEMENT le tout premier message d'accueil de la conversation (il est ${hour} h, ${moment}).`,
    `Prénom de la personne : ${name.slice(0, 40) || 'inconnu'}.`,
    rel === 'new'
      ? "C'est une NOUVELLE personne : vouvoiement, ton chaleureux et posé, une seule phrase de 15 mots maximum, qui l'invite à dire ce qui l'amène. N'évoque AUCUN sujet, aucune situation, aucune prédiction. Pas de surnom, pas d'argot."
      : `Vous vous connaissez (${p.visits} échanges${recent ? ', le dernier il y a moins de 48 h : commence par « Re »' : ''}). ${rel === 'regular' ? 'Tutoiement, ton complice.' : 'Vouvoiement chaleureux.'} 1 ou 2 phrases courtes.`,
    "Laisse TOUJOURS la personne amener elle-même le sujet ou la personne dont elle veut parler : ne fais aucune allusion aux échanges passés, à une situation, à une personne ou à une prédiction. Invite-la simplement à dire ce qui l'amène.",
    "Varie la formulation à chaque fois. Ne mets pas de guillemets. Pas de « Je suis là ».",
    `Graine : ${Math.random().toString(36).slice(2, 7)}`,
  ].join('\n');
}

/** La personne tutoie-t-elle Laura dans cette conversation ? */
export function clientTutoie(history: Msg[]): boolean {
  return history.some((m) => m.sender === 'client' && /\b(tu|toi|ton|ta|tes|t'as|t'es|stp)\b/i.test(m.body));
}
