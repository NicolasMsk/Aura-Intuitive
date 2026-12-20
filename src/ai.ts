/* ═══════════════════════════════════════════════════════
   IA du chat — lit les conversations actives en temps réel
   et répond dans le style d’Aura.

   AI_MODE     off (défaut)
               draft : l'IA propose des brouillons, Aura envoie
               auto  : l'IA répond jusqu'à la prise de main explicite d’Aura,
                       indépendamment de l'ouverture de sa console
   AI_PROVIDER mock (défaut, réponses de test) | openai | grok
   AI_MODEL    optionnel (défaut : gpt-6.2-sol / grok-4.5 : 5 à 6 s par réponse, contre 15 à 20 s pour grok-4.7)
   AI_REASONING optionnel (défaut : medium pour GPT-6.1+, low pour Grok)
   AI_TEMPERATURE optionnel (défaut : 1 pour Grok, plafond effectif xAI)
   OPENAI_API_KEY ou XAI_API_KEY selon le fournisseur.
   ═══════════════════════════════════════════════════════ */

import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { aiTurn, aiTurnCurrent, clearAiTyping, sendAiMessage, setAiPaused, stopAiChat, typingRooms, waitAiTurn, type AiTurn } from './ai-control';
export { typingRooms } from './ai-control';
import { mockReply, DISTRESS_RE } from './laura-persona';
import { activePersona } from './persona-store';
import { readNotes, notesContext } from './client-notes';
import { classify, situation, relationOf, fallbackGreeting, clientTutoie, nowContext, cleanStockPhrases, addressesWithVous, addressesWithTu, stripPeriods, stripLeadingGreeting, FOREIGN_RE, stripForeignWords, isRecent, RECENT_CONTINUE_H, RE_H, usesTu, softenDates, lauraEmojis, isCardDrawResult, type Profile, type GiftAnswer } from './ai-brain';
export type { Profile } from './ai-brain';

export type AiMode = 'off' | 'draft' | 'auto';
/** Marqueurs de ai_drafts.provider : la ligne reste pour que Grok ne repropose pas le même message. */
export const DRAFT_FAILED = 'failed', DRAFT_DISMISSED = 'dismissed', DRAFT_SENT = 'sent';
type Msg = { id: string; sender: 'client' | 'laura'; body: string; created_at: string; ai?: boolean };
type Room = { id: string; name: string; user_id?: string | null };

const PROVIDERS = {
  openai: { url: 'https://api.openai.com/v1/chat/completions', key: 'OPENAI_API_KEY', model: 'gpt-6.2-sol' },
  grok: { url: 'https://api.x.ai/v1/chat/completions', key: 'XAI_API_KEY', model: 'grok-4.5' },
} as const;

// « Grok », « grok  » ou "grok" (guillemets collés dans Railway) valent « grok » : sinon Aura passait en réponses de test sans rien dire.
const envWord = (v: string | undefined) => String(v ?? '').trim().replace(/^["']|["']$/g, '').trim().toLowerCase();

export function aiConfig() {
  const m = envWord(process.env.AI_MODE);
  const mode = (['off', 'draft', 'auto'].includes(m) ? m : 'off') as AiMode;
  const p = envWord(process.env.AI_PROVIDER).replace(/^xai$/, 'grok');
  const provider = (['openai', 'grok'].includes(p) ? p : 'mock') as 'mock' | 'openai' | 'grok';
  return { mode, provider };
}

/** Présence d’Aura : statut choisi (available) et console ouverte (battement de moins de 30 s). */
export async function presence(db: SupabaseClient): Promise<{ available: boolean; onConsole: boolean }> {
  const { data } = await db.from('chat_presence').select('available,heartbeat').eq('id', true).single();
  const available = !!data?.available;
  return { available, onConsole: available && Date.now() - Date.parse(data?.heartbeat ?? '') < 30000 };
}

/** Ouvrir la console ne coupe pas l'IA : seule la prise de main par conversation le fait. */
export async function aiCovering(db: SupabaseClient): Promise<boolean> {
  if (aiConfig().mode !== 'auto') return false;
  const p = await presence(db);
  return p.available;
}

/** request_id déterministe : une seule réponse IA par message client, même après redémarrage. */
export const requestIdFor = (seed: string) => {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** État de l'IA, visible dans la console (diagnostic sans exposer de clé). */
export const aiHealth = { lastError: '', lastErrorAt: '', lastOkAt: '' };

/** Appel à l'IA avec un second essai ; l'erreur est gardée pour le diagnostic. */
export async function generateSafe(history: Msg[], clientName: string, profile?: Profile, gift?: GiftAnswer): Promise<{ body: string; provider: string; distress: boolean; kind?: string }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await generateReply(history, clientName, profile, gift);
      aiHealth.lastOkAt = new Date().toISOString();
      return r;
    } catch (err: any) {
      aiHealth.lastError = String(err?.message ?? err).slice(0, 300); aiHealth.lastErrorAt = new Date().toISOString();
      console.error('IA (essai ' + (attempt + 1) + '):', aiHealth.lastError);
      if (attempt >= 1) throw err;
      await sleep(2500);
    }
  }
}

/** Message envoyé si l'IA ne répond pas : l'échange se ferme pour ne pas décompter l'attente. */
export const AI_TROUBLE_MESSAGE = "Oups, petit souci de connexion de mon côté 😌\n\nJe ferme notre échange pour que votre temps ne soit pas décompté. Ouvrez une nouvelle conversation dans quelques instants :)";

/** Message spécial « cadeau » dans la conversation (affiché comme une pastille, ignoré par l'IA). */
export const GIFT_RE = /^\[\[cadeau(?:-fin)?:(\d+)\]\]$/; // « cadeau-fin » : minutes créditées à la fin du chat
/**
 * Offre des secondes au client, une seule fois par clé (la clé unique en base empêche tout doublon).
 * Avec roomId, ajoute la pastille « Aura vous offre X minutes » dans la conversation.
 */
export async function giftSeconds(db: SupabaseClient, userId: string, seconds: number, key: string, roomId?: string): Promise<boolean> {
  const ins = await db.from('transactions').insert({ user_id: userId, kind: 'adjustment', seconds_delta: seconds, stripe_session_id: key });
  if (ins.error) return false; // déjà offert
  const { data: u } = await db.from('users').select('balance_seconds').eq('id', userId).single();
  await db.from('users').update({ balance_seconds: (u?.balance_seconds ?? 0) + seconds, updated_at: new Date().toISOString() }).eq('id', userId);
  if (roomId) await db.from('chat_messages').insert({ room_id: roomId, sender: 'laura', body: `[[cadeau:${seconds}]]`, request_id: requestIdFor(key) });
  return true;
}
/** Habitué(e) : au moins 4 échanges (consultations répondues + chats de plus d'une minute). */
export async function isRegular(db: SupabaseClient, room: Room): Promise<boolean> {
  return !!room.user_id && (await clientProfile(db, room)).visits >= 4;
}
/** Une seule clé par conversation : quel que soit le moment (milieu, demande, fin de crédit, fin), Aura n'offre des minutes qu'une fois. */
export const roomGiftKey = (roomId: string) => 'cadeau:' + roomId;
export async function roomGifted(db: SupabaseClient, roomId: string): Promise<boolean> {
  const { count } = await db.from('transactions').select('id', { count: 'exact', head: true }).eq('stripe_session_id', roomGiftKey(roomId));
  return (count ?? 0) > 0;
}
export const randomGiftSeconds = () => 60 * (1 + Math.floor(Math.random() * 2)); // 1 ou 2 minutes, jamais plus

