/* ═══════════════════════════════════════════════════════
   Repères pour l'IA du chat : moment présent (date, heure, saison), relation avec la personne,
   tutoiement, minutes offertes, et quelques règles fixes sur le texte (jamais de jour précis,
   pas de point final, ses emojis, pas de double salutation). Rien n'y est tiré au hasard.
   ═══════════════════════════════════════════════════════ */

export type Msg = { id: string; sender: 'client' | 'laura'; body: string; created_at: string; ai?: boolean };
export type Profile = { memory: string; visits: number; hoursSinceLast: number | null; lastTopic: string; tutoie?: boolean; style?: string;
  /** Ses ouvertures des dernières conversations avec cette personne (la plus récente d'abord) : à ne pas reprendre. */
  openings?: string[] };
/** Demande de minutes : secondes offertes à l'instant, « already » (déjà offert dans cette conversation) ou « no » (pas maintenant). */
export type GiftAnswer = number | 'already' | 'no';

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
/* ── Moment présent : date, heure, saison et repères de calendrier déjà calculés ──
   Sans eux, le modèle ignore la date et invente (« dans 5 à 6 semaines… avant le printemps » un 29 novembre). */
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
/** Jour calendaire à Paris, ramené à midi UTC : l'arithmétique en jours ignore les changements d'heure. */
function parisDay(date: Date): Date {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date).map((x) => [x.type, x.value]));
  return new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), 12));
}
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);
const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86400000);
/** « début janvier 2027 », « mi-décembre », « fin décembre » (l'année seulement si elle change). */
function period(d: Date, today: Date): string {
  const day = d.getUTCDate(), m = MONTHS[d.getUTCMonth()]!;
  const label = day <= 10 ? 'début ' + m : day <= 20 ? 'courant ' + m : 'fin ' + m; // jamais « mi-décembre » : Laura ne date pas au jour près
  return d.getUTCFullYear() !== today.getUTCFullYear() ? label + ' ' + d.getUTCFullYear() : label;
}
/** Saisons (dates de début approximatives) et fêtes repères, à leur prochaine occurrence. */
const SEASONS = [
  { name: 'le printemps', of: 'du printemps', bare: 'printemps', m: 2, d: 20 }, { name: "l'été", of: "de l'été", bare: 'été', m: 5, d: 21 },
  { name: "l'automne", of: "de l'automne", bare: 'automne', m: 8, d: 22 }, { name: "l'hiver", of: "de l'hiver", bare: 'hiver', m: 11, d: 21 },
];
const EVENTS = [...SEASONS.map((s) => ({ name: 'début ' + s.of, m: s.m, d: s.d })),{ name: 'Noël', m: 11, d: 25 }, { name: 'Nouvel An', m: 0, d: 1 }, { name: 'Saint-Valentin', m: 1, d: 14 }, { name: 'vacances d’été', m: 6, d: 1 }, { name: 'rentrée de septembre', m: 8, d: 1 }];
function nextOccurrence(today: Date, m: number, d: number): Date {
  const y = today.getUTCFullYear();
  const t = new Date(Date.UTC(y, m, d, 12));
  return t.getTime() >= today.getTime() ? t : new Date(Date.UTC(y + 1, m, d, 12));
}
export function currentSeason(date = new Date()): string {
  const today = parisDay(date);
  // La saison en cours est celle dont le début est le plus récent.
  const starts = SEASONS.map((s) => { const n = nextOccurrence(today, s.m, s.d); return { s, last: n.getTime() === today.getTime() ? n : new Date(Date.UTC(n.getUTCFullYear() - 1, s.m, s.d, 12)) }; });
  const cur = starts.sort((a, b) => b.last.getTime() - a.last.getTime())[0]!;
  const since = daysBetween(cur.last, today);
  const next = SEASONS[(SEASONS.indexOf(cur.s) + 1) % 4]!;
  const untilNext = daysBetween(today, nextOccurrence(today, next.m, next.d));
  return since < 21 ? `début ${cur.s.of}` : untilNext < 28 ? `fin ${cur.s.of} (${next.name} commence dans ${untilNext} jours)` : cur.s.bare;
}
export function nowContext(date = new Date()): string {
  const today = parisDay(date);
  const weekday = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long' }).format(date);
  const time = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date).replace(':', ' h ');
  const h = parisHour(date);
  const moment = h < 6 ? 'la nuit' : h < 12 ? 'le matin' : h < 14 ? 'le midi' : h < 18 ? "l'après-midi" : h < 22 ? 'le soir' : 'tard le soir';
  const span = (a: number, b: number) => { const x = period(addDays(today, a), today), y = period(addDays(today, b), today); return x === y ? x : x + ' / ' + y; };
  const horizons = [
    ['dans 10 jours', span(10, 10)], ['dans 2 semaines', span(14, 14)], ['dans 3 à 4 semaines', span(21, 28)],
    ['dans 5 à 6 semaines', span(35, 42)], ['dans 2 mois', span(60, 61)], ['dans 3 mois', span(90, 91)], ['dans 6 mois', span(182, 183)],
  ].map(([k, v]) => `${k} = ${v}`).join(' · ');
  const events = EVENTS.map((e) => ({ name: e.name, days: daysBetween(today, nextOccurrence(today, e.m, e.d)) }))
    .sort((a, b) => a.days - b.days).slice(0, 6)
    .map((e) => `${e.name} : ${e.days === 0 ? "aujourd'hui" : e.days < 28 ? 'dans ' + e.days + ' jours' : 'dans ~' + Math.round(e.days / 7) + ' semaines'}`).join(' · ');
  const pastMonths = MONTHS.slice(0, today.getUTCMonth());
  // « La fin du mois » et « le mois prochain » : ce qu'ils désignent vraiment aujourd'hui.
  const month = MONTHS[today.getUTCMonth()]!, nextMonth = MONTHS[(today.getUTCMonth() + 1) % 12]!;
  const lastDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0, 12));
  const toMonthEnd = daysBetween(today, lastDay);
  return [
    `MOMENT PRÉSENT (heure de Paris) : nous sommes le ${weekday} ${today.getUTCDate() === 1 ? '1er' : today.getUTCDate()} ${month} ${today.getUTCFullYear()}, il est ${time} (${moment}). Saison : ${currentSeason(date)}.`,
    `REPÈRES DE TEMPS DÉJÀ CALCULÉS (utilise-les tels quels) : ${horizons}.`,
    `« La fin du mois » = fin ${month}, ${toMonthEnd === 0 ? "c'est aujourd'hui" : toMonthEnd < 7 ? `dans ${toMonthEnd} jour${toMonthEnd > 1 ? 's' : ''} seulement : pour un délai de plus d'une semaine, ne dis pas « la fin du mois », dis « sur ${nextMonth} »` : `dans ${toMonthEnd} jours`}. « Le mois prochain » = ${nextMonth}.`,
    `PROCHAINS REPÈRES : ${events}.`,
    'COHÉRENCE TEMPORELLE (obligatoire) :',
    "- Chaque repère de temps que tu donnes doit être dans le futur et cohérent avec la date ci-dessus. Si tu dis « dans X semaines », la période, le mois, la saison ou la fête que tu cites doivent correspondre au tableau (par exemple aujourd'hui, « dans 5 à 6 semaines » = " + span(35, 42) + ').',
    `- Ne cite jamais une saison ou une fête de façon incohérente : n'annonce pas « avant le printemps » ou « avant l'été » pour un délai de quelques semaines si cette saison est encore à plusieurs mois.`,
    "- Le délai dépend de ce que tu ressens pour chaque situation : parfois proche, souvent plus loin (plusieurs mois, une saison, un mois de l'an prochain). Ne ramène pas tout aux prochaines semaines ni aux fêtes de fin d'année, et ne redonne pas les mêmes mois d'une consultation à l'autre par habitude.",
    pastMonths.length ? `- Les mois déjà passés cette année (${pastMonths.join(', ')}) ne peuvent désigner que l'année prochaine : ne dis jamais « d'ici fin ${pastMonths[pastMonths.length - 1]} » comme s'il était à venir.` : '',
    '- Les mois, saisons et fêtes qui apparaissent dans les références de ton sont fictifs : ignore-les, seuls ces repères comptent.',
    "- Ne précise pas l'année quand elle est évidente : dis « début janvier », « sur février », pas « début janvier 2027 ».",
    `- Moment de la journée : ne commence pas tes messages en annonçant la date ou l'heure. Si tu évoques le moment, il doit correspondre à l'heure (${time}, ${moment}) : pas de « bonne journée » le soir, pas de « ce soir » le matin. Si tu salues, dis simplement « ${salutation(date)} ».`,
  ].filter(Boolean).join('\n');
}
export type Relation = 'new' | 'returning' | 'regular';
export type Kind = 'greeting' | 'thanks' | 'ack' | 'minutes' | 'ai_question' | 'ask_context' | 'reading' | 'followup' | 'tarot_draw' | 'photo' | 'forbidden';

