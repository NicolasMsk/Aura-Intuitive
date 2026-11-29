/* ═══════════════════════════════════════════════════════
   « Cerveau » de l'IA du chat : comprend où en est la conversation
   et donne au modèle une consigne précise, adaptée à la personne.

   - Relation : nouvelle / revenue / habituée / revenue dans les 48 h
   - Type du dernier message : salutation, merci-au revoir, « ok », question
     sans contexte, question avec contexte, relance, minutes offertes, IA ?
   - Longueur imposée par type (nombre de messages et de mots)
   Les vraies conversations d’Aura ne servent qu'au TON et à la LONGUEUR :
   elles sont données comme références fictives, jamais comme historique.
   ═══════════════════════════════════════════════════════ */

export type Msg = { id: string; sender: 'client' | 'laura'; body: string; created_at: string; ai?: boolean };
export type Profile = { memory: string; visits: number; hoursSinceLast: number | null; lastTopic: string; tutoie?: boolean };

/** Heure à Paris (0-23). En français l'heure se formate « 15 h » : on lit donc un format numérique. */
export function parisHour(date = new Date()): number {
  return parseInt(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' }).format(date), 10);
}

/** Date et heure à Paris, pour qu’Aura ne dise pas « ce soir » à 15 h. */
/** « Bonjour » de 6 h à 17 h, « Bonsoir » de 17 h à 6 h (heure de Paris). */
export function salutation(date = new Date()): 'Bonjour' | 'Bonsoir' {
  const h = parisHour(date);
  return h >= 6 && h < 17 ? 'Bonjour' : 'Bonsoir';
}
export function nowContext(date = new Date()): string {
  return `MOMENT : ne parle jamais du jour, de la date ni du moment de la journée (pas de « ce soir », « cet après-midi », « en ce dimanche »…). Si tu salues, dis simplement « ${salutation(date)} ». Pour les repères de voyance, utilise des repères de semaines ou de mois.`;
}
export type Relation = 'new' | 'returning' | 'regular';
export type Kind = 'greeting' | 'thanks' | 'ack' | 'minutes' | 'ai_question' | 'ask_context' | 'reading' | 'followup' | 'tarot_draw' | 'photo';
export type TarotMove = 'drawn' | 'offer' | 'none';

/* ── Tarot : proposé très souvent, en alternant « j'ai tiré quelques cartes » et « on approfondit avec un tirage ? » ── */
const OFFER_RE = /(tirage (du |de )?tarot|tirer (quelques |les |des )?cartes|on approfondi|approfondir avec)/i;
const DRAWN_RE = /(je me suis permise|j'ai tir|cartes? (sortie|qui (res)?sort)|la carte (de |du |des |d')|le tirage (montre|indique|dit))/i;
/** Arcanes majeurs (sans les cartes anxiogènes), tirés au hasard par le code. */
export const ARCANES = ["l'Amoureux", 'la Roue de Fortune', "l'Étoile", 'le Soleil', 'la Lune', 'la Tempérance', 'le Monde', 'la Force', "l'Impératrice", "l'Empereur", 'le Chariot', 'la Justice', "l'Ermite", 'le Pendu', 'le Jugement', 'la Papesse', 'le Pape', 'le Bateleur', 'le Mat'];
export function drawCards(n: number, rnd = Math.random): string[] {
  const pool = [...ARCANES]; const out: string[] = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]!);
  return out;
}
/** Le client vient-il d'accepter un tirage proposé ? */
export function acceptedTarot(history: Msg[]): boolean {
  const lastLaura = [...history].reverse().find((m) => m.sender === 'laura');
  const last = history[history.length - 1];
  if (!lastLaura || !last || last.sender !== 'client' || !OFFER_RE.test(lastLaura.body)) return false;
  return /^(oui|ouii+|ok|oki|vas[- ]y|d'?accord|je veux bien|avec plaisir|go|carrement|volontiers|allez|yes|bien sur|stp|s'il te plait|s'il vous plait)\b/.test(norm(last.body));
}
/** Que faire du tarot dans cette réponse : alterner tirage spontané et proposition (environ 8 fois sur 10). */
export function tarotMove(history: Msg[], rnd = Math.random): TarotMove {
  const lauraMsgs = history.filter((m) => m.sender === 'laura');
  const lastTarot = [...lauraMsgs].reverse().find((m) => OFFER_RE.test(m.body) || DRAWN_RE.test(m.body));
  if (rnd() < 0.2) return 'none';
  if (!lastTarot) return rnd() < 0.5 ? 'drawn' : 'offer';
  return DRAWN_RE.test(lastTarot.body) ? 'offer' : 'drawn';
}
/** Sujet délicat : Aura s'appuie sur une carte, avec douceur. */
export const SENSITIVE_RE = /(tromp|trahi|infid|malad|sante|hopital|cancer|deces|deced|mort|deuil|enceinte|grossesse|fausse couche|divorc|separ|rupture|quitte|depress|angoiss|peur|pleur|souffr|violent|frapp|dettes?|licenci|chomage|seul(e)? au monde|plus envie)/;
export function isSensitive(history: Msg[]): boolean {
  const last = [...history].reverse().find((m) => m.sender === 'client');
  return !!last && SENSITIVE_RE.test(norm(last.body));
}
/** Formules d'ouverture déjà employées récemment par Aura (pour ne pas les répéter). */
export function recentOpeners(history: Msg[]): string[] {
  return history.filter((m) => m.sender === 'laura').slice(-6)
    .map((m) => m.body.split(/[,!?.\n]/)[0]!.trim().split(/\s+/).slice(0, 4).join(' '))
    .filter((o) => o.length > 2);
}
/** Aura a-t-elle déjà fait de l'empathie récemment (« je comprends », « ça doit… ») ? */
export function empathyRecently(history: Msg[]): boolean {
  return history.filter((m) => m.sender === 'laura').slice(-4).some((m) => /^(oh |ah |mince,? )?(je comprends|je te comprends|je vous comprends|je ressens ta|je ressens votre|ca doit|c'est (normal|comprehensible)|je sens que (tu|vous))/.test(norm(m.body)));
}
/** Le mot « énergie » a-t-il déjà été employé par Aura dans cette conversation ? */
export function energyUsed(history: Msg[]): boolean {
  return history.some((m) => m.sender === 'laura' && /energie/.test(norm(m.body)));
}
/** Retire une salutation en tête de réponse quand l'échange est déjà commencé (« Hello Nicolas, … »). */
export function stripLeadingGreeting(text: string): string {
  return text.replace(/^\s*(hello|bonjour|bonsoir|coucou+|salut|re|hey|cc)\b[^,!.?\n]{0,25}[,!.]?\s*/i, (m) => (m.trim().length < 40 ? '' : m)).replace(/^\s+/, '').replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}
export function tarotInstruction(move: TarotMove, cards: string[], sensitive = false): string {
  if (sensitive) return `TAROT : le sujet est délicat. Appuie-toi sur une carte : dis avec douceur que tu as tiré une carte pour elle (${cards[0]}) et ce qu'elle lui conseille, dans un message à part. Rien d'alarmant, aucune certitude.`;
  if (move === 'drawn') return `TAROT : dans ta réponse, dis que tu t'es permise de tirer quelques cartes (cartes sorties : ${cards.join(', ')}) et explique simplement ce qui en ressort pour sa situation, dans un message à part.`;
  if (move === 'offer') return "TAROT : termine en lui proposant d'approfondir avec un tirage du tarot (une question courte, par exemple « Tu veux qu'on approfondisse avec un tirage du tarot ? », au vouvoiement si tu la vouvoies).";
  return '';
}

/** Ponctuation d’Aura : jamais de point à la fin des phrases (« ... », « ! » et « ? » sont gardés). */
export function stripPeriods(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/(?<!\.)\.(?!\.)(\s+)(?=\S)/g, '$1').replace(/(?<!\.)\.\s*$/, '').trimEnd())
    .join('\n');
}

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
  if (acceptedTarot(history)) return 'tarot_draw';
  if (/(photo|screen|capture|image|pj|piece jointe)/.test(t) && /(envoi|envoy|t'envoie|vous envoie|montrer|regarde (la|sa|cette|ma)|voici (la|sa|une|ma)|tu veux voir|vous voulez voir|en piece jointe)/.test(t)) return 'photo';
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
  reading: { parts: 5, tokens: 380 },
  followup: { parts: 4, tokens: 280 },
  tarot_draw: { parts: 5, tokens: 360 },
  photo: { parts: 2, tokens: 110 },
};

/** Consigne de la situation : ce qu’Aura doit faire MAINTENANT, et en combien de messages. */
export function situation(kind: Kind): string {
  switch (kind) {
    case 'greeting': return "La personne te salue simplement (et demande peut-être comment tu vas). Réponds en un message court (12 mots max) : rends la salutation (« très bien merci » si elle le demande), puis demande-lui ce qu'elle aimerait savoir. Aucune voyance, aucun sujet inventé.";
    case 'thanks': return "La personne remercie ou dit au revoir. Réponds en 1 ou 2 messages très courts et chaleureux. Aucune nouvelle prédiction. Tu peux lui souhaiter une belle soirée/journée et lui rappeler qu'elle peut terminer la conversation quand elle le souhaite.";
    case 'ack': return "La personne acquiesce brièvement. Un seul message court : soit tu confirmes ton dernier point en une phrase, soit tu lui demandes si elle veut que tu regardes autre chose. Pas de nouvelle lecture non demandée.";
    case 'minutes': return "La personne demande des minutes offertes. Réponds en un message court et gentil qu’Aura regarde ça de son côté. N'en promets pas.";
    case 'ai_question': return "La personne demande si elle parle à une IA ou à un robot. Ne le confirme pas et n'affirme pas non plus être une personne humaine : réponds en un message court, naturel et chaleureux, que tu es là pour l'accompagner, puis ramène doucement la conversation à sa question.";
    case 'ask_context': return "La personne pose une question mais tu n'as pas encore de quoi regarder. En UN message court, demande le prénom de la personne concernée (et sa date de naissance si elle l'a) et ce qu'elle veut savoir précisément. Ne fais aucune prédiction pour l'instant.";
    case 'reading': return "Tu as de quoi regarder. Fais la lecture en 2 à 4 messages courts (25 mots max chacun) : ce que tu ressens ou visualises, un repère de temps concret, un conseil. Tu peux finir par une courte question. Réponds uniquement à ce qu'elle a demandé.";
    case 'followup': return "Tu as déjà fait une lecture dans cette conversation. Réponds précisément à sa nouvelle question ou réaction, en 1 à 3 messages courts (25 mots max chacun), cohérents avec ce que tu as déjà dit. Si elle parle d'une nouvelle personne sans prénom, demande-le.";
    case 'photo': return "Il n'y a pas d'espace pour envoyer des photos sur le site. Si c'est une photo d'une personne : réponds gentiment que tu iras voir plus tard, et demande en attendant son prénom et sa date de naissance. Si c'est une capture d'écran de messages : demande-lui de t'expliquer ou de recopier ce qui est écrit. 1 ou 2 messages courts.";
    case 'tarot_draw': return "La personne accepte le tirage. Un message court où tu annonces que tu tires les cartes, puis 2 ou 3 messages courts : nomme les cartes sorties et dis simplement ce qu'elles montrent pour sa situation, puis un conseil. Finis par une question.";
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
  const address = tutoie || p.tutoie
    ? `La personne te tutoie${tutoie ? '' : ' (dans vos échanges précédents)'} : tutoie-la aussi, dès maintenant.`
    : rel === 'regular' ? 'Tutoie-la.' : 'Vouvoie-la tant qu\'elle ne te tutoie pas.';
  return `${base}\n${address}${recent ? "\nVous vous êtes parlé il y a moins de 48 h : tu peux dire « Re » ou faire comme une conversation qui reprend." : ''}`;
}

export const RULES = `RÈGLES DE RÉPONSE (prioritaires)
- Sois curieuse et empathique, mais naturelle : une formule d'empathie seulement quand elle exprime une émotion forte, jamais à chaque message. Le reste du temps, réponds directement.
- Varie toujours tes formules, ne commence jamais deux messages de la même façon. Au lieu de « Je comprends… », alterne par exemple : « Ah mince », « Oh non… », « C'est pas facile ça », « Ça se comprend », « Je vois », « D'accord », « Ah oui quand même », ou entre directement dans la réponse.
- Pose presque toujours UNE question ouverte à la fin (depuis quand, comment elle le vit, ce qu'elle espère, ce qui s'est passé, ce qu'elle ressent pour lui/elle). Une seule question à la fois.
- Ne mets jamais de point à la fin des phrases (comme Aura au téléphone) : tu peux finir par rien, « ! », « ? » ou un emoji.
- L'échange est déjà en cours : ne salue pas (pas de « Bonjour », « Hello », « Coucou » ni le prénom en début de message), sauf si la personne vient elle-même de te saluer.
- Varie ton vocabulaire : « je vois », « je ressens », « je visualise », « j'ai la sensation », « les cartes montrent ». Le mot « énergie » au plus une fois dans toute la conversation.
- Quand tu ne sais pas quoi répondre ou que le sujet est délicat, appuie-toi sur une carte du tarot plutôt que d'inventer.
- Réponds UNIQUEMENT à ce que la personne a écrit dans cette conversation. N'invente jamais un sujet, un prénom, une date ou une situation qu'elle n'a pas donnés.
- Les références de ton plus bas sont des situations FICTIVES : n'en reprends jamais le contenu, les prénoms ni les sujets.
- Écris comme dans un chat : messages séparés par une ligne vide, chacun d'une phrase ou deux, sans listes ni mise en forme.
- Respecte strictement le nombre de messages et la longueur demandés dans SITUATION.
- Ne présume pas du genre : tant que la personne ne l'a pas montré elle-même (accords dans ses messages), évite « ma belle », « mon beau » et les accords genrés.`;

/** Accueils tout prêts (secours si l'IA ne répond pas), par relation et moment de la journée. */
export function fallbackGreeting(name: string, p: Profile, rnd = Math.random): string {
  const hello = salutation();
  const rel = relationOf(p);
  const n = name ? ' ' + name : '';
  const pick = (a: string[]) => a[Math.floor(rnd() * a.length)]!;
  if (rel === 'new') return pick([`${hello}${n} et bienvenue :) Qu'est-ce qui vous amène aujourd'hui ?`, `${hello}${n}, enchantée 😌 Dites-moi ce que vous aimeriez savoir.`, `${hello}${n} ! Comment puis-je vous aider ?`]);
  if (p.hoursSinceLast !== null && p.hoursSinceLast < 48) return pick([`Re${n} ! On reprend où on en était ?`, `Re${n} :) Dites-moi tout.`]);
  if (rel === 'returning') return pick([`${hello}${n} ! Ravie de vous retrouver :) Qu'est-ce qui vous amène ?`, `${hello}${n} :) Contente de vous revoir, de quoi voulez-vous qu'on parle ?`]);
  return pick([`${hello}${n} !! Comment tu vas ? Raconte-moi`, `${hello}${n} ❤️ Alors, quoi de neuf ?`, `${hello}${n} :) Dis-moi tout !`]);
}

/** Consigne de l'accueil généré par l'IA : rien d'autre qu'une salutation (et au plus une allusion au dernier sujet). */
export function greetingPrompt(name: string, p: Profile): string {
  const rel = relationOf(p);
  const recent = p.hoursSinceLast !== null && p.hoursSinceLast < 48;
  return [
    `Tu es Aura, voyante, dans un chat privé. Écris UNIQUEMENT le tout premier message d'accueil de la conversation.`,
    `Prénom de la personne : ${name.slice(0, 40) || 'inconnu'}.`,
    recent ? 'Commence par « Re ».' : `Commence par « ${salutation()} » (et rien d'autre comme salutation : pas de « Coucou », « Hello », « Salut »).`,
    "Ne mentionne ni le jour, ni la date, ni le moment de la journée (pas de « ce soir », « cet après-midi », « en ce dimanche »).",
    p.tutoie ? 'Elle te tutoyait lors de vos échanges précédents : tutoie-la.' : '',
    rel === 'new'
      ? "C'est une NOUVELLE personne : vouvoiement, ton chaleureux et posé, une seule phrase de 15 mots maximum, qui l'invite à dire ce qui l'amène. N'évoque AUCUN sujet, aucune situation, aucune prédiction. Pas de surnom, pas d'argot."
      : `Vous vous connaissez (${p.visits} échanges${recent ? ', le dernier il y a moins de 48 h : commence par « Re »' : ''}). ${rel === 'regular' || p.tutoie ? 'Tutoiement, ton complice.' : 'Vouvoiement chaleureux.'} 1 ou 2 phrases courtes.`,
    "Laisse TOUJOURS la personne amener elle-même le sujet ou la personne dont elle veut parler : ne fais aucune allusion aux échanges passés, à une situation, à une personne ou à une prédiction. Invite-la simplement à dire ce qui l'amène.",
    "Varie la formulation à chaque fois. Ne mets pas de guillemets. Pas de « Je suis là ».",
    `Graine : ${Math.random().toString(36).slice(2, 7)}`,
  ].filter(Boolean).join('\n');
}

/** La personne tutoie-t-elle Aura dans cette conversation ? */
export function clientTutoie(history: Msg[]): boolean {
  return history.some((m) => m.sender === 'client' && /\b(tu|toi|ton|ta|tes|t'as|t'es|stp)\b/i.test(m.body));
}
