/* ═══════════════════════════════════════════════════════
   IA du chat — lit les conversations actives en temps réel
   et répond dans le style d’Aura.

   AI_MODE     off (défaut)
               draft : l'IA propose des brouillons, Aura envoie
               auto  : l'IA répond quand la console d’Aura est fermée ;
                       quand Aura est sur sa console, l'IA propose des brouillons
   AI_PROVIDER mock (défaut, réponses de test) | openai | grok
   AI_MODEL    optionnel (défaut : gpt-4.1-mini / grok-3-mini)
   OPENAI_API_KEY ou XAI_API_KEY selon le fournisseur.
   ═══════════════════════════════════════════════════════ */

import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LAURA_SYSTEM_PROMPT, LAURA_FEW_SHOTS, mockReply, DISTRESS_RE, DISTRESS_REPLY } from './laura-persona';
import { classify, situation, relationRules, relationOf, RULES, LIMITS, greetingPrompt, fallbackGreeting, clientTutoie, nowContext, tarotMove, tarotInstruction, drawCards, stripPeriods, isSensitive, energyUsed, stripLeadingGreeting, recentOpeners, empathyRecently, type Profile } from './ai-brain';
export type { Profile } from './ai-brain';

export type AiMode = 'off' | 'draft' | 'auto';
type Msg = { id: string; sender: 'client' | 'laura'; body: string; created_at: string; ai?: boolean };
type Room = { id: string; name: string; user_id?: string | null };