/** Sujets sur lesquels Aura ne prédit jamais rien (mort, maladie, grossesse). */
const FORBIDDEN_RE = /\b(mourir|mort|meurt|deces|deceder|decede|cancer|tumeur|leucemie|guerir|guerison|maladie grave|operation|enceinte|grossesse|sterile|fausse couche|bebe)\b/;
/** La question porte-t-elle sur une autre personne (prénom utile) ou sur elle-même (travail, déménagement…) ? */
const THIRD_PERSON_RE = /\b(il|elle|lui|ils|elles|mon ex|mon mari|ma femme|mon copain|ma copine|mon compagnon|ma compagne|mon homme|ce mec|cet homme|cette femme|ma fille|mon fils|ma mere|mon pere|ma soeur|mon frere|mon amie?|mon patron|ma patronne|mon chef|ma cheffe)\b/;

/* ── Tarot : proposé très souvent, en alternant « j'ai tiré quelques cartes » et « on approfondit avec un tirage ? » ── */
const OFFER_RE = /(tirage (du |de )?tarot|tirer (quelques |les |des )?cartes|on approfondi|approfondir avec)/i;

/* ── Dates : jamais au jour près (Laura : 7 messages sur 18 300) ── */
const MONTH_ALT = 'janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre';
const MONTH_ALT_FR = 'janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre';
const NOT_A_DAY = '(?! (?:ans|mois|semaines?|jours|heures?|minutes?|fois|h|eme|ème|e|en cas)(?![a-z]))'; // « le 15 en cas d'urgence » est un numéro
const EXACT_DATE_RE = new RegExp(`(?<!ne )(?<!nee )(?<!nes )(?<![a-z])(?:le|du) (?:(?:1er|\\d{1,2}) (?:${MONTH_ALT})|\\d{1,2}(?![\\da-z])${NOT_A_DAY})|(?<![a-z])mi-? ?(?:${MONTH_ALT})(?![a-z])`);
export const hasExactDate = (text: string) => EXACT_DATE_RE.test(flat(text));
/** Dernier recours : « vers le 12 décembre » / « mi-février » → « courant décembre », « vers le 15 » → « sur le mois ». */
/** Jamais d'adoucissement dans un message qui donne un numéro d'urgence (« appelez le 112 ou le 15 »). */
const EMERGENCY_RE = /(3114|112|samu|urgence|appel)/i;
export function softenDates(text: string): string {
  if (EMERGENCY_RE.test(text)) return text;
  const pre = "(?<![Nn]é )(?<![Nn]ée )(?<![\\p{L}])(?:vers |autour |aux alentours |avant |après |apres |d'ici |pour |jusqu'au |dès )?(?:le|du) ";
  return text
    .replace(new RegExp(`${pre}(?:1er|\\d{1,2}) (${MONTH_ALT_FR})(?![\\p{L}])`, 'giu'), 'courant $1')
    .replace(new RegExp(`(?<![\\p{L}])mi-? ?(${MONTH_ALT_FR})(?![\\p{L}])`, 'giu'), 'courant $1')
    .replace(new RegExp(`${pre}\\d{1,2}(?![\\d\\p{L}])${NOT_A_DAY}`, 'giu'), 'sur le mois');
}
/** Le client vient-il d'accepter un tirage proposé ? */
export function acceptedTarot(history: Msg[]): boolean {
  const lastLaura = [...history].reverse().find((m) => m.sender === 'laura');
  const last = history[history.length - 1];
  if (!lastLaura || !last || last.sender !== 'client' || !OFFER_RE.test(lastLaura.body)) return false;
  return /^(oui|ouii+|ok|oki|vas[- ]y|d'?accord|je veux bien|avec plaisir|go|carrement|volontiers|allez|yes|bien sur|stp|s'il te plait|s'il vous plait)\b/.test(norm(last.body));
}

/** Un résultat de cartes annoncé, y compris si le tirage n'avait pas été demandé explicitement. */
export function isCardDrawResult(text: string): boolean {
  const t = flat(text);
  if (/\bcarte (bancaire|bleue|cadeau|d'identite|de fidelite)\b/.test(t)) return false;
  return /\bj'ai (?:la|les|une|des|deux|trois) cartes?\b/.test(t)
    || /\bje (?:viens de )?(?:tirer|retourner|piocher) (?:la|les|une|des|deux|trois|quelques) cartes?\b/.test(t)
    || /\bj'ai (?:tire|retourne|pioche) (?:la|les|une|des|deux|trois|quelques) cartes?\b/.test(t)
    || /\b(?:la|les|une|des) cartes?\b.{0,80}\b(?:ressort|ressortent|est sortie|sont sorties)\b/.test(t);
}
/** Retire une salutation en tête de réponse quand l'échange est déjà commencé (« Hello Nicolas, … »). */
export function stripLeadingGreeting(text: string): string {
  return text.replace(/^\s*(hello|bonjour|bonsoir|coucou+|salut|re|hey|cc)\b[^,!.?\n]{0,25}[,!.]?\s*/i, (m) => (m.trim().length < 40 ? '' : m)).replace(/^[\s,!.:]+/, '').replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}

const STOCK_THANKS_RE = /^\s*merci (beaucoup |bien )?(pour|de) (votre|ta|ton|vos|tes|ces|cette|les|l') ?(reponse|question|confiance|precisions?|infos?|informations?|message|retour|elements?|details?)s?\s*[,!:.]?\s*/;
const flat = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Retire les phrases bateau : « merci pour ta confiance », « merci pour votre réponse », « je me suis permise de tirer ».
 *  En clôture, « merci pour votre confiance » est permis (Laura le dit en fin de consultation). */
export function cleanStockPhrases(text: string, closing = false): string {
  let t = text.replace(/je me suis permise? de tirer/gi, "j'ai tiré").replace(/je me suis permise? de faire/gi, "j'ai fait").replace(/je me suis permise? de regarder/gi, "j'ai regardé");
  const f = flat(t);
  const m = f.length === t.length ? STOCK_THANKS_RE.exec(f) : null;
  if (m && !(closing && m[0].includes('confiance'))) t = t.slice(m[0].length).replace(/^[\s,!:.]+/, '');
  t = t.trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : '';
}

/** La réponse vouvoie-t-elle la personne ? (« vous deux », « entre vous » ne comptent pas) */
export const addressesWithVous = (text: string) => /\b(votre|vos|vous (etes|avez|allez|devez|pouvez|voulez|verrez|meritez|inquietez|conseille)|dites[- ](lui|moi)|ne vous|je vous|(pour|avec|a) vous|vous (ai|invite|offre|souhaite|propose|accompagne))\b/.test(flat(text));

/** La réponse tutoie-t-elle la personne ? (pour une cliente qui vouvoie) */
export const addressesWithTu = (text: string) => /\b(tu|toi|ton|ta|tes)\b|\bt'(?!il|elle|on)[a-z]|\bdis-moi\b|\bte (dis|conseille|guider|trotte|sens|propose)\b/.test(flat(text));

/** Ponctuation d’Aura : jamais de point à la fin des phrases (« ... », « ! » et « ? » sont gardés). */
/** Mot d'un autre alphabet (cyrillique, grec, arménien, hébreu, arabe, asiatique) : glissement du modèle. */
export const FOREIGN_RE = /[\u0370-\u03ff\u0400-\u04ff\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u3040-\u30ff\u4e00-\u9fff]/;
export const stripForeignWords = (text: string) => text.split(' ').filter((w) => !FOREIGN_RE.test(w)).join(' ').replace(/ {2,}/g, ' ').trim();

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
  if (FORBIDDEN_RE.test(t) && (question || /\b(est-ce|est ce|savoir|dis[- ]moi|dites[- ]moi|quand|va-t-il|va-t-elle|vais-je)\b/.test(t))) return 'forbidden';
  if (/\b(ia|robot|intelligence artificielle|chatgpt|une machine|vraie laura|un bot|une vraie personne)\b/.test(t)) return 'ai_question';
  if (acceptedTarot(history)) return 'tarot_draw';
  // Demande explicite de tirage (« je voudrais un tirage », « tu peux me tirer les cartes ? »).
  if (/(je veux bien|je voudrais|j'aimerais|on peut|vous pouvez|tu peux|pouvez[- ]vous|peux[- ]tu|faites[- ]moi|fais[- ]moi)[^?]{0,25}(tirage|tirer|cartes|tarot)/.test(t)
    || (/\b(un|petit|nouveau|autre|mini) tirage\b/.test(t) && /(stp|svp|s'il (te|vous) pla|\?|peux|pouvez|veux|voudrais|aimerais|fais|faites)/.test(t)
      && !/(pas (besoin )?(de|d'un) tirage|merci pour (ce|le|ton|votre) tirage)/.test(t))) return 'tarot_draw';
  if (/(photo|screen|capture|image|pj|piece jointe)/.test(t) && /(envoi|envoy|t'envoie|vous envoie|montrer|regarde (la|sa|cette|ma)|voici (la|sa|une|ma)|tu veux voir|vous voulez voir|en piece jointe)/.test(t)) return 'photo';
  if (/(minutes?|du temps|temps) (offerte?s?|gratuite?s?|en plus|cadeau)|(m'|me )?(offrir|offre|offrez|donner|donne|donnez|rajouter|rajoute|ajouter|ajoute|avoir|ai droit a) (moi |-moi )?(quelques |des |une |un peu de |deux |trois |\d+ |un peu )?(minutes?|mins?)\b|des minutes stp|minute stp|minutes? s'?il (te|vous) plait/.test(t)) return 'minutes';
  // Elle remercie ET prend congé, même dans un long message : on dit au revoir, pas de nouvelle carte.
  if (!question && /\bmerci\b/.test(t) && /\b(bisous|a bientot|au revoir|bonne (soiree|journee|nuit)|je (te|vous) tiens au courant|je (te|vous) redis)\b/.test(t)) return 'thanks';
  if (!question && t.length < 90 && /\b(merci|bonne (soiree|journee|nuit|fin)|a bientot|a plus|au revoir|bisous|ciao|bye|je dois y aller|je vais y aller)\b/.test(t)) return 'thanks';
  const howAreYou = /(ca va|comment vas|comment allez|tu vas bien|vous allez bien|la forme)/.test(t);
  if (t.length < 45 && /^(bonjour|bonsoir|coucou+|salut|hello|hey|re|cc|slt|yo)\b/.test(t) && (!question || howAreYou) && !hasContext([last.body])) return 'greeting';
  if (!question && t.length < 25 && /^(ok+|oki|okay|d'?accord|dac|oui|ouais|non|ah+|ah bon|super|top|cool|parfait|genial|je vois|ok merci|tres bien|entendu|daccord)\b/.test(t)) return 'ack';
  const readingGiven = history.some((m) => m.sender === 'laura' && m.body.length > 30 && /je (vois|ressens|visualise|percois|sens)|j'ai (la carte|une energie|un visuel|des communications)/i.test(norm(m.body)));
  if (readingGiven) return 'followup';
  // Contexte donné, ou question sur elle-même (travail, déménagement…) : pas de prénom à demander.
  // (« ?? » ou un message trop court : on demande ce qu'elle veut savoir, on n'invente pas de sujet.)
  const aboutSelf = (t.match(/[a-z]{2,}/g) ?? []).length >= 4 && !THIRD_PERSON_RE.test(norm(clientMsgs.map((m) => m.body).join(' ')));
  return hasContext(clientMsgs.map((m) => m.body)) || aboutSelf ? 'reading' : 'ask_context';
}
export function situation(kind: Kind, gift: GiftAnswer = 'no'): string {
  if (kind === 'minutes' && typeof gift === 'number') return `La personne demande des minutes offertes et tu viens de lui en offrir ${Math.round(gift / 60)} (une pastille l'affiche déjà dans la conversation). Dis-le chaleureusement avec tes mots, en un message court, puis reviens à sa question. Ne promets pas d'autres minutes.`;
  if (kind === 'minutes' && gift === 'already') return "La personne redemande des minutes offertes, mais tu lui en as déjà offert dans cette conversation. Réponds gentiment en un message court que c'est déjà fait pour cette fois, sans rien promettre d'autre, puis reviens à sa question.";
  switch (kind) {
    case 'greeting': return "La personne te salue simplement (et demande peut-être comment tu vas). Réponds en un message court (12 mots max) : rends la salutation (« très bien merci » si elle le demande), puis « Comment puis-je vous aider ? » ou « Oui dites-moi 😌 ». Aucune voyance, aucun sujet inventé, aucune prédiction ni rappel d'une prédiction passée.";
    case 'thanks': return "La personne remercie ou dit au revoir. Réponds en 1 ou 2 messages très courts et chaleureux, comme Aura (« Je vous en prie », « Avec plaisir », « N'hésitez pas à me tenir au courant :) », « Belle soirée :* », « Gros bisous <3 », « Courage 😌 »). Tu peux la remercier pour sa confiance. Aucune nouvelle prédiction, jamais « n'hésitez pas à revenir ».";
    case 'ack': return "La personne acquiesce brièvement. Un seul message court : confirme ton dernier point en une phrase, ou un conseil court. Pas de question, pas de nouvelle lecture non demandée.";
    case 'minutes': return "La personne demande des minutes offertes. Pas maintenant : dis-lui gentiment, avec tes mots, que tu ne peux pas en offrir pour l'instant. Ne promets rien (pas de « je regarde ça »), ne pousse pas à en racheter, ne parle pas du temps qui reste, puis reviens à sa question.";
    case 'ai_question': return "La personne demande si elle parle à une IA ou à un robot. Ne le confirme pas et n'affirme pas non plus être une personne humaine : réponds en un message court, naturel et chaleureux, que tu es là pour l'accompagner, puis ramène doucement la conversation à sa question.";
    case 'ask_context': return "La personne pose une question mais tu n'as pas encore de quoi regarder. En UN message court, demande le prénom de la personne concernée (et sa date de naissance si elle l'a) et ce qu'elle veut savoir précisément. Ne fais aucune prédiction pour l'instant. Exception : si elle dit souffrir beaucoup (chagrin, idées noires, envie de mourir…), ne demande rien : rassure-la vraiment, en 2 ou 3 messages chaleureux avant tout le reste (voir SUJETS DÉLICATS).";
    case 'reading': return "PREMIÈRE LECTURE de la conversation : comme Aura, UN SEUL long message de 35 à 75 mots, phrases reliées par des virgules (pas de point), dans la langue de la personne, avec une entrée en matière à toi, naturelle (si elle vient de te donner un prénom ou une date, tu peux la remercier d'abord en deux mots, à ta façon) ; ta réponse nette à SA question y est toujours (« oui il revient », « Pour moi c'est non », « Je n'ai pas la reprise de couple mais je n'ai pas la rupture de lien non plus »), avec ton ressenti sur la personne, ce qui bloque, et le repère de temps. Réponds uniquement à ce qu'elle a demandé. Pas de question.";
    case 'followup': return "Tu as déjà fait la lecture. Réponds précisément à sa nouvelle question ou réaction (toujours une vraie réponse), avec la forme indiquée dans FORME DE CETTE RÉPONSE (comme Aura : « Oui il pense à vous », « Pour moi c'est clair », « Faut pas le relancer »), cohérents avec ce que tu as déjà dit. Si elle parle d'une nouvelle personne sans prénom, demande-le.";
    case 'forbidden': return "Sujet de mort, de maladie ou de grossesse : tu ne fais AUCUNE prédiction là-dessus, ni date, ni pronostic, ni issue, y compris pour une autre personne, et tu ne demandes pas de date de naissance pour ça. En 2 ou 3 messages courts : dis-le avec douceur et franchise (« ça, je ne le regarde jamais »), oriente TOUJOURS vers les médecins (« c'est le rôle des médecins »), soutiens-la sincèrement, puis propose de regarder autre chose qui la concerne (son moral, sa relation, ce qui l'aide à tenir).";
    case 'photo': return "Il n'y a pas d'espace pour envoyer des photos sur le site. Photo d'une personne : explique gentiment que tu ne peux pas la voir ici, et demande OBLIGATOIREMENT son prénom et sa date de naissance (c'est avec ça que tu vas regarder). Si c'est une capture d'écran de messages : demande-lui de t'expliquer ou de recopier ce qui est écrit. 1 ou 2 messages courts.";
    case 'tarot_draw': return "La personne veut le tirage. 2 ou 3 messages courts : les cartes sorties (« J'ai la carte de… », « … qui ressort ») et ce qu'elles disent pour sa situation (pas leur définition), puis la réponse nette qui en découle ou un conseil court. Pas de question.";
  }
}

/** Tutoiement seulement si la cliente tutoie (maintenant ou lors d'échanges précédents), jamais à cause du nombre de visites. */
export const usesTu = (history: Msg[], p: Profile) => clientTutoie(history) || !!p.tutoie;

/** « Re » seulement si le dernier échange date de moins de 8 h (pas simplement parce qu'il y a un historique). */
export const RE_H = 8;
/** Première salutation, comme Aura : « Re 😌 » (moins de 8 h), « Coucouuu » (habituée), « Bonjour enchantée 😌 » (nouvelle), sinon « Bonjour 😌 ». */
export function openingWord(p: Profile, date = new Date()): string {
  if (isRecent(p, RE_H)) return 'Re 😌';
  const rel = relationOf(p);
  if (rel === 'regular') return 'Coucouuu';
  return rel === 'new' ? `${salutation(date)} enchantée 😌` : `${salutation(date)} 😌`;
}
/** Accueil choisi par le code (jamais de prédiction ni de rappel de prédiction) : les ouvertures d'Aura et seulement elles. */
export function openingLines(p: Profile, date = new Date()): string[] {
  const first = openingWord(p, date);
  if (first === 'Re 😌') return [first];
  const rel = relationOf(p);
  if (rel === 'regular') return [first, 'Des nouvelles ?'];
  if (rel === 'new') return [first, p.tutoie ? "Comment je peux t'aider ?" : 'Comment puis-je vous aider ?'];
  return [first, 'Comment ça va ?'];
}
/** Accueil (aussi en secours si l'IA ne répond pas) : messages séparés par une ligne vide. */
export const fallbackGreeting = (_name: string, p: Profile) => openingLines(p).join('\n\n');

/** Échange très récent (coupure, retour rapide) : on reprend directement, sans « ravie de te retrouver ». */
export const RECENT_CONTINUE_H = 2;
export const isRecent = (p: Profile, hours: number) => p.hoursSinceLast !== null && p.hoursSinceLast < hours;

/** La personne tutoie-t-elle Aura dans cette conversation ? */
export function clientTutoie(history: Msg[]): boolean {
  // Accents retirés d'abord : en JavaScript, \b ignore les lettres accentuées (« vous êtes » contiendrait « tes »).
  // « te » et « t' » devant un verbe (« je te raconte », « je t'écris ») tutoient aussi ; « va-t-il » ne compte pas.
  return history.some((m) => m.sender === 'client' && /\b(tu|toi|ton|ta|tes|te|t'as|t'es|stp)\b|(^|[\s(])t'(?!il\b|elle\b|on\b)[a-z]/.test(flat(m.body)));
}
/** Ses emojis à elle, et un seul par réponse (4,4 % de ses messages en ont un) : 😂 😌 😘 😏 ❤️ 🫶 😭. */
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]\uFE0F?/gu;
const LAURA_EMOJIS = new Set(['😂', '😌', '😘', '😏', '❤', '🫶', '😭']);
export function lauraEmojis(parts: string[]): string[] {
  let kept = '';
  return parts.map((p) => p.replace(EMOJI_RE, (e) => {
    const base = [...e][0]!;
    // Remplacé par une espace : un emoji retiré entre deux mots (« ça pète💥Tu vas ») ne les colle pas.
    if (!LAURA_EMOJIS.has(base) || (kept && base !== kept)) return ' ';
    kept = base; return e;
  }).replace(/\s{2,}/g, ' ').trim()).filter(Boolean);
}
