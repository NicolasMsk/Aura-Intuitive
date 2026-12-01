/* ═══════════════════════════════════════════════════════
   IA du chat — lit les conversations actives en temps réel
   et répond dans le style d’Aura.

   AI_MODE     off (défaut)
               draft : l'IA propose des brouillons, Aura envoie
               auto  : l'IA répond jusqu'à la prise de main explicite d’Aura,
                       indépendamment de l'ouverture de sa console
   AI_PROVIDER mock (défaut, réponses de test) | openai | grok
   AI_MODEL    optionnel (défaut : gpt-6-luna / grok-3-mini)
   OPENAI_API_KEY ou XAI_API_KEY selon le fournisseur.
   ═══════════════════════════════════════════════════════ */

import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { aiTurn, aiTurnCurrent, clearAiTyping, sendAiMessage, setAiPaused, stopAiChat, typingRooms, waitAiTurn, type AiTurn } from './ai-control';
export { typingRooms } from './ai-control';
import { LAURA_SYSTEM_PROMPT, LAURA_FEW_SHOTS, mockReply, DISTRESS_RE, DISTRESS_REPLY, MINOR_REPLY } from './laura-persona';
import { classify, situation, relationRules, relationOf, RULES, LIMITS, greetingPrompt, fallbackGreeting, clientTutoie, nowContext, tarotMove, tarotInstruction, tarotPhraseRule, cleanStockPhrases, stripLol, hasHedges, isMinor, addressesWithVous, addressesWithTu, chunkLong, drawCards, stripPeriods, isSensitive, energyUsed, stripLeadingGreeting, recentOpeners, empathyRecently, lauraPhrasesInstruction, receivedLine, hasContext, namesACard as namesCard, FOREIGN_RE, stripForeignWords, mergeQuotes, endsWithQuestion, endingInstruction, isRecent, resumeGreeting, reGreeting, RECENT_RESUME_H, RECENT_CONTINUE_H, STYLES, CARD_APPROACHES, conversationStyle, pickApproach, approachInstruction, astroInstruction, namesACard, previousClaims, replyProblems, dropRepeats, splitSemicolons, type Style, type Profile, type GiftAnswer } from './ai-brain';
export type { Profile } from './ai-brain';

export type AiMode = 'off' | 'draft' | 'auto';
type Msg = { id: string; sender: 'client' | 'laura'; body: string; created_at: string; ai?: boolean };
type Room = { id: string; name: string; user_id?: string | null };

const PROVIDERS = {
  openai: { url: 'https://api.openai.com/v1/chat/completions', key: 'OPENAI_API_KEY', model: 'gpt-6-luna' },
  grok: { url: 'https://api.x.ai/v1/chat/completions', key: 'XAI_API_KEY', model: 'grok-3-mini' },
} as const;