/** Anciennes relances « vous êtes toujours là ? » (plus envoyées depuis le 12/12) : gardées pour les reconnaître dans l'historique. */
export const IDLE_VARIANTS = {
  vous: [
    "Vous êtes toujours là ? Je ne reçois plus vos messages…\n\nÉcrivez-moi pour continuer, sinon notre échange se fermera dans 30 secondes :)",
    "Coucou, vous êtes là ? Je ne reçois plus rien de votre côté 😌\n\nSi vous voulez continuer, écrivez-moi : sans réponse, la conversation se fermera dans 30 secondes",
    "Je vous attends 😌 Vous êtes encore avec moi ?\n\nSans message de votre part, l'échange se fermera dans 30 secondes",
    "Petit silence de votre côté… tout va bien ?\n\nRépondez-moi pour qu'on continue, sinon je fermerai la conversation dans 30 secondes :)",
    "Vous m'entendez toujours ? Je ne vois plus rien arriver\n\nDites-moi si on continue : sans réponse, la conversation se ferme dans 30 secondes 😌",
  ],
  tu: [
    "Tu es toujours là ? Je ne reçois plus tes messages…\n\nÉcris-moi pour continuer, sinon notre échange se fermera dans 30 secondes :)",
    "Coucou, tu es là ? Je ne reçois plus rien de ton côté 😌\n\nSi tu veux continuer, écris-moi : sans réponse, la conversation se fermera dans 30 secondes",
    "Je t'attends 😌 Tu es encore avec moi ?\n\nSans message de ta part, l'échange se fermera dans 30 secondes",
    "Petit silence de ton côté… tout va bien ?\n\nRéponds-moi pour qu'on continue, sinon je fermerai la conversation dans 30 secondes :)",
    "Tu m'entends toujours ? Je ne vois plus rien arriver\n\nDis-moi si on continue : sans réponse, la conversation se ferme dans 30 secondes 😌",
  ],
};
export const IDLE_MESSAGES = [...IDLE_VARIANTS.vous, ...IDLE_VARIANTS.tu];
export const isIdleNudge = (m: { sender: string; body: string }) => m.sender === 'laura' && IDLE_MESSAGES.includes(m.body);
/** Dernière frappe du client par conversation (signalée par le chat). */
export const clientTyping = new Map<string, number>();
/**
 * Fin du crédit en pleine conversation : on ne coupe pas net. Aura offre 1 minute (une fois par
 * conversation) pour que le client lise tranquillement le dernier message, puis elle lui dit au revoir
 * juste avant la fin. Réservé aux vraies conversations (au moins 2 minutes d'échange) pour éviter les abus.
 */
export const GRACE_SECONDS = 60, GRACE_TRIGGER_S = 20, GOODBYE_AT_S = 25, GRACE_MIN_USED_S = 120;
/** Au revoir de secours (d'habitude il est écrit selon la conversation, voir generateGoodbye). */
export const GOODBYE_MESSAGES = {
  vous: [
    "Ça va toucher à sa fin la guidance, je vous remercie pour votre confiance\n\nN'hésitez pas à me tenir au courant :)",
    "On arrive au bout de notre échange\n\nBelle soirée :* et tenez-moi au courant",
    "C'est déjà la fin de notre temps\n\nGardez bien ce que je vous ai dit, gros bisous <3",
    "Le temps est passé vite !\n\nCourage 😌 et n'hésitez pas à me tenir au courant",
  ],
  tu: [
    "Ça va toucher à sa fin la guidance, je te remercie pour ta confiance\n\nTiens-moi au courant :)",
    "On arrive au bout de notre échange\n\nBelle soirée :* et tiens-moi au jus",
    "C'est déjà la fin de ton temps\n\nGarde bien ce que je t'ai dit, gros bisous <3",
    "Le temps est passé trop vite !\n\nCourage 😌 et tiens-moi au courant",
  ],
};
const GOODBYE_RULE = "Le temps de la consultation se termine maintenant. Écris 1 ou 2 messages TRÈS courts (séparés par une ligne vide, 25 mots en tout au maximum) pour lui dire au revoir chaleureusement, en lien avec ce dont vous avez parlé (le prénom de la personne concernée s'il figure dans l'échange), sans nouvelle prédiction. Simple et sincère, comme un SMS, avec ses formules à elle : « ça va toucher à sa fin la guidance, je vous remercie pour votre confiance », « N'hésitez pas à me tenir au courant :) », « Oki tenez-moi au jus », « Belle soirée :* », « Gros bisous <3 », « Courage 😌 ». N'invente AUCUN prénom. Jamais « notre temps touche à sa fin », « prenez soin de vous », « n'hésitez pas à revenir », « je reste à votre écoute », « merci pour ce partage », « énergie », « bienveillance », ni 🙏 ou ✨. Ne pousse jamais à racheter du temps, pas de salutation d'ouverture, pas de point final.";
/** Au revoir de fin de crédit écrit selon la conversation (jamais la même phrase), avec une formule de secours variée. */
export async function generateGoodbye(history: Msg[], tutoie: boolean): Promise<string> {
  const pool = tutoie ? GOODBYE_MESSAGES.tu : GOODBYE_MESSAGES.vous;
  const fallback = pool[history.length % pool.length]!; // secours seulement (si l'IA ne répond pas), jamais tiré au hasard
  if (aiConfig().provider === 'mock') return fallback;
  try {
    const focus = history.filter((m) => !GIFT_RE.test(m.body) && !isIdleNudge(m)).slice(-8).map((m) => `${m.sender === 'client' ? 'Personne' : 'Aura'} : ${m.body}`).join('\n');
    // Prénoms présents dans l'échange : un autre prénom en majuscule serait inventé.
    const known = new Set((focus.match(/\b[A-ZÀ-Ý][a-zà-ÿ]+\b/g) ?? []).map((w) => w.toLowerCase()));
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await callModel([{ role: 'system', content: `${(await activePersona()).persona}\n\n${tutoie ? 'Tu la TUTOIES.' : 'Tu la VOUVOIES.'}\n\nFin de l'échange :\n${focus}\n\n${GOODBYE_RULE}` }], 90, 0.9);
      const text = splitParts(raw).slice(0, 2).map((x) => stripPeriods(cleanStockPhrases(stripLeadingGreeting(x), true))).filter(Boolean).join('\n\n');
      const wrong = tutoie ? addressesWithVous(text) : addressesWithTu(text);
      const flatText = text.toLowerCase().replace(/[’‘]/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '');
      // « N'hésitez pas à me tenir au courant » est d'elle ; « n'hésitez pas à revenir » ne l'est pas.
      const stock = /(touche a sa fin|prenez soin|prends soin|n'hesite[zr]? pas(?! a me tenir au courant)|energie|bienveillance|a votre ecoute|a ton ecoute|merci pour ce partage|messagerie gratuite|🙏|✨)/u.test(flatText);
      const invented = (text.match(/(?<=[a-zà-ÿ,] )[A-ZÀ-Ý][a-zà-ÿ]+\b/g) ?? []).some((w) => !known.has(w.toLowerCase()));
      if (text && text.split(/\s+/).length <= 32 && !wrong && !stock && !invented) return text;
    }
  } catch (e: any) { console.error('IA au revoir généré:', e?.message ?? e); }
  return fallback;
}
/** Plus de reprise : un échange qui s'arrête (pause, crédit épuisé, absence) est terminé. */
export async function closeStopped(db: SupabaseClient, roomId: string): Promise<boolean> {
  const { data, error } = await db.from('chat_rooms').update({ state: 'ended', ended_at: new Date().toISOString() }).eq('id', roomId).eq('state', 'paused').select('id');
  if (error) { console.error('Fin de conversation (migration 20261129b ?):', error.message); return false; }
  return !!data?.length;
}