const PROVIDERS = {
  openai: { url: 'https://api.openai.com/v1/chat/completions', key: 'OPENAI_API_KEY', model: 'gpt-4.1-mini' },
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

/** L'IA tient le chat quand le mode auto est actif, qu’Aura n'est pas hors ligne et que sa console est fermée. */
export async function aiCovering(db: SupabaseClient): Promise<boolean> {
  if (aiConfig().mode !== 'auto') return false;
  const p = await presence(db);
  return p.available && !p.onConsole;
}

/** request_id déterministe : une seule réponse IA par message client, même après redémarrage. */
const requestIdFor = (seed: string) => {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** État de l'IA, visible dans la console (diagnostic sans exposer de clé). */
export const aiHealth = { lastError: '', lastErrorAt: '', lastOkAt: '' };

/** Appel à l'IA avec un second essai ; l'erreur est gardée pour le diagnostic. */
export async function generateSafe(history: Msg[], clientName: string, profile?: Profile): Promise<{ body: string; provider: string; distress: boolean }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await generateReply(history, clientName, profile);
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

/** Message envoyé si l'IA ne répond pas : l'échange est mis en pause pour ne pas décompter l'attente. */
export const AI_TROUBLE_MESSAGE = "Oups, petit souci de connexion de mon côté 🙏\n\nJe mets notre échange en pause pour que votre temps ne soit pas décompté. Cliquez sur « Reprendre » dans quelques instants ❤️";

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
export const randomGiftSeconds = () => 60 * (1 + Math.floor(Math.random() * 4)); // 1 à 4 minutes

/** Sans message du client pendant ce délai, un échange tenu par l'IA se met en pause. */
export const IDLE_PAUSE_MS = Number(process.env.AI_IDLE_PAUSE_MS) || 3 * 60 * 1000;

/** Conversations où l'IA est en train d'« écrire » (affiché côté client : « Aura écrit… »). */
export const typingRooms = new Set<string>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
/**
 * Délai naturel avant l'envoi : temps de lecture du message du client + temps de frappe de la réponse,
 * compté depuis l'arrivée du message du client (entre 3 et 30 secondes).
 */
export function replyDelayMs(clientText: string, replyText: string, rnd = Math.random): number {
  // lecture (~45 ms/caractère) + réflexion (2 à 8 s) + frappe au téléphone (~140 ms/caractère)
  return Math.min(50000, Math.max(5000, 3200 + clientText.length * 36 + 1600 + rnd() * 4800 + replyText.length * 112));
}
/** Pause avant chaque message suivant : frappe, plus longue après « je regarde » ou pour un tirage de cartes. */
export function nextPartDelayMs(previous: string, part: string, rnd = Math.random): number {
  let ms = 1200 + part.length * 112 + rnd() * 2000;
  if (/je (regarde|reviens)|je tire/i.test(previous)) ms += 6500 + rnd() * 5000;
  if (/\b(cartes?|tirage|je tire|j'ai tir)/i.test(part)) ms += 4000 + rnd() * 3500;
  return Math.min(30000, ms);
}

/** Petites fautes de frappe de temps en temps (lettres voisines, inversion, lettre oubliée), parfois corrigées ensuite. */
const NEAR: Record<string, string> = { a: 'zq', z: 'ae', e: 'zr', r: 'et', t: 'ry', y: 'tu', u: 'yi', i: 'uo', o: 'ip', p: 'ol', q: 'as', s: 'qd', d: 'sf', f: 'dg', g: 'fh', h: 'gj', j: 'hk', k: 'jl', l: 'km', m: 'l', w: 'x', x: 'wc', c: 'xv', v: 'cb', b: 'vn', n: 'bm' };
export function humanize(parts: string[], rnd = Math.random): string[] {
  const out: string[] = [];
  let typos = 0;
  for (const p of parts) {
    const words = p.split(' ');
    const candidates = words.map((w, i) => (/^[a-zàâäéèêëîïôöùûüç]{5,}$/.test(w) ? i : -1)).filter((i) => i >= 0);
    if (typos < 1 && candidates.length && rnd() < 0.12) {
      const i = candidates[Math.floor(rnd() * candidates.length)]!;
      const w = words[i]!; const pos = 1 + Math.floor(rnd() * (w.length - 2)); const kind = rnd();
      let typo = w;
      if (kind < 0.4) typo = w.slice(0, pos) + w[pos + 1] + w[pos] + w.slice(pos + 2);
      else if (kind < 0.75 && NEAR[w[pos]!]) { const n = NEAR[w[pos]!]!; typo = w.slice(0, pos) + n[Math.floor(rnd() * n.length)] + w.slice(pos + 1); }
      else typo = w.slice(0, pos) + w.slice(pos + 1);
      if (typo !== w) {
        words[i] = typo; out.push(words.join(' ')); typos++;
        if (rnd() < 0.4) out.push('*' + w);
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
  return parts.length > 5 ? [...parts.slice(0, 4), parts.slice(4).join(' ')] : parts.length ? parts : [body.trim()];
}

/** Envoie les messages un par un, avec « Aura écrit… » et un temps de frappe proportionnel à chacun. */
async function sendParts(db: SupabaseClient, roomId: string, parts: string[], seed: string, firstDelayMs: number): Promise<void> {
  try {
    for (let i = 0; i < parts.length; i++) {
      typingRooms.add(roomId);
      // Après « je regarde, je reviens », Aura prend un vrai temps de lecture avant de répondre.
      await sleep(i === 0 ? firstDelayMs : nextPartDelayMs(parts[i - 1]!, parts[i]!));
      const { error } = await db.rpc('chat_ai_send', { p_room: roomId, p_body: stripPeriods(parts[i]!), p_request: requestIdFor(`${seed}:${i}`) });
      if (error) { console.error('IA envoi:', error.message); break; }
    }
  } finally { typingRooms.delete(roomId); }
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
      body: JSON.stringify(/^(gpt-5|o\d)/.test(process.env.AI_MODEL || cfg.model)
        ? { model: process.env.AI_MODEL || cfg.model, messages, max_completion_tokens: maxTokens * 4 + 600, reasoning_effort: 'minimal' }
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
export async function generateReply(fullHistory: Msg[], clientName: string, profile: Profile = EMPTY_PROFILE): Promise<{ body: string; provider: string; distress: boolean; kind?: string }> {
  const history = fullHistory.filter((m) => !GIFT_RE.test(m.body));
  const last = history[history.length - 1];
  const greeting = !last || last.sender !== 'client';
  const firstName = clientName.split(' ')[0] ?? '';
  const recentClientText = history.filter((m) => m.sender === 'client').slice(-3).map((m) => m.body).join(' ');
  if (!greeting && DISTRESS_RE.test(recentClientText)) return { body: DISTRESS_REPLY, provider: 'safety', distress: true };

  const { provider } = aiConfig();
  if (provider === 'mock') {
    if (greeting) return { body: fallbackGreeting(firstName, profile), provider: 'mock', distress: false, kind: 'greeting' };
    const turn = history.filter((m) => m.sender === 'laura').length;
    return { body: mockReply(last!.body, turn), provider: 'mock', distress: false, kind: classify(history) };
  }

  // Accueil : consigne isolée, sans exemples ni historique, pour qu'aucun sujet ne puisse être inventé.
  if (greeting) {
    const body = await callModel([{ role: 'system', content: greetingPrompt(firstName, profile) }], 70, 0.9);
    return { body: splitParts(body).slice(0, 2).join('\n\n'), provider, distress: false, kind: 'greeting' };
  }

  const kind = classify(history);
  const rel = relationOf(profile);
  const system = [
    LAURA_SYSTEM_PROMPT,
    RULES,
    relationRules(profile, clientTutoie(history)),
    nowContext(),
    `Prénom indiqué par la personne : ${firstName.slice(0, 40)}.`,
    rel !== 'new' && profile.memory
      ? `HISTORIQUE (échanges PASSÉS, uniquement pour rester cohérente). Ne fais JAMAIS allusion de toi-même à l'historique : c'est toujours la personne qui amène le sujet ou la personne dont elle veut parler. Sers-t'en seulement quand elle en reparle elle-même (même prénom, même situation), pour ne pas contredire ce qui a été dit. Ne mélange jamais les personnes ni les dates.\n${profile.memory}`
      : '',
    `SITUATION (ce que tu dois faire maintenant) : ${situation(kind)}`,
    kind === 'tarot_draw' ? `Cartes sorties (tirées au hasard) : ${drawCards(3).join(', ')}.` : '',
    kind === 'reading' || kind === 'followup'
      ? (isSensitive(history) ? tarotInstruction('drawn', drawCards(1), true) : tarotInstruction(tarotMove(history), drawCards(2)))
      : '',
    energyUsed(history) ? "Tu as déjà employé le mot « énergie » : ne l'emploie plus dans cette conversation." : '',
    empathyRecently(history) ? "Tu as déjà fait une formule d'empathie récemment : cette fois, n'en fais pas, entre directement dans la réponse." : '',
    recentOpeners(history).length ? `Débuts de tes derniers messages (ne les réutilise pas) : ${recentOpeners(history).map((o) => '« ' + o + ' »').join(', ')}.` : '',
    `RÉFÉRENCES DE TON ET DE LONGUEUR (situations fictives, à ne jamais citer ni réutiliser)\n${TONE_REFERENCES}`,
  ].filter(Boolean).join('\n\n');
  const messages = [
    { role: 'system', content: system },
    ...history.slice(-40).map((m) => ({ role: m.sender === 'client' ? 'user' : 'assistant', content: m.body })),
  ];
  const raw = await callModel(messages, LIMITS[kind].tokens, 0.75);
  // En cours d'échange, jamais de salutation en tête (« Hello Nicolas, … »), sauf réponse à une salutation.
  let parts = splitParts(raw);
  if (kind !== 'greeting' && history.some((m) => m.sender === 'laura')) parts = parts.map((p, i) => (i === 0 ? stripLeadingGreeting(p) : p)).filter(Boolean);
  return { body: parts.slice(0, LIMITS[kind].parts).join('\n\n'), provider, distress: false, kind };
}

/**
 * Démarre un échange tenu par l'IA (le client a cliqué « Commencer ») puis envoie le message d'accueil.
 * Utilise la fonction SQL chat_ai_start si elle existe, sinon démarre directement la conversation.
 */
export async function aiStart(db: SupabaseClient, room: Room): Promise<void> {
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
  // Message d'accueil en arrière-plan : le client voit l'échange démarrer sans attendre la génération.
  void (async () => {
    const { data } = await db.from('chat_messages').select('id,sender,body,created_at,ai').eq('room_id', room.id)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60);
    const history = ((data ?? []) as Msg[]).reverse();
    if (history.length) return; // reprise : pas de nouvel accueil (la personne reprend où elle en était)
    const startedAt = Date.now();
    typingRooms.add(room.id);
    try {
      let body: string;
      const profile = await clientProfile(db, room);
      try { body = (await generateSafe(history, room.name, profile)).body; }
      catch { body = fallbackGreeting(room.name.split(' ')[0] ?? '', profile); }
      const parts = humanize(splitParts(body));
      await sendParts(db, room.id, parts, `ai-greet:${room.id}:${history.length}`, Math.min(11000, 2400 + parts[0]!.length * 90) - (Date.now() - startedAt));
    } finally { typingRooms.delete(room.id); }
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
  let running = false;

  async function handleRoom(room: Room, mode: AiMode): Promise<void> {
    const { data, error } = await db.from('chat_messages').select('id,sender,body,created_at,ai')
      .eq('room_id', room.id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60);
    if (error || !data?.length) return;
    const history = (data as Msg[]).reverse();
    const last = history[history.length - 1]!;
    // Le client ne répond plus depuis 3 minutes : l'échange se met en pause pour ne pas consommer son crédit.
    if (mode === 'auto' && last.sender !== 'client' && !sending.has(room.id) && !typingRooms.has(room.id) && Date.now() - Date.parse(last.created_at) > IDLE_PAUSE_MS) {
      await db.rpc('chat_action', { p_room: room.id, p_actor: 'laura', p_action: 'stop', p_body: null, p_request: null });
      return;
    }
    if (last.sender !== 'client' || inFlight.has(last.id) || sending.has(room.id)) return;
    // Message tout juste reçu : « Aura écrit… » s'affiche déjà, la réponse part une fois la rafale terminée.
    if (Date.now() - Date.parse(last.created_at) < 4000) { if (mode === 'auto') typingRooms.add(room.id); return; }

    if (mode === 'draft') {
      const { data: existing } = await db.from('ai_drafts').select('client_message_id').eq('client_message_id', last.id).maybeSingle();
      if (existing) return;
    }

    inFlight.add(last.id);
    try {
      if (mode === 'auto') typingRooms.add(room.id);
      const reply = await generateSafe(history, room.name, await clientProfile(db, room));
      if (mode === 'draft') {
        await db.from('ai_drafts').upsert({ client_message_id: last.id, room_id: room.id, body: reply.body, provider: reply.provider }, { onConflict: 'client_message_id', ignoreDuplicates: true });
      } else {
        const parts = reply.distress ? [reply.body] : humanize(splitParts(reply.body));
        const firstDelay = reply.distress ? 0 : replyDelayMs(last.body, parts[0]!) - (Date.now() - Date.parse(last.created_at));
        sending.add(room.id);
        try { await sendParts(db, room.id, parts, 'ai-reply:' + last.id, firstDelay); } finally { sending.delete(room.id); }
      }
      // Détresse : l'IA se retire de cette conversation, Aura reprend.
      if (reply.distress) {
        await db.from('chat_rooms').update({ ai_paused: true }).eq('id', room.id);
        await hooks.onDistress?.(room, last.body).catch((e) => console.error('Alerte détresse:', e.message));
      }
    } catch (err: any) {
      console.error('IA:', err.message);
      // L'IA ne répond pas : on prévient le client et on met l'échange en pause (aucune attente facturée).
      if (mode === 'auto') {
        const sent = await db.rpc('chat_ai_send', { p_room: room.id, p_body: AI_TROUBLE_MESSAGE, p_request: requestIdFor('ai-trouble:' + last.id) });
        if (sent.error) console.error('IA secours:', sent.error.message);
        await db.rpc('chat_action', { p_room: room.id, p_actor: 'laura', p_action: 'stop', p_body: null, p_request: null });
      }
    } finally {
      typingRooms.delete(room.id);
      // On garde la trace quelques secondes pour éviter un double traitement pendant l'écriture.
      setTimeout(() => inFlight.delete(last.id), 90000);
    }
  }

  async function tick(): Promise<void> {
    const { mode } = aiConfig();
    if (mode === 'off' || running) return;
    running = true;
    try {
      const p = await presence(db);
      const effective: AiMode = mode === 'auto' && p.onConsole ? 'draft' : mode;
      const { data } = await db.from('chat_rooms').select('id,name,user_id,segment_seconds').eq('state', 'active').eq('ai_paused', false);
      const rooms = (data ?? []) as Array<Room & { segment_seconds?: number }>;
      for (const room of rooms) {
        if (!room.user_id || midChecked.has(room.id) || (room.segment_seconds ?? 0) < 300) continue;
        midChecked.add(room.id);
        void (async () => { if (await isRegular(db, room)) await giftSeconds(db, room.user_id!, randomGiftSeconds(), 'cadeau-milieu:' + room.id, room.id); })().catch((e) => console.error('Cadeau:', e.message));
      }
      if (effective === 'auto') {
        // Présence « côté Aura » tenue par l'IA : sans elle, l'échange se mettrait en pause au bout de 30 s.
        for (const room of rooms) {
          await db.rpc('chat_action', { p_room: room.id, p_actor: 'laura', p_action: 'heartbeat', p_body: null, p_request: null });
        }
      }
      for (const room of rooms) void handleRoom(room, effective);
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