export function aiConfig() {
  const mode = (['off', 'draft', 'auto'].includes(process.env.AI_MODE ?? '') ? process.env.AI_MODE : 'off') as AiMode;
  const provider = (['openai', 'grok'].includes(process.env.AI_PROVIDER ?? '') ? process.env.AI_PROVIDER : 'mock') as 'mock' | 'openai' | 'grok';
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
const requestIdFor = (seed: string) => {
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
export const AI_TROUBLE_MESSAGE = "Oups, petit souci de connexion de mon côté 🙏\n\nJe ferme notre échange pour que votre temps ne soit pas décompté. Ouvrez une nouvelle conversation dans quelques instants ❤️";

/** Message spécial « cadeau » dans la conversation (affiché comme une pastille, ignoré par l'IA). */
export const GIFT_RE = /^\[\[cadeau:(\d+)\]\]$/;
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
export const randomGiftSeconds = () => 60 * (1 + Math.floor(Math.random() * 4)); // 1 à 4 minutes

/**
 * Client silencieux : après IDLE_NUDGE_MS sans message, Aura demande s'il est toujours là ;
 * sans réponse IDLE_CLOSE_MS plus tard, la conversation se ferme (pas de reprise possible).
 */
export const IDLE_NUDGE_MS = Number(process.env.AI_IDLE_NUDGE_MS) || 60 * 1000;
export const IDLE_CLOSE_MS = Number(process.env.AI_IDLE_CLOSE_MS) || 30 * 1000;
/** Relances variées (tu / vous) : la liste sert aussi à reconnaître une relance déjà envoyée. */
export const IDLE_VARIANTS = {
  vous: [
    "Vous êtes toujours là ? 🙏 Je ne reçois plus vos messages…\n\nÉcrivez-moi pour continuer, sinon notre échange se fermera dans 30 secondes ❤️",
    "Coucou, vous êtes là ? Je ne reçois plus rien de votre côté 🙏\n\nSi vous voulez continuer, écrivez-moi : sans réponse, la conversation se fermera dans 30 secondes ✨",
    "Je vous attends 😊 Vous êtes encore avec moi ?\n\nSans message de votre part, l'échange se fermera dans 30 secondes",
    "Petit silence de votre côté… tout va bien ? 🙏\n\nRépondez-moi pour qu'on continue, sinon je fermerai la conversation dans 30 secondes",
    "Vous m'entendez toujours ? 😊 Je ne vois plus rien arriver\n\nDites-moi si on continue : sans réponse, la conversation se ferme dans 30 secondes ❤️",
  ],
  tu: [
    "Tu es toujours là ? 🙏 Je ne reçois plus tes messages…\n\nÉcris-moi pour continuer, sinon notre échange se fermera dans 30 secondes ❤️",
    "Coucou, tu es là ? Je ne reçois plus rien de ton côté 🙏\n\nSi tu veux continuer, écris-moi : sans réponse, la conversation se fermera dans 30 secondes ✨",
    "Je t'attends 😊 Tu es encore avec moi ?\n\nSans message de ta part, l'échange se fermera dans 30 secondes",
    "Petit silence de ton côté… tout va bien ? 🙏\n\nRéponds-moi pour qu'on continue, sinon je fermerai la conversation dans 30 secondes",
    "Tu m'entends toujours ? 😊 Je ne vois plus rien arriver\n\nDis-moi si on continue : sans réponse, la conversation se ferme dans 30 secondes ❤️",
  ],
};
export const IDLE_MESSAGES = [...IDLE_VARIANTS.vous, ...IDLE_VARIANTS.tu];
export const isIdleNudge = (m: { sender: string; body: string }) => m.sender === 'laura' && IDLE_MESSAGES.includes(m.body);
/** Dernière frappe du client par conversation (signalée par le chat) : il écrit, il est donc présent. */
export const clientTyping = new Map<string, number>();
const lastActivity = (roomId: string, lastMessageAt: string) => Math.max(Date.parse(lastMessageAt), clientTyping.get(roomId) ?? 0);
/** Secondes restantes avant la fermeture automatique, ou null si Aura n'a pas encore relancé le client. */
export function idleSecondsLeft(roomId: string, last: { sender: string; body: string; created_at: string } | undefined): number | null {
  if (!last || !isIdleNudge(last) || Date.now() - (clientTyping.get(roomId) ?? 0) < 8000) return null;
  return Math.max(0, Math.ceil((IDLE_CLOSE_MS - (Date.now() - lastActivity(roomId, last.created_at))) / 1000));
}
/**
 * Fin du crédit en pleine conversation : on ne coupe pas net. Aura offre 1 minute (une fois par
 * conversation) pour que le client lise tranquillement le dernier message, puis elle lui dit au revoir
 * juste avant la fin. Réservé aux vraies conversations (au moins 2 minutes d'échange) pour éviter les abus.
 */
export const GRACE_SECONDS = 60, GRACE_TRIGGER_S = 20, GOODBYE_AT_S = 25, GRACE_MIN_USED_S = 120;
/** Au revoir de secours (d'habitude il est écrit selon la conversation, voir generateGoodbye). */
export const GOODBYE_MESSAGES = {
  vous: [
    "Notre temps touche à sa fin 🙏\n\nMerci pour cette belle conversation, je vous souhaite le meilleur. À très vite si vous voulez qu'on en reparle ❤️",
    "On arrive au bout de notre échange 🙏\n\nJe vous souhaite le meilleur, et je serai là si vous voulez qu'on en reparle ✨",
    "C'est déjà la fin de notre temps ensemble\n\nPrenez bien ce que je vous ai dit, je pense fort à vous ❤️",
    "Le temps est passé vite ! 🙏\n\nJe vous laisse avec tout ça, et je serai ravie de vous retrouver ✨",
  ],
  tu: [
    "Notre temps touche à sa fin 🙏\n\nMerci pour cet échange, je t'embrasse fort. À très vite si tu veux qu'on en reparle ❤️",
    "On arrive au bout de notre échange 🙏\n\nJe te souhaite le meilleur, je suis là si tu veux qu'on en reparle ✨",
    "C'est déjà la fin de ton temps ❤️\n\nGarde bien ce que je t'ai dit, je pense fort à toi",
    "Le temps est passé trop vite ! 🙏\n\nJe t'embrasse, et j'ai hâte d'avoir de tes nouvelles ✨",
  ],
};
const GOODBYE_RULE = "Le temps de la consultation se termine maintenant. Écris 1 ou 2 messages TRÈS courts (séparés par une ligne vide, 25 mots en tout au maximum) pour lui dire au revoir chaleureusement, en lien avec ce dont vous avez parlé (ce que tu as vu, le prénom de la personne concernée s'il figure dans l'échange), sans nouvelle prédiction. Simple et sincère, comme un SMS. N'invente AUCUN prénom. Pas de formule toute faite : jamais « notre temps touche à sa fin », « prenez soin de vous », « n'hésitez pas », « je reste à votre écoute », « merci pour ce partage », « énergie », « bienveillance ». Ne pousse jamais à racheter du temps, pas de salutation d'ouverture, pas de point final.";
/** Au revoir de fin de crédit écrit selon la conversation (jamais la même phrase), avec une formule de secours variée. */
export async function generateGoodbye(history: Msg[], tutoie: boolean): Promise<string> {
  const pool = tutoie ? GOODBYE_MESSAGES.tu : GOODBYE_MESSAGES.vous;
  const fallback = pool[Math.floor(Math.random() * pool.length)]!;
  if (aiConfig().provider === 'mock') return fallback;
  try {
    const focus = history.filter((m) => !GIFT_RE.test(m.body) && !isIdleNudge(m)).slice(-8).map((m) => `${m.sender === 'client' ? 'Personne' : 'Aura'} : ${m.body}`).join('\n');
    // Prénoms présents dans l'échange : un autre prénom en majuscule serait inventé.
    const known = new Set((focus.match(/\b[A-ZÀ-Ý][a-zà-ÿ]+\b/g) ?? []).map((w) => w.toLowerCase()));
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await callModel([{ role: 'system', content: `${LAURA_SYSTEM_PROMPT}\n\n${tutoie ? 'Tu la TUTOIES.' : 'Tu la VOUVOIES.'}\n\nFin de l'échange :\n${focus}\n\n${GOODBYE_RULE}` }], 90, 0.9);
      const text = splitParts(raw).slice(0, 2).map((x) => stripPeriods(cleanStockPhrases(stripLeadingGreeting(x)))).filter(Boolean).join('\n\n');
      const wrong = tutoie ? addressesWithVous(text) : addressesWithTu(text);
      const flatText = text.toLowerCase().replace(/[’‘]/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '');
      const stock = /(touche a sa fin|prenez soin|prends soin|n'hesite|energie|bienveillance|a votre ecoute|a ton ecoute|merci pour ce partage)/.test(flatText);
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
export function replyDelayMs(clientText: string, replyText: string, rnd = Math.random): number {
  // lecture (~36 ms/caractère) + réflexion (2 à 7 s) + frappe au téléphone (~112 ms/caractère), × PACE, entre 5 et 18 s
  return Math.min(FIRST_DELAY_MAX_MS, Math.max(5000, (3200 + clientText.length * 36 + 1600 + rnd() * 4800 + replyText.length * 112) * PACE));
}
/** Pause avant chaque message suivant : frappe, un peu plus longue après « je regarde » ou pour annoncer des cartes (3 à 9 s). */
export function nextPartDelayMs(previous: string, part: string, rnd = Math.random): number {
  let ms = (1200 + part.length * 112 + rnd() * 2000) * PACE;
  if (/je (regarde|reviens|me concentre)|je tire/i.test(previous)) ms += 3500 + rnd() * 2500; // « je me concentre un instant » : vraie pause
  if (/\b(cartes?|tirage|je tire|j'ai tir)/i.test(part)) ms += 1000 + rnd() * 1000;
  return Math.min(PART_DELAY_MAX_MS, Math.max(PART_DELAY_MIN_MS, ms));
}

/** Petites fautes de frappe de temps en temps (lettres voisines, inversion, lettre oubliée), parfois corrigées ensuite. */
const NEAR: Record<string, string> = { a: 'zq', z: 'ae', e: 'zr', r: 'et', t: 'ry', y: 'tu', u: 'yi', i: 'uo', o: 'ip', p: 'ol', q: 'as', s: 'qd', d: 'sf', f: 'dg', g: 'fh', h: 'gj', j: 'hk', k: 'jl', l: 'km', m: 'l', w: 'x', x: 'wc', c: 'xv', v: 'cb', b: 'vn', n: 'bm' };
export function humanize(parts: string[], rnd = Math.random): string[] {
  const out: string[] = [];
  let typos = 0;
  for (const p of parts) {
    const words = p.split(' ');
    const candidates = words.map((w, i) => (/^[a-zàâäéèêëîïôöùûüç]{5,}$/.test(w) ? i : -1)).filter((i) => i >= 0);
    if (typos < 1 && candidates.length && rnd() < 0.07) {
      const i = candidates[Math.floor(rnd() * candidates.length)]!;
      const w = words[i]!; const pos = 1 + Math.floor(rnd() * (w.length - 2)); const kind = rnd();
      let typo = w;
      if (kind < 0.4) typo = w.slice(0, pos) + w[pos + 1] + w[pos] + w.slice(pos + 2);
      else if (kind < 0.75 && NEAR[w[pos]!]) { const n = NEAR[w[pos]!]!; typo = w.slice(0, pos) + n[Math.floor(rnd() * n.length)] + w.slice(pos + 1); }
      else typo = w.slice(0, pos) + w.slice(pos + 1);
      if (typo !== w) {
        words[i] = typo; out.push(words.join(' ')); typos++;
        if (rnd() < 0.75) out.push('*' + w); // comme Laura : la faute est presque toujours corrigée au message suivant
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

/** Comme Aura en chat : plusieurs messages courts plutôt qu'un pavé (séparés par une ligne vide, 5 au plus). */
export function splitParts(body: string): string[] {
  const parts = body.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  // Pas de fusion des bulles en trop (elle collait des phrases coupées) : la limite par situation est appliquée ensuite.
  return parts.length ? parts.slice(0, 8) : [body.trim()];
}

/** Envoie les messages un par un, avec « Aura écrit… » et un temps de frappe proportionnel à chacun. */
async function sendParts(db: SupabaseClient, turn: AiTurn, parts: string[], seed: string, firstDelayMs: number): Promise<void> {
  try {
    for (let i = 0; i < parts.length; i++) {
      if (!await aiTurnCurrent(db, turn)) return;
      typingRooms.add(turn.roomId);
      // Après « je regarde, je reviens », Aura prend un vrai temps de lecture avant de répondre.
      if (!await waitAiTurn(turn, i === 0 ? firstDelayMs : nextPartDelayMs(parts[i - 1]!, parts[i]!))) return;
      if (!await sendAiMessage(db, turn, stripPeriods(parts[i]!), requestIdFor(`${seed}:${i}`))) return;
    }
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
  return {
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

/** Références de ton (conversations réécrites) : données comme exemples fictifs, jamais comme historique. */
const TONE_REFERENCES = LAURA_FEW_SHOTS.reduce((acc: string[], m, i, all) => {
  if (m.role === 'user' && all[i + 1]?.role === 'assistant') acc.push(`Personne : « ${m.content} »\nLaura : ${all[i + 1]!.content.split(/\n\s*\n/).map((p) => '« ' + p + ' »').join(' puis ')}`);
  return acc;
}, []).join('\n\n');

async function callModel(messages: Array<{ role: string; content: string }>, maxTokens: number, temperature: number): Promise<string> {
  const { provider } = aiConfig();
  const cfg = PROVIDERS[provider as 'openai' | 'grok'];
  const apiKey = process.env[cfg.key];
  if (!apiKey) throw new Error(`${cfg.key} manquante pour AI_PROVIDER=${provider}`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(cfg.url, {
      method: 'POST', signal: ctrl.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      // Modèles GPT-5 / GPT-6 : ni température ni max_tokens ; « none » (réponse immédiate) pour 5.1+ et 6, « minimal » pour GPT-5 / 5-mini.
      body: JSON.stringify(/^(gpt-5|gpt-6|o\d)/.test(process.env.AI_MODEL || cfg.model)
        ? { model: process.env.AI_MODEL || cfg.model, messages, max_completion_tokens: maxTokens * 4 + 600, reasoning_effort: /^gpt-(5\.\d|6)/.test(process.env.AI_MODEL || cfg.model) ? 'none' : 'minimal' }
        : { model: process.env.AI_MODEL || cfg.model, messages, temperature, max_tokens: maxTokens }),
    });
    if (!res.ok) throw new Error(`${provider} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json: any = await res.json();
    const body = String(json.choices?.[0]?.message?.content ?? '').trim().replace(/^["«»“”]+|["«»“”]+$/g, '').slice(0, 2000);
    if (!body) throw new Error(`${provider}: réponse vide`);
    return body;
  } finally { clearTimeout(timer); }
}

/** Génère une réponse (le plus ancien d'abord). Sans message du client en dernier : message d'accueil. */
export async function generateReply(fullHistory: Msg[], clientName: string, profile: Profile = EMPTY_PROFILE, gift: GiftAnswer = 'no'): Promise<{ body: string; provider: string; distress: boolean; kind?: string }> {
  const history = fullHistory.filter((m) => !GIFT_RE.test(m.body));
  const last = history[history.length - 1];
  const greeting = !last || last.sender !== 'client';
  const firstName = clientName.split(' ')[0] ?? '';
  const recentClientText = history.filter((m) => m.sender === 'client').slice(-3).map((m) => m.body).join(' ');
  if (!greeting && DISTRESS_RE.test(recentClientText)) return { body: DISTRESS_REPLY, provider: 'safety', distress: true };
  // Personne mineure : le service est réservé aux majeurs, pas de consultation.
  if (!greeting && isMinor(history)) return { body: MINOR_REPLY, provider: 'safety', distress: false, kind: 'minor' };

  const { provider } = aiConfig();
  if (provider === 'mock') {
    if (greeting) return { body: fallbackGreeting(firstName, profile), provider: 'mock', distress: false, kind: 'greeting' };
    const turn = history.filter((m) => m.sender === 'laura').length;
    return { body: mockReply(last!.body, turn), provider: 'mock', distress: false, kind: classify(history) };
  }

  // Accueil : consigne isolée, sans exemples ni historique, pour qu'aucun sujet ne puisse être inventé.
  if (greeting) {
    // Coupure ou retour dans la demi-heure : on reprend directement (phrase choisie par le code, pas de « ravie de te retrouver »).
    if (isRecent(profile, RECENT_RESUME_H)) return { body: resumeGreeting(profile), provider: 'resume', distress: false, kind: 'greeting' };
    // Moins de 48 h : « Re » + une question qui change, sans « ravie de te retrouver » (contradictoire avec « Re »).
    if (isRecent(profile, 48)) return { body: reGreeting(firstName, profile), provider: 'resume', distress: false, kind: 'greeting' };
    const body = await callModel([{ role: 'system', content: greetingPrompt(firstName, profile) }], 100, 0.9);
    const parts = splitParts(body).slice(0, 3);
    // Une seule salutation : si le modèle propose deux variantes d'accueil, on garde la première.
    const kept = parts.filter((x, i) => i === 0 || !/^\s*(bonjour|bonsoir|coucou+|hello|salut|re)\b/i.test(x));
    return { body: kept.join('\n\n'), provider, distress: false, kind: 'greeting' };
  }

  // Échange très récent (moins de 2 h) : c'est la suite de la même consultation, on ne redemande ni prénom ni date.
  const continuing = isRecent(profile, RECENT_CONTINUE_H) && !!profile.memory;
  const classified = classify(history);
  const kind = continuing && (classified === 'ask_context' || classified === 'greeting') && history.some((m) => m.sender === 'client' && m.body.trim().length > 12) ? 'followup' : classified;
  const rel = relationOf(profile);
  // Style tiré une fois par conversation (graine : premier message du client), approche tirée à chaque réponse.
  const firstClient = history.find((m) => m.sender === 'client');
  const style = (profile.style as Style) || conversationStyle(`${firstClient?.id ?? ''}|${firstClient?.body ?? ''}`);
  const sensitive = isSensitive(history);
  const approach = kind === 'reading' || kind === 'followup' ? (sensitive ? null : pickApproach(history, style)) : null;
  // Fluidité : environ une réponse sur trois finit par une question (comme la vraie Aura), pas un ping-pong question / réponse.
  const askBack = kind === 'reading' || kind === 'followup' || kind === 'tarot_draw' ? endsWithQuestion(history) : true;
  const system = [
    LAURA_SYSTEM_PROMPT,
    RULES,
    STYLES[style],
    relationRules(profile, clientTutoie(history)),
    nowContext(),
    `Prénom indiqué par la personne : ${firstName.slice(0, 40)}.`,
    rel !== 'new' && profile.memory
      ? `HISTORIQUE (vos échanges PASSÉS). Sers-t'en naturellement, comme une voyante qui connaît sa cliente : rappelle ce que tu avais vu (« je reste sur ce que je vous avais dit »), reprends les prénoms, réagis aux nouvelles, sans contredire ce qui a été dit. N'invente rien qui n'y figure pas, ne mélange jamais les personnes ni les dates.\n${profile.memory}`
      : '',
    continuing ? `SUITE DIRECTE : vous vous êtes parlé il y a ${Math.max(1, Math.round((profile.hoursSinceLast ?? 0) * 60))} minutes. C'est la suite de la même consultation : reprends directement là où vous en étiez, sans salutation ni présentation, et ne redemande ni prénom ni date de naissance déjà donnés dans l'historique.` : '',
    `SITUATION (ce que tu dois faire maintenant) : ${situation(kind, gift)}`,
    kind === 'tarot_draw' ? `Cartes sorties (tirées au hasard) : ${drawCards(3, Math.random, history).join(', ')}.${tarotPhraseRule(history)}` : '',
    kind === 'reading' || kind === 'followup'
      ? (approach ? approachInstruction(approach, drawCards(3, Math.random, history), history) : tarotInstruction('drawn', drawCards(1, Math.random, history), true, false, history))
      : '',
    kind === 'reading' || kind === 'followup' || kind === 'tarot_draw' ? astroInstruction(history, rel !== 'new' ? profile.memory : '', style) : '',
    kind === 'reading' || kind === 'followup' || kind === 'tarot_draw' ? previousClaims(history) : '',
    kind === 'reading' || kind === 'followup' || kind === 'tarot_draw' ? endingInstruction(askBack) : '',
    lauraPhrasesInstruction(kind),
    energyUsed(history) ? "Tu as déjà employé le mot « énergie » : ne l'emploie plus dans cette conversation." : '',
    empathyRecently(history) ? "Tu as déjà fait une formule d'empathie récemment : cette fois, n'en fais pas, entre directement dans la réponse." : '',
    recentOpeners(history).length ? `Débuts de tes derniers messages (ne les réutilise pas) : ${recentOpeners(history).map((o) => '« ' + o + ' »').join(', ')}.` : '',
    `RÉFÉRENCES DE TON ET DE LONGUEUR (situations fictives, à ne jamais citer ni réutiliser)\n${TONE_REFERENCES}`,
  ].filter(Boolean).join('\n\n');
  const messages = [
    { role: 'system', content: system },
    ...history.slice(-40).map((m) => ({ role: m.sender === 'client' ? 'user' : 'assistant', content: m.body })),
  ];
  let raw = await callModel(messages, LIMITS[kind].tokens, 0.75);
  // Un mot d'une autre langue s'est glissé (ex. « честно ») : réponse redemandée, puis retiré en dernier recours.
  if (FOREIGN_RE.test(raw)) raw = await callModel(messages, LIMITS[kind].tokens, 0.75);
  if (FOREIGN_RE.test(raw)) raw = stripForeignWords(raw);
  if (((approach && CARD_APPROACHES.has(approach)) || kind === 'tarot_draw') && !namesACard(raw)) {
    // Carte prévue mais absente : redemandée, la carte doit être nommée dans cette réponse.
    messages[0]!.content += '\n\nIMPORTANT : nomme la ou les cartes sorties et ce qu\'elles montrent pour sa situation DANS CETTE RÉPONSE.';
    raw = await callModel(messages, LIMITS[kind].tokens, 0.75);
  }
  if (hasHedges(raw) && (kind === 'reading' || kind === 'followup' || kind === 'tarot_draw')) {
    // Formules vagues (« patience », « équilibre », « un tournant ») : réponse redemandée avec une conclusion nette.
    messages[0]!.content += "\n\nIMPORTANT : réécris sans « équilibre », « énergie », « dynamique », « patience », « tournant », « lâcher prise ». Conclus par une réponse nette (oui / non, une date, ce qui va se passer concrètement).";
    raw = await callModel(messages, LIMITS[kind].tokens, 0.75);
  }
  let saidPairs = new Set<string>();
  if (kind === 'reading' || kind === 'followup' || kind === 'tarot_draw') {
    // Carte « qui montre », deux cartes, redite, démenti de ce qu'Aura a dit : réponse redemandée une fois avec la consigne précise.
    const check = replyProblems(splitParts(raw), history, kind === 'tarot_draw' ? 'tirage' : (approach ?? ''));
    saidPairs = check.saidPairs;
    if (check.problems.length) {
      messages[0]!.content += `\n\nIMPORTANT : ${check.problems.join(' ')}`;
      raw = await callModel(messages, LIMITS[kind].tokens, 0.75);
    }
  }
  if ((clientTutoie(history) || profile.tutoie) && addressesWithVous(raw)) {
    // Elle tutoie : le modèle repasse parfois au « vous » — réponse redemandée au tutoiement.
    messages[0]!.content += '\n\nIMPORTANT : tu la TUTOIES dans chaque message (tu, toi, ton, ta), jamais « vous », « votre », « vos ».';
    raw = await callModel(messages, LIMITS[kind].tokens, 0.75);
  }
  // Elle vouvoie : le modèle passe parfois au « tu » (références de ton) — réponse redemandée au vouvoiement (2 essais).
  for (let i = 0; i < 2 && !clientTutoie(history) && !profile.tutoie && rel !== 'regular' && addressesWithTu(raw); i++) {
    if (!messages[0]!.content.includes('tu la VOUVOIES')) messages[0]!.content += '\n\nIMPORTANT : tu la VOUVOIES dans chaque message (vous, votre, vos), jamais « tu », « ton », « ta », « toi ».';
    raw = await callModel(messages, LIMITS[kind].tokens, i ? 0.5 : 0.75);
  }
  // En cours d'échange, jamais de salutation en tête (« Hello Nicolas, … »), sauf réponse à une salutation.
  let parts = splitParts(raw);
  // Jamais deux salutations : dès qu'Aura a salué dans cet échange, un « Re » / « Bonjour » en tête de réponse est retiré.
  const greetedAlready = history.some((m) => m.sender === 'laura' && /^\s*(re|bonjour|bonsoir|coucou+|hello|salut|hey)\b/i.test(m.body));
  if ((kind !== 'greeting' || greetedAlready) && history.some((m) => m.sender === 'laura')) {
    const stripped = parts.map((p, i) => (i === 0 ? stripLeadingGreeting(p) : p)).filter(Boolean);
    if (stripped.length) parts = stripped; // jamais de réponse vide (« Re :) » seul)
  }
  // Pas de phrases bateau (« merci pour ta confiance », « je me suis permise »), pas de « xD » dans une phrase sérieuse.
  parts = stripLol(parts.map(cleanStockPhrases).filter(Boolean), last?.body ?? '').filter(Boolean);
  parts = splitSemicolons(parts).flatMap((p) => chunkLong(p));
  if (saidPairs.size) parts = dropRepeats(parts, saidPairs);
  // Bulle d'un seul mot (« Tiens », « Alors ») : rattachée à la suivante plutôt qu'envoyée seule.
  parts = parts.reduce((acc: string[], p) => {
    const prev = acc[acc.length - 1];
    if (prev !== undefined && prev.trim().split(/\s+/).length === 1 && !/[?!]$/.test(prev.trim())) acc[acc.length - 1] = `${prev.trim()}, ${p.charAt(0).toLowerCase()}${p.slice(1)}`;
    else acc.push(p);
    return acc;
  }, []);
  // Trop de bulles : on garde les premières et la dernière (souvent la question), jamais de bulle géante.
  parts = mergeQuotes(parts); // une citation « … » n'est jamais coupée ni amputée par la limite de bulles
  const max = LIMITS[kind].parts;
  if (parts.length > max) parts = [...parts.slice(0, Math.max(1, max - 1)), parts[parts.length - 1]!];
  parts = mergeQuotes(parts);
  // Première lecture après avoir reçu prénom / date : « Super merci, je me concentre un instant », puis la lecture (comme Aura).
  const firstReading = kind === 'reading' && !history.some((m) => m.sender === 'laura' && namesCard(m.body));
  if (firstReading && last && hasContext([last.body]) && Math.random() < 0.6) parts = [receivedLine(), ...parts];
  // Réponse prévue « sans question » qui finit quand même par une question : on retire cette dernière bulle.
  if (!askBack && parts.length > 1 && parts[parts.length - 1]!.trim().endsWith('?')) parts = parts.slice(0, -1);
  return { body: parts.join('\n\n'), provider, distress: false, kind };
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
  let running = false;

  async function handleRoom(room: Room & { segment_seconds?: number; ai_generation: number }, mode: AiMode, remaining?: number): Promise<void> {
    const turn = aiTurn(room.id, room.ai_generation);
    const turnKey = room.id + ':' + turn.generation;
    if (!await aiTurnCurrent(db, turn)) return;
    const { data, error } = await db.from('chat_messages').select('id,sender,body,created_at,ai')
      .eq('room_id', room.id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60);
    if (error || !data?.length) return;
    const history = (data as Msg[]).reverse();
    const last = history[history.length - 1]!;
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
    // Client silencieux : relance au bout d'1 minute, puis fermeture 30 s plus tard sans réponse.
    if (mode === 'auto' && last.sender !== 'client' && !sending.has(turnKey) && !typingRooms.has(room.id)) {
      const idle = Date.now() - lastActivity(room.id, last.created_at);
      if (isIdleNudge(last)) {
        if (idle > IDLE_CLOSE_MS) {
          await stopAiChat(db, turn);
        }
        return;
      }
      if (idle > IDLE_NUDGE_MS) {
        const pool = clientTutoie(history) ? IDLE_VARIANTS.tu : IDLE_VARIANTS.vous;
        const body = pool[last.id.charCodeAt(last.id.length - 1) % pool.length]!;
        await sendAiMessage(db, turn, body, requestIdFor('ai-idle:' + last.id + ':' + turn.generation));
        return;
      }
    }
    const replyKey = last.id + ':' + turn.generation;
    if (last.sender !== 'client' || inFlight.has(replyKey) || sending.has(turnKey)) return;
    // Message tout juste reçu : « Aura écrit… » s'affiche 1 à 2 s après l'envoi (le temps de lire), pas dès « Entrée » ;
    // la réponse part une fois la rafale terminée.
    const age = Date.now() - Date.parse(last.created_at);
    if (age < 4000) {
      if (mode === 'auto') {
        const wait = typingDelayMs(last.id) - age;
        if (wait <= 0) typingRooms.add(room.id);
        else if (!typingTimers.has(last.id)) typingTimers.set(last.id, setTimeout(() => { typingTimers.delete(last.id); typingRooms.add(room.id); }, wait));
      }
      return;
    }

    if (mode === 'draft') {
      const { data: existing } = await db.from('ai_drafts').select('client_message_id').eq('client_message_id', last.id).maybeSingle();
      if (existing) return;
    }

    inFlight.add(replyKey);
    try {
      if (mode === 'auto') typingRooms.add(room.id);
      // Demande de minutes (IA seule) : Aura en offre une fois par conversation, après au moins 2 minutes d'échange.
      let gift: GiftAnswer = 'no';
      if (mode === 'auto' && room.user_id && classify(history) === 'minutes') {
        if (await roomGifted(db, room.id)) gift = 'already';
        else if ((room.segment_seconds ?? 0) >= GRACE_MIN_USED_S) {
          const s = randomGiftSeconds();
          gift = await giftSeconds(db, room.user_id, s, roomGiftKey(room.id), room.id) ? s : 'already';
        }
      }
      const reply = await generateSafe(history, room.name, await clientProfile(db, room), gift);
      if (!await aiTurnCurrent(db, turn)) return;
      if (mode === 'draft') {
        await db.from('ai_drafts').upsert({ client_message_id: last.id, room_id: room.id, body: reply.body, provider: reply.provider }, { onConflict: 'client_message_id', ignoreDuplicates: true });
      } else {
        const parts = reply.distress ? [reply.body] : humanize(splitParts(reply.body));
        const firstDelay = reply.distress ? 0 : replyDelayMs(last.body, parts[0]!) - (Date.now() - Date.parse(last.created_at));
        sending.add(turnKey);
        try { await sendParts(db, turn, parts, 'ai-reply:' + replyKey, firstDelay); } finally { sending.delete(turnKey); }
      }
      // Détresse : l'IA se retire de cette conversation, Aura reprend.
      if (!await aiTurnCurrent(db, turn)) return;
      if (reply.distress) {
        await setAiPaused(db, room.id, true);
        await hooks.onDistress?.(room, last.body).catch((e) => console.error('Alerte détresse:', e.message));
      }
    } catch (err: any) {
      if (!await aiTurnCurrent(db, turn)) return; // Une erreur d'une ancienne réponse ne ferme pas le chat d’Aura.
      console.error('IA:', err.message);
      // L'IA ne répond pas : on prévient le client et on met l'échange en pause (aucune attente facturée).
      if (mode === 'auto') {
        if (!await sendAiMessage(db, turn, AI_TROUBLE_MESSAGE, requestIdFor('ai-trouble:' + replyKey))) return;
        await stopAiChat(db, turn);
      }
    } finally {
      clearAiTyping(turn);
      // On garde la trace quelques secondes pour éviter un double traitement pendant l'écriture.
      setTimeout(() => inFlight.delete(replyKey), 90000);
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

  const interval = setInterval(() => { void tick(); }, 1500);
  interval.unref();
  const { mode, provider } = aiConfig();
  console.log(`🤖  IA du chat : mode=${mode}, fournisseur=${provider}`);
  return { tick };
}