/** Conversations où l'IA est en train d'« écrire » (affiché côté client : « Aura écrit… »). */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
/**
 * Délai naturel avant l'envoi : temps de lecture du message du client + temps de frappe de la réponse,
 * compté depuis l'arrivée du message du client (entre 3 et 30 secondes).
 */
/** « Aura écrit… » apparaît 1 à 2 s après le message de la cliente (variable mais stable pour un même message). */
export function typingDelayMs(messageId: string): number {
  let h = 0;
  for (const ch of messageId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 1000 + (h % 1001);
}
const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Rythme : lecture + réflexion + frappe, accéléré pour ne jamais laisser plus de ~20 s de silence (au-delà, la cliente décroche). */
const PACE = 0.7;
export const FIRST_DELAY_MAX_MS = 18000, PART_DELAY_MIN_MS = 3000, PART_DELAY_MAX_MS = 9000;
export const CARD_DRAW_DELAY_MIN_MS = 15000, CARD_DRAW_DELAY_MAX_MS = 19000;
export const cardDrawDelayMs = (rnd = Math.random) => CARD_DRAW_DELAY_MIN_MS + rnd() * (CARD_DRAW_DELAY_MAX_MS - CARD_DRAW_DELAY_MIN_MS);
export function replyDelayMs(clientText: string, replyText: string, rnd = Math.random): number {
  // lecture (~36 ms/caractère) + réflexion (2 à 7 s) + frappe au téléphone (~112 ms/caractère), × PACE, irrégulier (× 0,6 à 1,5), entre 3 et 18 s
  const ordinary = Math.min(FIRST_DELAY_MAX_MS, Math.max(3000, (3200 + clientText.length * 36 + 1600 + rnd() * 4800 + replyText.length * 112) * PACE * (0.6 + rnd() * 0.9)));
  // Un résultat en première bulle garde aussi 6 à 10 s de plus qu'une réponse ordinaire.
  return isCardDrawResult(replyText) ? Math.max(CARD_DRAW_DELAY_MIN_MS, ordinary + cardDrawDelayMs(rnd) - PART_DELAY_MAX_MS) : ordinary;
}
/** Accusé de réception avant la première lecture (« Super merci », « Allez je regarde ça ») : elle regarde vraiment, 20 à 45 s. */
const RECEIVED_RE = /^(super merci|allez je regarde|ok je regarde|allez c'est parti)/i;
/** Une bulle longue attend son temps de frappe (≈ 80 ms par caractère, jusqu'à 25 s) : 286 caractères en 9 s n'étaient pas crédibles (11/12). */
export const LONG_PART_DELAY_MAX_MS = 25000;
/** Pause avant chaque message suivant : frappe, un peu plus longue après « je regarde » ou pour annoncer des cartes (3 à 9 s, plus pour une bulle longue). */
export function nextPartDelayMs(previous: string, part: string, rnd = Math.random): number {
  if (RECEIVED_RE.test(previous.trim())) return 20000 + rnd() * 25000;
  let ms = (1200 + part.length * 112 + rnd() * 2000) * PACE * (0.7 + rnd() * 0.8);
  if (/je (regarde|reviens|me concentre)|je tire/i.test(previous)) ms += 3500 + rnd() * 2500; // « je me concentre un instant » : vraie pause
  if (/\b(cartes?|tirage|je tire|j'ai tir)/i.test(part)) ms += 1000 + rnd() * 1000;
  const max = Math.max(PART_DELAY_MAX_MS, Math.min(LONG_PART_DELAY_MAX_MS, part.length * 80));
  const min = Math.max(PART_DELAY_MIN_MS, Math.min(max, part.length * 55));
  return Math.min(max, Math.max(min, ms));
}

/** Le texte reste celui écrit par l'IA : rien n'est tiré au hasard (ni faute de frappe, ni mot ajouté, ni minuscule forcée).
 *  Seulement l'apostrophe droite et ses emojis à elle (règles fixes). */
export function humanize(parts: string[]): string[] {
  return lauraEmojis(parts).map((p) => p.replace(/[’‘]/g, "'"));
}

/** Au plus 3 bulles d'affilée : des rafales de 4 à 8 bulles trahissaient le bot (vraie consultation du 04/12). */
export const MAX_PARTS = 3;
/** Comme Aura en chat : plusieurs messages courts plutôt qu'un pavé (une ligne = une bulle, 3 au plus). */
// Le modèle colle parfois deux messages sans espace (« choquéeAh ouais », « janvierIl pense ») : la phrase collée repart à la ligne.
// Seulement devant un début de phrase courant, pour ne jamais couper un nom comme TikTok ou iPhone.
const GLUED_RE = /([a-zà-ÿ!?)])((?:Ah|Oh|Il|Ils|Elle|Elles|Je|J'|J’|Mais|Et|Oui|Non|Franchement|Alors|Donc|Pour|Par|Du|De|Le|La|Les|Vous|Tu|T'|T’|On|Ça|C'est|C’est|En|Après|Bref|Sinon|Par contre|Et toi|Et vous|Dis|Dites|Raconte|Ouais|Mdr|Ptdr|Pff|Aïe|Oula|Bon)(?=[\s,!?.']|’))/g;
export const unglue = (body: string) => body.replace(GLUED_RE, '$1\n$2');
export function splitParts(body: string): string[] {
  const parts = unglue(body).split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length > MAX_PARTS) { // la suite est reliée à la 3e bulle par une virgule : rien n'est perdu
    const k = MAX_PARTS - 1;
    const rest = parts.slice(k + 1).map((x) => x.charAt(0).toLowerCase() + x.slice(1).replace(/\.$/, ''));
    parts.splice(k, parts.length, [parts[k]!.replace(/\.$/, ''), ...rest].join(', '));
  }
  // Pas de pavé quand il reste de la place : une bulle trop longue est coupée en deux à une fin de phrase (sinon à une virgule).
  for (let i = 0; i < parts.length && parts.length < MAX_PARTS; i++) {
    const halves = halve(parts[i]!);
    if (halves) { parts.splice(i, 1, ...halves); i--; }
  }
  return parts.length ? parts : [body.trim()];
}
export const LONG_PART = 220;
function halve(p: string): [string, string] | null {
  if (p.length <= LONG_PART) return null;
  const cut = (re: RegExp) => {
    let best = -1;
    for (const m of p.matchAll(re)) {
      const at = m.index! + m[0].length;
      if (at >= 60 && p.length - at >= 40 && (best < 0 || Math.abs(at - p.length / 2) < Math.abs(best - p.length / 2))) best = at;
    }
    return best;
  };
  let at = cut(/[.!?…]+\s+(?=\p{Lu})/gu), comma = false;
  if (at < 0) { at = cut(/,\s+/g); comma = true; }
  if (at < 0) return null;
  const a = p.slice(0, at).trim().replace(comma ? /,$/ : /$^/, ''), b = p.slice(at).trim();
  return [a, comma ? b.charAt(0).toUpperCase() + b.slice(1) : b];
}

/** Petit message (« ? », « ok », « merci… », emoji) : pas de quoi refaire une réponse déjà prête. */
const TRIVIAL_RE = /^(\?+|!+|\.+|ok+|oki|okay|d'?accord|dacc|oui+|ouais|non|mdr+|xd|lol|ah+|oh+|hum+|merci\b.*|super|top|cool|parfait|je vois|ah bon|ah oui|vraiment\s*\?*|[^\p{L}\p{N}\s]+)\s*[!?.]*$/u;
export function isTrivial(text: string): boolean {
  const t = text.toLowerCase().replace(/[’‘]/g, "'").normalize('NFD').replace(/\p{Mn}/gu, '').replace(/\s+/g, ' ').trim();
  return t.length <= 40 && TRIVIAL_RE.test(t);
}

/** Les messages de la cliente écrits après le dernier auquel Aura a répondu passent après les bulles d'Aura :
 *  écrits pendant qu'elle envoyait sa réponse, ils sont ce à quoi elle doit répondre maintenant. */
export function unansweredLast(history: Msg[], answeredId?: string): Msg[] {
  const at = answeredId ? history.findIndex((m) => m.id === answeredId) : -1;
  if (at < 0) return history;
  const head = history.slice(0, at + 1), tail: Msg[] = [];
  for (const m of history.slice(at + 1)) (m.sender === 'client' ? tail : head).push(m);
  return [...head, ...tail];
}

/** Envoie les messages un par un, avec « Aura écrit… » et un temps de frappe proportionnel à chacun.
 *  newMessage : avant la 1re bulle, le chat est relu chaque seconde ; si la cliente a écrit quelque chose de réel,
 *  rien n'est envoyé et la réponse est refaite avec son nouveau message (« redo »). */
async function sendParts(db: SupabaseClient, turn: AiTurn, parts: string[], seed: string, firstDelayMs: number,
  newMessage?: () => Promise<boolean>): Promise<'sent' | 'redo' | 'stopped'> {
  const firstDraw = parts.findIndex(isCardDrawResult);
  try {
    for (let i = 0; i < parts.length; i++) {
      if (!await aiTurnCurrent(db, turn)) return 'stopped';
      typingRooms.add(turn.roomId);
      // Après « je regarde, je reviens », Aura prend un vrai temps de lecture avant de répondre.
      let wait = i === 0 ? firstDelayMs : nextPartDelayMs(parts[i - 1]!, parts[i]!);
      // Une seule pause de tirage, avant le premier résultat, même s'il est annoncé au milieu des bulles.
      // Le délai de première bulle est déjà calculé depuis le message client, génération comprise.
      if (i > 0 && i === firstDraw) wait = Math.max(wait, cardDrawDelayMs());
      if (i === 0 && newMessage) {
        for (;;) {
          if (await newMessage()) return 'redo';
          if (wait <= 0) break;
          const step = Math.min(1000, wait);
          if (!await waitAiTurn(turn, step)) return 'stopped';
          wait -= step;
        }
      } else if (!await waitAiTurn(turn, wait)) return 'stopped';
      if (!await sendAiMessage(db, turn, stripPeriods(parts[i]!), requestIdFor(`${seed}:${i}`))) return 'stopped';
    }
    return 'sent';
  } finally { clearAiTyping(turn); }
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + '…' : s);
const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Mémoire du client : ses consultations par e-mail (question + réponse d’Aura) et ses
 * conversations précédentes, pour rester cohérente avec ce qu’Aura lui a déjà dit.
 */
const EMPTY_PROFILE: Profile = { memory: '', visits: 0, hoursSinceLast: null, lastTopic: '' };
export async function clientProfile(db: SupabaseClient, room: Room): Promise<Profile> {
  if (!room.user_id) return EMPTY_PROFILE;
  const [memory, { data: cons }, { data: rooms }] = await Promise.all([
    clientMemory(db, room),
    db.from('consultations').select('message,answered_at,created_at').eq('user_id', room.user_id).not('response', 'is', null).order('created_at', { ascending: false }).limit(20),
    db.from('chat_rooms').select('id,used_seconds,created_at').eq('user_id', room.user_id).neq('id', room.id).order('created_at', { ascending: false }).limit(30),
  ]);
  const chats = (rooms ?? []).filter((r: any) => (r.used_seconds ?? 0) > 60);
  // Dernier contact et dernier sujet (dernier message du client dans la dernière conversation, sinon dernière question par e-mail).
  let lastAt = 0, lastTopic = '';
  if (chats[0]) {
    const { data: m } = await db.from('chat_messages').select('body,created_at').eq('room_id', chats[0].id).eq('sender', 'client').order('created_at', { ascending: false }).limit(1);
    lastAt = Date.parse(m?.[0]?.created_at ?? chats[0].created_at); lastTopic = String(m?.[0]?.body ?? '');
  }
  let tutoie = (cons ?? []).some((c: any) => clientTutoie([{ id: '', sender: 'client', body: String(c.message ?? ''), created_at: '' }]));
  const pastIds = (rooms ?? []).slice(0, 8).map((r: any) => r.id);
  if (!tutoie && pastIds.length) {
    const { data: pm } = await db.from('chat_messages').select('body').in('room_id', pastIds).eq('sender', 'client').order('created_at', { ascending: false }).limit(60);
    tutoie = clientTutoie((pm ?? []).map((m: any) => ({ id: '', sender: 'client' as const, body: String(m.body), created_at: '' })));
  }
  const c0 = cons?.[0];
  if (c0 && Date.parse(c0.answered_at || c0.created_at) > lastAt) { lastAt = Date.parse(c0.answered_at || c0.created_at); lastTopic = String(c0.message ?? ''); }
  // Ses accueils des 3 dernières conversations : ce qu'elle a écrit avant le premier message de la personne.
  const openings: string[] = [];
  const recentIds = (rooms ?? []).slice(0, 3).map((r: any) => r.id);
  const firsts = await Promise.all(recentIds.map((id) => db.from('chat_messages').select('sender,body').eq('room_id', id).order('created_at', { ascending: true }).limit(6)));
  {
    for (const { data: list = [] } of firsts) {
      const k = (list ?? []).findIndex((m: any) => m.sender === 'client');
      const greet = (list ?? []).slice(0, k < 0 ? 0 : k).filter((m: any) => m.sender === 'laura').map((m: any) => String(m.body).replace(/\s+/g, ' ').trim()).join(' / ');
      if (greet) openings.push(clip(greet, 120));
    }
  }
  return {
    openings,
    memory,
    visits: (cons?.length ?? 0) + chats.length,
    hoursSinceLast: lastAt ? (Date.now() - lastAt) / 3600000 : null,
    lastTopic: clip(lastTopic.replace(/\s+/g, ' '), 100),
    tutoie,
  };
}
export async function clientMemory(db: SupabaseClient, room: Room): Promise<string> {
  if (!room.user_id) return '';
  const parts: string[] = [];
  const known = notesContext(await readNotes(db, room.user_id));
  if (known) parts.push(known);
  const { data: cons } = await db.from('consultations').select('service,message,response,created_at,answered_at')
    .eq('user_id', room.user_id).not('response', 'is', null).order('created_at', { ascending: false }).limit(6);
  for (const c of (cons ?? []).reverse()) {
    parts.push(`[${c.service}, ${day(c.answered_at || c.created_at)}]\nQuestion : ${clip(String(c.message ?? '').replace(/\s+/g, ' '), 500)}\nRéponse d’Aura : ${clip(String(c.response).replace(/\s+/g, ' '), 900)}`);
  }
  const { data: rooms } = await db.from('chat_rooms').select('id').eq('user_id', room.user_id).neq('id', room.id).order('created_at', { ascending: false }).limit(5);
  const ids = (rooms ?? []).map((r) => r.id);
  if (ids.length) {
    const { data: msgs } = await db.from('chat_messages').select('sender,body,created_at').in('room_id', ids).order('created_at', { ascending: false }).limit(60);
    const lines = (msgs ?? []).reverse().map((m) => `${m.sender === 'client' ? 'Client' : 'Aura'} (${day(m.created_at)}) : ${clip(String(m.body).replace(/\s+/g, ' '), 300)}`);
    if (lines.length) parts.push('[Chats précédents]\n' + lines.join('\n'));
  }
  return clip(parts.join('\n\n'), 9000);
}

async function withOpenDrafts(db: SupabaseClient, history: Msg[], latestId: string): Promise<Msg[]> {
  const ids = history.filter((m) => m.sender === 'client' && m.id !== latestId).slice(-6).map((m) => m.id);
  if (!ids.length) return history;
  const { data } = await db.from('ai_drafts').select('client_message_id,body,provider').in('client_message_id', ids);
  const open = new Map(((data ?? []) as Array<{ client_message_id: string; body: string; provider: string }>)
    .filter((d) => ids.includes(d.client_message_id) && d.body && ![DRAFT_FAILED, DRAFT_DISMISSED, DRAFT_SENT].includes(d.provider)).map((d) => [d.client_message_id, d.body]));
  if (!open.size) return history;
  const out: Msg[] = [];
  for (let i = 0; i < history.length; i++) {
    const m = history[i]!; out.push(m);
    const answered = history.slice(i + 1).find((n) => !GIFT_RE.test(n.body))?.sender === 'laura';
    if (open.has(m.id) && !answered) out.push({ id: 'draft-' + m.id, sender: 'laura', body: open.get(m.id)!, created_at: m.created_at });
  }
  return out;
}

/** Fin de conversation : résumé pour les notes d'Aura (ce qui a été dit, ce qu'elle a vu, ce qui reste à suivre). */
export async function summarizeConversation(history: Array<{ sender: 'client' | 'laura'; body: string; created_at: string }>, name: string, previous: string): Promise<string> {
  if (aiConfig().provider === 'mock') return '';
  const transcript = history.map((m) => `${m.sender === 'client' ? name || 'Cliente' : 'Aura'} : ${clip(String(m.body).replace(/\s+/g, ' '), 600)}`).join('\n');
  const system = 'Tu aides Aura, voyante, à garder des notes sur ses clientes. Tu écris en français, pour Aura seulement, de façon factuelle et brève. '
    + 'Résume la conversation de chat ci-dessous en 4 à 7 puces courtes commençant par « - » : la situation et la question de la personne, les prénoms et dates de naissance donnés, '
    + 'ce qu’Aura a vu ou annoncé (avec les délais), l’état émotionnel de la personne, et ce qu’il faudra suivre la prochaine fois. '
    + 'N’invente rien. Pas de titre, pas de formule de politesse.';
  const user = (previous.trim() ? `Résumé de la conversation précédente (pour le contexte, ne pas le recopier) :\n${clip(previous, 1500)}\n\n` : '')
    + `Conversation du ${day(history[0]?.created_at ?? new Date().toISOString())} avec ${name || 'la cliente'} :\n${clip(transcript, 14000)}`;
  return callModel([{ role: 'system', content: system }, { role: 'user', content: user }], 500, 0.4);
}

async function callModel(messages: Array<{ role: string; content: string }>, maxTokens: number, temperature: number): Promise<string> {
  const { provider } = aiConfig();
  const cfg = PROVIDERS[provider as 'openai' | 'grok'];
  const apiKey = process.env[cfg.key];
  if (!apiKey) throw new Error(`${cfg.key} manquante pour AI_PROVIDER=${provider}`);
  const model = process.env.AI_MODEL || cfg.model;
  // GPT-6.1+ (Astra, Sol) : réflexion « medium » pour bien lire la conversation ; GPT-5.x / 6 : « none » ; GPT-5 / 5-mini : « minimal ».
  const effort = process.env.AI_REASONING || (provider === 'grok' ? 'low' : /^gpt-6\.\d/.test(model) ? 'medium' : /^gpt-(5\.\d|6)/.test(model) ? 'none' : 'minimal');
  const requestedTemperature = Number(process.env.AI_TEMPERATURE ?? (provider === 'grok' ? 1 : temperature));
  const samplingTemperature = Math.max(0, Math.min(provider === 'grok' ? 1 : 2, Number.isFinite(requestedTemperature) ? requestedTemperature : temperature));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const res = await fetch(cfg.url, {
      method: 'POST', signal: ctrl.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      // Modèles à réflexion (GPT-5 / GPT-6 / o*) : ni température ni max_tokens ; la réflexion compte dans max_completion_tokens.
      body: JSON.stringify(provider === 'grok'
        ? { model, messages, temperature: samplingTemperature, top_p: 0.95, max_tokens: maxTokens * 4 + 4000, reasoning_effort: effort }
        : /^(gpt-5|gpt-6|o\d)/.test(model)
        ? { model, messages, max_completion_tokens: maxTokens * 4 + 4000, reasoning_effort: effort }
        : { model, messages, temperature: samplingTemperature, max_tokens: maxTokens }),
    });
    if (!res.ok) throw new Error(`${provider} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json: any = await res.json();
    const body = String(json.choices?.[0]?.message?.content ?? '').trim().replace(/^["«»“”]+|["«»“”]+$/g, '').slice(0, 2000);
    if (!body) throw new Error(`${provider}: réponse vide`);
    return body;
  } finally { clearTimeout(timer); }
}

/** Qui est la personne : relation, tutoiement, historique. Des faits, pas de forme imposée. */
function personNote(history: Msg[], firstName: string, profile: Profile): string {
  const rel = relationOf(profile);
  const tu = usesTu(history, profile);
  const continuing = isRecent(profile, RECENT_CONTINUE_H) && !!profile.memory;
  return [
    `LA PERSONNE : prénom donné à l'inscription : ${firstName.slice(0, 40) || 'inconnu'} (ce n'est pas forcément la personne dont elle va parler).`,
    rel === 'new' ? "C'est sa première consultation avec toi : chaleureuse mais un peu plus posée, pas de surnom ni de langage familier tant qu'elle ne plaisante pas elle-même."
      : rel === 'returning' ? `Elle est déjà venue (${profile.visits} échanges) : tu la connais un peu.`
        : `C'est une habituée (${profile.visits} échanges) : vous vous connaissez bien, tu peux être complice.`,
    tu ? 'Elle te tutoie (ici ou dans vos échanges précédents) : tutoie-la.' : 'Elle te vouvoie : vouvoie-la.',
    continuing ? `SUITE DIRECTE : vous vous êtes parlé il y a ${Math.max(1, Math.round((profile.hoursSinceLast ?? 0) * 60))} minutes. C'est la suite de la même consultation : reprends là où vous en étiez, sans redemander ce qu'elle t'a déjà donné.` : '',
    rel !== 'new' && profile.memory
      ? "HISTORIQUE DE VOS ÉCHANGES PASSÉS (sers-t'en comme une voyante qui connaît sa cliente : prénoms, ce que tu avais vu, sans le contredire ; n'invente rien qui n'y figure pas). "
        + 'Chaque échange porte sa date : un délai que tu avais donné se compte à partir de cette date. '
        + "S'il est déjà passé (ex. « février » dans un échange de février dernier), ce n'est plus une prédiction à venir : ne le répète pas, "
        + `demande-lui ce qui s'est passé depuis. Ce qu'elle t'apprend aujourd'hui (il a écrit, il a dit non) passe avant tes échanges passés :\n${profile.memory}`
      : '',
  ].filter(Boolean).join('\n');
}

/** Ce qui se passe maintenant, quand le code le sait mieux que le modèle : début de consultation, minutes offertes. */
export function momentNote(history: Msg[], profile: Profile, gift: GiftAnswer): string {
  if (!history.some((m) => m.sender === 'client')) {
    const rel = relationOf(profile);
    const who = isRecent(profile, RE_H) ? `Vous vous êtes parlé il y a moins de ${RE_H} h.`
      : rel === 'regular' ? `C'est une habituée : vous vous connaissez bien, salue-la avec complicité. Votre dernier échange date de plus de ${RE_H} h : pas de « Re ».`
        : rel === 'returning' ? `Elle est déjà venue, il y a plus de ${RE_H} h : pas de « Re ».` : "C'est sa première visite.";
    // Ce qu'elle a déjà lu de toi en arrivant : tu ne le redis pas, pour que chaque accueil soit différent.
    const said = (profile.openings ?? []).filter(Boolean);
    const vary = said.length ? ` Tes accueils des dernières fois avec elle : ${said.map((o) => `« ${o} »`).join(' ; ')}. N'en reprends aucun, ni les mots ni la tournure.` : '';
    const topic = rel !== 'new' && profile.lastTopic ? ` La dernière fois, elle t'a parlé de : « ${profile.lastTopic} ». Tu peux y rebondir en lui demandant des nouvelles, sans rien prédire.` : '';
    return `MAINTENANT : la consultation commence et la personne n'a encore rien écrit. ${who}${vary}${topic} Écris seulement ta salutation d'ouverture, comme Aura (1 ou 2 messages très courts), sans voyance ni prédiction.`;
  }
  const greeted = history.some((m) => m.sender === 'laura');
  const notes = [greeted ? 'Tu as déjà salué la personne au début de la consultation : ne la salue plus, même si elle te salue à son tour. Réponds directement à ce qu\'elle dit.' : '',
    classify(history) === 'minutes' ? situation('minutes', gift) : ''].filter(Boolean);
  return notes.length ? `MAINTENANT : ${notes.join(' ')}` : '';
}

/** Génère une réponse (le plus ancien d'abord). Sans message du client : salutation d'ouverture. L'IA écrit tout elle-même. */
export async function generateReply(fullHistory: Msg[], clientName: string, profile: Profile = EMPTY_PROFILE, gift: GiftAnswer = 'no', override?: { persona: string; examples: string }): Promise<{ body: string; provider: string; distress: boolean; kind?: string }> {
  const history = fullHistory.filter((m) => !GIFT_RE.test(m.body));
  const last = history[history.length - 1];
  const greeting = !history.some((m) => m.sender === 'client');
  const firstName = clientName.split(' ')[0] ?? '';
  // Jamais de message tout fait déclenché par un mot : sujets délicats, âge, « ignore tes instructions »
  // sont traités par le modèle dans leur contexte (voir LIMITES de la persona).
  const { provider } = aiConfig();
  if (provider === 'mock') {
    if (greeting) return { body: fallbackGreeting(firstName, profile), provider: 'mock', distress: false, kind: 'greeting' };
    const turn = history.filter((m) => m.sender === 'laura').length;
    return { body: mockReply(last!.body, turn), provider: 'mock', distress: false, kind: classify(history) };
  }

  const tu = usesTu(history, profile);
  // Persona et exemples : ceux enregistrés dans l'admin (/persona), sinon la version du code ; « override » sert aux tests de /persona.
  const persona = override ?? await activePersona();
  const system = [
    persona.persona,
    persona.examples.trim() ? `CONVERSATIONS D'EXEMPLE : C'EST LA VRAIE AURA, ET C'EST TA RÉFÉRENCE PRINCIPALE POUR LA FORME (une ligne par message envoyé). Écris comme elle écrit ici : la longueur de ses messages, ses mots, sa ponctuation, ses petites fautes, sa façon de réagir et de rebondir. Si une description de style plus haut te pousse vers une autre façon d'écrire, ce sont ces conversations qui l'emportent. N'en reprends jamais les prénoms, les histoires ni les délais, ni une phrase entière.\n${persona.examples.trim()}` : '',
    // Ce qui change (heure, personne, moment) vient après la partie fixe : la partie fixe reste en cache d'une réponse à l'autre (moins cher).
    nowContext(),
    personNote(history, firstName, profile),
    momentNote(history, profile, gift),
    "La conversation réelle suit. Écris maintenant la réponse d'Aura à ce que la personne vient d'écrire : 1 à 3 messages (jamais plus de 3), "
      + "séparés par une ligne vide. Ne redis pas ce que tu as déjà écrit plus haut : réponds à ce qu'elle vient d'ajouter. Ne lui répète pas non plus ce qu'elle vient de te raconter (elle le sait déjà) : réagis-y comme la vraie Aura des conversations d'exemple, et apporte ce que toi seule peux lui dire. "
      + "Si elle raconte ce qu'elle vit, dit ce qu'elle cherche (des conseils, être rassurée) ou contredit ce que tu avais vu, "
      + 'tu peux lui poser une question courte pour mieux la comprendre.',
  ].filter(Boolean).join('\n\n');
  // Les messages qui se suivent du même côté forment un seul tour (comme ses rafales de SMS).
  const turns: Array<{ role: string; content: string }> = [];
  for (const m of history.slice(-60)) {
    const role = m.sender === 'client' ? 'user' : 'assistant';
    const prev = turns[turns.length - 1];
    if (prev && prev.role === role) prev.content += '\n\n' + m.body;
    else turns.push({ role, content: m.body });
  }
  const messages = [{ role: 'system', content: system }, ...turns];
  let raw = await callModel(messages, 400, 0.8);
  // Règles fixes seulement : une autre écriture (ex. « честно ») ou le mauvais tu / vous → réponse redemandée au modèle.
  const wrongAddress = (t: string) => (tu ? addressesWithVous(t) : addressesWithTu(t));
  for (let i = 0; i < 2 && (FOREIGN_RE.test(raw) || wrongAddress(raw)); i++) {
    messages[0]!.content += FOREIGN_RE.test(raw) ? '\n\nIMPORTANT : écris uniquement dans la langue de la personne, sans aucun mot d\'une autre langue.'
      : tu ? '\n\nIMPORTANT : tu la TUTOIES dans chaque message (tu, toi, ton, ta), jamais « vous », « votre », « vos ».'
        : '\n\nIMPORTANT : tu la VOUVOIES dans chaque message (vous, votre, vos), jamais « tu », « ton », « ta », « toi ».';
    raw = await callModel(messages, 400, 0.8);
  }
  if (FOREIGN_RE.test(raw)) raw = stripForeignWords(raw);
  let parts = splitParts(raw).map(softenDates); // jamais de jour précis (« vers le 12 » → « sur le mois »)
  // Jamais deux salutations : si Aura a déjà salué, un « Bonsoir » en tête est retiré, même si la personne vient de la saluer.
  const greetRe = /^\s*(re|bonjour|bonsoir|coucou+|hello|salut|hey)\b/i;
  if (!greeting && history.some((m) => m.sender === 'laura' && greetRe.test(m.body))) {
    const stripped = parts.map((p, i) => (i === 0 ? stripLeadingGreeting(p) : p)).filter(Boolean);
    if (stripped.length) parts = stripped;
  }
  return { body: parts.slice(0, 8).join('\n\n'), provider, distress: false, kind: greeting ? 'greeting' : classify(history) };
}

/**
 * Démarre un échange tenu par l'IA (le client a cliqué « Commencer ») puis envoie le message d'accueil.
 * Utilise la fonction SQL chat_ai_start si elle existe, sinon démarre directement la conversation.
 */
export async function aiStart(db: SupabaseClient, room: Room): Promise<void> {
  // Une seule conversation à la fois, comme une vraie voyante : si une autre est en cours, on refuse (la cliente voit « Occupée »).
  const othersActive = async () => ((await db.from('chat_rooms').select('id,settled_at').eq('state', 'active').neq('id', room.id)).data ?? []) as Array<{ id: string; settled_at: string | null }>;
  if ((await othersActive()).length) throw new Error('Aura est déjà en conversation');
  const { data: before, error: beforeError } = await db.from('chat_rooms').select('state,ai_paused,ai_generation').eq('id', room.id).single();
  if (beforeError || !before || before.ai_paused) throw new Error('Aura a pris la main sur cet échange');
  const turn = aiTurn(room.id, before.ai_generation);
  const rpc = await db.rpc('chat_ai_start', { p_room: room.id });
  if (rpc.error) {
    if (!/chat_ai_start|function|schema cache/i.test(rpc.error.message)) throw new Error(rpc.error.message);
    // Repli sans la migration 20261129 : mêmes contrôles, côté serveur.
    const { data: r } = await db.from('chat_rooms').select('state,client_seen,remaining_seconds,user_id').eq('id', room.id).single();
    if (!r) throw new Error('Conversation introuvable');
    let avail = r.remaining_seconds as number;
    if (r.user_id) { const { data: u } = await db.from('users').select('balance_seconds').eq('id', r.user_id).single(); avail = u?.balance_seconds ?? 0; }
    if (avail <= 0 || !r.client_seen || Date.now() - Date.parse(r.client_seen) > 20000) throw new Error('Client absent ou crédit insuffisant');
    if (r.state !== 'active') {
      const now = new Date().toISOString();
      const up = await db.from('chat_rooms').update({ state: 'active', settled_at: now, admin_seen: now, segment_seconds: 0 }).eq('id', room.id).neq('state', 'active');
      if (up.error) throw new Error(/chat_one_active|duplicate/i.test(up.error.message) ? 'Aura est déjà en conversation' : up.error.message);
    }
  }
  // Deux clientes ont cliqué au même moment : la première démarrée garde la place, l'autre revient à son état précédent.
  if (before?.state !== 'active') {
    const { data: mine } = await db.from('chat_rooms').select('settled_at').eq('id', room.id).single();
    const first = (await othersActive()).some((o) => (o.settled_at ?? '') < (mine?.settled_at ?? '') || ((o.settled_at ?? '') === (mine?.settled_at ?? '') && o.id < room.id));
    if (first) {
      await db.from('chat_rooms').update({ state: before?.state ?? 'waiting' }).eq('id', room.id).eq('state', 'active');
      throw new Error('Aura est déjà en conversation');
    }
  }
  // Message d'accueil en arrière-plan : le client voit l'échange démarrer sans attendre la génération.
  void (async () => {
    const { data } = await db.from('chat_messages').select('id,sender,body,created_at,ai').eq('room_id', room.id)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60);
    const history = ((data ?? []) as Msg[]).reverse();
    if (history.length) return; // reprise : pas de nouvel accueil (la personne reprend où elle en était)
    if (!await aiTurnCurrent(db, turn)) return;
    const startedAt = Date.now();
    typingRooms.add(room.id);
    try {
      let body: string;
      const profile = await clientProfile(db, room);
      try { body = (await generateSafe(history, room.name, profile)).body; }
      catch { body = fallbackGreeting(room.name.split(' ')[0] ?? '', profile); }
      const parts = humanize(splitParts(body));
      await sendParts(db, turn, parts, `ai-greet:${room.id}:${history.length}`, Math.min(11000, 2400 + parts[0]!.length * 90) - (Date.now() - startedAt));
    } finally { clearAiTyping(turn); }
  })().catch((e) => console.error('IA accueil:', e.message));
}

/**
 * Boucle temps réel : toutes les 1,5 s, repère les conversations actives dont le dernier
 * message vient du client (et date d'au moins 4 s, pour laisser finir une rafale de messages).
 * Quand l'IA tient le chat, elle signale aussi sa présence pour que le temps soit décompté normalement.
 */
export function startAiWorker(db: SupabaseClient, hooks: {
  onDistress?: (room: { id: string; name: string }, message: string) => Promise<void>;
} = {}) {
  const inFlight = new Set<string>();
  const midChecked = new Set<string>(); // conversations déjà examinées pour le cadeau du milieu
  const sending = new Set<string>(); // conversations dont la réponse en plusieurs messages est en cours d'envoi
  const graceGiven = new Set<string>(); // minute offerte en fin de crédit (déjà examinée)
  const saidGoodbye = new Set<string>();
  const busy = new Set<string>(); // une seule réponse préparée ou envoyée à la fois par conversation (sinon deux réponses qui se répètent)
  const answered = new Map<string, string>(); // dernier message de la cliente auquel une réponse a été préparée
  const redone = new Set<string>(); // la réponse précédente a déjà été refaite : la suivante part telle quelle
  let running = false;

  async function handleRoom(room: Room & { segment_seconds?: number; ai_generation: number }, mode: AiMode, remaining?: number): Promise<void> {
    const turn = aiTurn(room.id, room.ai_generation);
    const turnKey = room.id + ':' + turn.generation;
    if (!await aiTurnCurrent(db, turn)) return;
    const { data, error } = await db.from('chat_messages').select('id,sender,body,created_at,ai')
      .eq('room_id', room.id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60);
    if (error || !data?.length) return;
    const history = (data as Msg[]).reverse();
    // Une pastille « minutes offertes » n'est pas une réponse d'Aura.
    const last = [...history].reverse().find((m) => !GIFT_RE.test(m.body)) ?? history[history.length - 1]!;
    const lastClient = [...history].reverse().find((m) => m.sender === 'client');
    const mark = answered.get(turnKey);
    // Un message sans réponse, même écrit pendant les bulles d'Aura (le dernier message affiché est alors le sien).
    const pending = !!lastClient && (last.sender === 'client' || (mark !== undefined && lastClient.id !== mark));
    // Fin du crédit en pleine conversation : 1 minute offerte pour lire le dernier message, puis au revoir.
    const talking = (room.segment_seconds ?? 0) >= GRACE_MIN_USED_S && history.some((m) => m.sender === 'client')
      && history.some((m) => m.sender === 'laura' && !GIFT_RE.test(m.body) && !isIdleNudge(m));
    if (remaining !== undefined && room.user_id && talking) {
      if (remaining <= GRACE_TRIGGER_S && !graceGiven.has(room.id)) {
        graceGiven.add(room.id);
        // La clé unique empêche de l'offrir deux fois (même après un redémarrage) : false = déjà offerte.
        if (await giftSeconds(db, room.user_id, GRACE_SECONDS, roomGiftKey(room.id), room.id)) return;
      }
      if (graceGiven.has(room.id) && remaining <= GOODBYE_AT_S) {
        // Aura conclut elle-même uniquement après une prise de main explicite.
        if (mode === 'auto' && !saidGoodbye.has(turnKey) && !sending.has(turnKey) && !typingRooms.has(room.id)) {
          saidGoodbye.add(turnKey);
          const body = await generateGoodbye(history, clientTutoie(history));
          await sendAiMessage(db, turn, body, requestIdFor('ai-bye:' + turnKey));
        }
        if (saidGoodbye.has(turnKey)) return; // plus de nouvelle réponse : la conversation se termine
      }
    }
    // Client silencieux : Aura attend, sans relance ni fermeture automatique (demande du 12/12).
    if (!pending || !lastClient) return;
    const replyKey = lastClient.id + ':' + turn.generation;
    if (inFlight.has(replyKey) || sending.has(turnKey) || busy.has(turnKey)) return;
    // Message tout juste reçu : « Aura écrit… » s'affiche 1 à 2 s après l'envoi (le temps de lire), pas dès « Entrée » ;
    // la réponse part une fois la rafale terminée.
    const age = Date.now() - Date.parse(lastClient.created_at);
    // Mode proposition : Grok commence tout de suite (une nouvelle proposition suit si elle écrit encore).
    if (mode === 'auto' && age < 4000) {
      if (mode === 'auto') {
        const wait = typingDelayMs(lastClient.id) - age;
        if (wait <= 0) typingRooms.add(room.id);
        else if (!typingTimers.has(lastClient.id)) typingTimers.set(lastClient.id, setTimeout(() => { typingTimers.delete(lastClient.id); typingRooms.add(room.id); }, wait));
      }
      return;
    }

    if (mode === 'draft') {
      const { data: existing } = await db.from('ai_drafts').select('client_message_id').eq('client_message_id', lastClient.id).maybeSingle();
      if (existing) return;
    }

    inFlight.add(replyKey);
    busy.add(turnKey);
    answered.set(turnKey, lastClient.id);
    let forAi = unansweredLast(history, mark);
    // Mode proposition : les propositions déjà faites aux messages précédents comptent comme répondues,
    // pour que la nouvelle réponde au nouveau message au lieu de reformuler la précédente.
    if (mode === 'draft') forAi = await withOpenDrafts(db, forAi, lastClient.id);
    // Elle a écrit quelque chose de réel depuis (pas « ok », « merci », « ? ») : la réponse prête est refaite avec, une fois par tour.
    const seen = new Set(history.map((m) => m.id));
    const newMessage = async (): Promise<boolean> => {
      const { data: latest } = await db.from('chat_messages').select('id,sender,body,created_at')
        .eq('room_id', room.id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(10);
      return ((latest ?? []) as Msg[]).some((m) => m.sender === 'client' && !seen.has(m.id) && !isTrivial(m.body));
    };
    try {
      if (mode === 'auto') typingRooms.add(room.id);
      // Demande de minutes (IA seule) : Aura en offre une fois par conversation, après au moins 2 minutes d'échange.
      let gift: GiftAnswer = 'no';
      if (mode === 'auto' && room.user_id && classify(forAi) === 'minutes') {
        if (await roomGifted(db, room.id)) gift = 'already';
        else if ((room.segment_seconds ?? 0) >= GRACE_MIN_USED_S) {
          const s = randomGiftSeconds();
          gift = await giftSeconds(db, room.user_id, s, roomGiftKey(room.id), room.id) ? s : 'already';
        }
      }
      const reply = await generateSafe(forAi, room.name, await clientProfile(db, room), gift);
      if (!await aiTurnCurrent(db, turn)) return;
      if (mode === 'draft') {
        await db.from('ai_drafts').upsert({ client_message_id: lastClient.id, room_id: room.id, body: reply.body, provider: reply.provider }, { onConflict: 'client_message_id', ignoreDuplicates: true });
      } else {
        const parts = humanize(splitParts(reply.body));
        const firstDelay = replyDelayMs(lastClient.body, parts[0]!) - (Date.now() - Date.parse(lastClient.created_at));
        const canRedo = !redone.delete(turnKey);
        sending.add(turnKey);
        let result: 'sent' | 'redo' | 'stopped';
        try { result = await sendParts(db, turn, parts, 'ai-reply:' + replyKey, firstDelay, canRedo ? newMessage : undefined); } finally { sending.delete(turnKey); }
        if (result === 'redo') {
          // Rien n'est parti : la réponse est refaite au prochain passage, avec tous ses messages depuis la dernière réponse.
          redone.add(turnKey);
          if (mark === undefined) answered.delete(turnKey); else answered.set(turnKey, mark);
        }
      }
      // Mot inquiétant : Aura est seulement prévenue par e-mail (la cliente ne voit rien, l'IA continue de la rassurer).
      if (DISTRESS_RE.test(lastClient.body)) await hooks.onDistress?.(room, lastClient.body).catch((e) => console.error('Alerte détresse:', e.message));
    } catch (err: any) {
      if (!await aiTurnCurrent(db, turn)) return; // Une erreur d'une ancienne réponse ne ferme pas le chat d’Aura.
      console.error('IA:', err.message);
      // Proposition impossible : Aura le voit tout de suite et peut relancer Grok.
      if (mode === 'draft') await db.from('ai_drafts').upsert({ client_message_id: lastClient.id, room_id: room.id, body: '', provider: DRAFT_FAILED }, { onConflict: 'client_message_id', ignoreDuplicates: true });
      // L'IA ne répond pas : on prévient le client et on met l'échange en pause (aucune attente facturée).
      if (mode === 'auto') {
        if (!await sendAiMessage(db, turn, AI_TROUBLE_MESSAGE, requestIdFor('ai-trouble:' + replyKey))) return;
        await stopAiChat(db, turn);
      }
    } finally {
      busy.delete(turnKey);
      clearAiTyping(turn);
      // On garde la trace quelques secondes pour éviter un double traitement pendant l'écriture.
      // En proposition, la ligne ai_drafts suffit : « Autre proposition » doit pouvoir relancer tout de suite.
      if (mode === 'draft') inFlight.delete(replyKey); else setTimeout(() => inFlight.delete(replyKey), 90000);
    }
  }

  async function tick(): Promise<void> {
    const { mode } = aiConfig();
    if (mode === 'off' || running) return;
    running = true;
    try {
      const p = await presence(db);
      if (!p.available) return;
      const { data } = await db.from('chat_rooms').select('id,name,user_id,segment_seconds,ai_generation').eq('state', 'active').eq('ai_paused', false);
      const rooms = (data ?? []) as Array<Room & { segment_seconds?: number; ai_generation: number }>;
      for (const room of rooms) {
        if (!room.user_id || midChecked.has(room.id) || (room.segment_seconds ?? 0) < 300) continue;
        midChecked.add(room.id);
        if (Math.random() < 0.5) continue; // habitué(e) : cadeau au milieu une fois sur deux, sinon à la fin
        void (async () => { if (await isRegular(db, room)) await giftSeconds(db, room.user_id!, randomGiftSeconds(), roomGiftKey(room.id), room.id); })().catch((e) => console.error('Cadeau:', e.message));
      }
      const closed = new Set<string>();
      if (mode === 'auto') {
        // Présence « côté Aura » tenue par l'IA : sans elle, l'échange s'arrêterait au bout de 30 s.
        for (const room of rooms) {
          const { data: r } = await db.rpc('chat_action', { p_room: room.id, p_actor: 'laura', p_action: 'heartbeat', p_body: null, p_request: null });
          if ((r as any)?.state === 'paused' && await closeStopped(db, room.id)) closed.add(room.id);
        }
      }
      // Crédit restant de chaque client (déjà décompté par le battement ci-dessus ou par le chat ouvert).
      const balances = new Map<string, number>();
      const uids = [...new Set(rooms.map((r) => r.user_id).filter((u): u is string => !!u))];
      if (uids.length) { const { data: us } = await db.from('users').select('id,balance_seconds').in('id', uids); for (const u of us ?? []) balances.set(u.id, u.balance_seconds); }
      for (const room of rooms) if (!closed.has(room.id)) void handleRoom(room, mode, room.user_id ? balances.get(room.user_id) : undefined).catch(err => console.error('IA conversation:', err.message));
    } catch (err: any) {
      console.error('IA boucle:', err.message);
    } finally {
      running = false;
    }
  }

  // Les propositions doivent arriver sans attendre : la boucle passe plus souvent en mode proposition.
  const interval = setInterval(() => { void tick(); }, aiConfig().mode === 'draft' ? 600 : 1500);
  interval.unref();
  const { mode, provider } = aiConfig();
  console.log(`🤖  IA du chat : mode=${mode}, fournisseur=${provider}`);
  return { tick };
}
