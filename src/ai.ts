/* ═══════════════════════════════════════════════════════
   IA du chat — lit les conversations actives en temps réel
   et répond dans le style de Laura.

   AI_MODE     off (défaut)
               draft : l'IA propose des brouillons, Laura envoie
               auto  : l'IA répond quand la console de Laura est fermée ;
                       quand Laura est sur sa console, l'IA propose des brouillons
   AI_PROVIDER mock (défaut, réponses de test) | openai | grok
   AI_MODEL    optionnel (défaut : gpt-4.1-mini / grok-3-mini)
   OPENAI_API_KEY ou XAI_API_KEY selon le fournisseur.
   ═══════════════════════════════════════════════════════ */

import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LAURA_SYSTEM_PROMPT, LAURA_FEW_SHOTS, mockReply, DISTRESS_RE, DISTRESS_REPLY } from './laura-persona';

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

/** Présence de Laura : statut choisi (available) et console ouverte (battement de moins de 30 s). */
export async function presence(db: SupabaseClient): Promise<{ available: boolean; onConsole: boolean }> {
  const { data } = await db.from('chat_presence').select('available,heartbeat').eq('id', true).single();
  const available = !!data?.available;
  return { available, onConsole: available && Date.now() - Date.parse(data?.heartbeat ?? '') < 30000 };
}

/** L'IA tient le chat quand le mode auto est actif, que Laura n'est pas hors ligne et que sa console est fermée. */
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

/** Sans message du client pendant ce délai, un échange tenu par l'IA se met en pause. */
export const IDLE_PAUSE_MS = Number(process.env.AI_IDLE_PAUSE_MS) || 3 * 60 * 1000;

/** Conversations où l'IA est en train d'« écrire » (affiché côté client : « Laura écrit… »). */
export const typingRooms = new Set<string>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
/**
 * Délai naturel avant l'envoi : temps de lecture du message du client + temps de frappe de la réponse,
 * compté depuis l'arrivée du message du client (entre 3 et 30 secondes).
 */
export function replyDelayMs(clientText: string, replyText: string, rnd = Math.random): number {
  // lecture (~45 ms/caractère) + réflexion (2 à 8 s) + frappe au téléphone (~140 ms/caractère)
  return Math.min(60000, Math.max(6000, 4000 + clientText.length * 45 + 2000 + rnd() * 6000 + replyText.length * 140));
}
/** Pause avant chaque message suivant : frappe, plus longue après « je regarde » ou pour un tirage de cartes. */
export function nextPartDelayMs(previous: string, part: string, rnd = Math.random): number {
  let ms = 1500 + part.length * 140 + rnd() * 2500;
  if (/je (regarde|reviens)/i.test(previous)) ms += 8000 + rnd() * 6000;
  if (/\b(cartes?|tirage|je tire|j'ai tir)/i.test(part)) ms += 5000 + rnd() * 4000;
  return Math.min(35000, ms);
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

/** Comme Laura en chat : plusieurs messages courts plutôt qu'un pavé (séparés par une ligne vide, 5 au plus). */
export function splitParts(body: string): string[] {
  const parts = body.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  return parts.length > 5 ? [...parts.slice(0, 4), parts.slice(4).join(' ')] : parts.length ? parts : [body.trim()];
}

/** Envoie les messages un par un, avec « Laura écrit… » et un temps de frappe proportionnel à chacun. */
async function sendParts(db: SupabaseClient, roomId: string, parts: string[], seed: string, firstDelayMs: number): Promise<void> {
  try {
    for (let i = 0; i < parts.length; i++) {
      typingRooms.add(roomId);
      // Après « je regarde, je reviens », Laura prend un vrai temps de lecture avant de répondre.
      await sleep(i === 0 ? firstDelayMs : nextPartDelayMs(parts[i - 1]!, parts[i]!));
      const { error } = await db.rpc('chat_ai_send', { p_room: roomId, p_body: parts[i], p_request: requestIdFor(`${seed}:${i}`) });
      if (error) { console.error('IA envoi:', error.message); break; }
    }
  } finally { typingRooms.delete(roomId); }
}

/** Accueils de test (mode mock) : un au hasard, pour vérifier la variété sans appel externe. */
function mockGreeting(name: string): string {
  const list = [
    `Coucou ${name} ❤️\n\nDis-moi ce qui te trotte dans la tête aujourd'hui ?`,
    `Bonjour ${name} :)\n\nRavie de te retrouver, de quoi veux-tu qu'on parle ?`,
    `Hello ${name} !!\n\nAllez, raconte-moi tout, je t'écoute`,
    `Bonsoir ${name} 💫\n\nQu'est-ce qui t'amène ce soir ?`,
  ];
  return list[Math.floor(Math.random() * list.length)]!;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + '…' : s);
const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Mémoire du client : ses consultations par e-mail (question + réponse de Laura) et ses
 * conversations précédentes, pour rester cohérente avec ce que Laura lui a déjà dit.
 */
export type Profile = { memory: string; visits: number };
export async function clientProfile(db: SupabaseClient, room: Room): Promise<Profile> {
  if (!room.user_id) return { memory: '', visits: 0 };
  const memory = await clientMemory(db, room);
  const [{ count: cons }, { data: rooms }] = await Promise.all([
    db.from('consultations').select('id', { count: 'exact', head: true }).eq('user_id', room.user_id).not('response', 'is', null),
    db.from('chat_rooms').select('id,used_seconds').eq('user_id', room.user_id).neq('id', room.id),
  ]);
  const chats = (rooms ?? []).filter((r: any) => (r.used_seconds ?? 0) > 60).length;
  return { memory, visits: (cons ?? 0) + chats };
}
export async function clientMemory(db: SupabaseClient, room: Room): Promise<string> {
  if (!room.user_id) return '';
  const parts: string[] = [];
  const { data: cons } = await db.from('consultations').select('service,message,response,created_at,answered_at')
    .eq('user_id', room.user_id).not('response', 'is', null).order('created_at', { ascending: false }).limit(6);
  for (const c of (cons ?? []).reverse()) {
    parts.push(`[${c.service}, ${day(c.answered_at || c.created_at)}]\nQuestion : ${clip(String(c.message ?? '').replace(/\s+/g, ' '), 500)}\nRéponse de Laura : ${clip(String(c.response).replace(/\s+/g, ' '), 900)}`);
  }
  const { data: rooms } = await db.from('chat_rooms').select('id').eq('user_id', room.user_id).neq('id', room.id).order('created_at', { ascending: false }).limit(5);
  const ids = (rooms ?? []).map((r) => r.id);
  if (ids.length) {
    const { data: msgs } = await db.from('chat_messages').select('sender,body,created_at').in('room_id', ids).order('created_at', { ascending: false }).limit(60);
    const lines = (msgs ?? []).reverse().map((m) => `${m.sender === 'client' ? 'Client' : 'Laura'} (${day(m.created_at)}) : ${clip(String(m.body).replace(/\s+/g, ' '), 300)}`);
    if (lines.length) parts.push('[Chats précédents]\n' + lines.join('\n'));
  }
  return clip(parts.join('\n\n'), 9000);
}

/** Génère une réponse à partir de l'historique (le plus ancien d'abord). Sans message client en dernier : message d'accueil. */
export async function generateReply(history: Msg[], clientName: string, profile: Profile = { memory: '', visits: 0 }): Promise<{ body: string; provider: string; distress: boolean }> {
  const memory = profile.memory;
  const last = history[history.length - 1];
  const greeting = !last || last.sender !== 'client';
  const recentClientText = history.filter((m) => m.sender === 'client').slice(-3).map((m) => m.body).join(' ');
  if (!greeting && DISTRESS_RE.test(recentClientText)) return { body: DISTRESS_REPLY, provider: 'safety', distress: true };

  const { provider } = aiConfig();
  if (provider === 'mock') {
    if (greeting) return { body: mockGreeting(clientName.split(' ')[0] ?? ''), provider: 'mock', distress: false };
    const turn = history.filter((m) => m.sender === 'laura').length;
    return { body: mockReply(last!.body, turn), provider: 'mock', distress: false };
  }

  const cfg = PROVIDERS[provider];
  const apiKey = process.env[cfg.key];
  if (!apiKey) throw new Error(`${cfg.key} manquante pour AI_PROVIDER=${provider}`);
  let system = `${LAURA_SYSTEM_PROMPT}\n\nPrénom indiqué par la personne : ${clientName.slice(0, 80)}.`;
  const v = profile.visits;
  system += v === 0
    ? `\n\nRELATION : NOUVELLE PERSONNE (premier échange avec Laura). Vouvoie-la. Ton chaleureux mais posé et respectueux : pas de surnoms (« ma belle », « ma chérie »), pas d'argot (« mdr », « ptdr », « relou »), pas de « Coucouuu !! ». Si elle te tutoie et écrit de façon très familière, adapte-toi un peu, en restant mesurée.`
    : v < 4
      ? `\n\nRELATION : PERSONNE DÉJÀ VENUE (${v} échange${v > 1 ? 's' : ''} avec Laura). Ton chaleureux et un peu plus proche ; tutoie seulement si elle te tutoie ; familiarité modérée.`
      : `\n\nRELATION : HABITUÉE (${v} échanges avec Laura). Vous vous connaissez bien : complicité, tutoiement et ton familier bienvenus (« Coucouuu !! », humour), comme avec une amie.`;
  system += `\n\nGENRE : ne présume pas du genre de la personne. Tant qu'elle ne l'a pas montré elle-même (accords dans ses messages, « je suis contente »…), évite « ma belle », « ma chérie », « mon beau » et les accords genrés : formule de façon neutre.`;
  system += `\n\nUNE CONVERSATION À LA FOIS : tu réponds uniquement à la conversation en cours. L'historique ci-dessous n'est qu'un contexte : ne reprends un ancien sujet que si la personne en parle ou si c'est clairement la même situation. Ne mélange jamais les personnes, les prénoms ou les dates d'une situation à l'autre ; en cas de doute, demande.`;
  if (memory) {
    system += `\n\nHISTORIQUE DE CETTE PERSONNE AVEC LAURA (contexte des échanges passés, à ne pas confondre avec la conversation en cours)\n- Reste cohérente avec ces réponses : ne contredis pas une prédiction déjà faite, fais-y référence naturellement si c'est utile (« comme je te le disais… »), et ne redemande pas ce que tu sais déjà (prénoms, contexte).\n- Si les dates prévues sont passées, demande avec douceur comment ça s'est passé.\n\n${memory}`;
  }
  if (greeting) {
    const hour = Number(new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false }));
    const moment = hour < 6 ? 'la nuit' : hour < 12 ? 'le matin' : hour < 18 ? "l'après-midi" : 'le soir';
    system += `\n\nLa personne vient d'ouvrir l'échange et n'a encore rien écrit (il est ${hour} h, ${moment}). Accueille-la en un ou deux messages courts${memory ? ', en montrant que tu te souviens d\'elle et de sa situation' : ''}, puis invite-la à poser sa question.\nChaque accueil doit être différent : varie l'ouverture (« Coucou », « Bonjour », « Bonsoir », « Hello », son prénom…), la tournure et la question d'invitation. N'utilise pas « Je suis là ». Graine de variation : ${Math.random().toString(36).slice(2, 7)}.`;
  }
  const messages = [
    { role: 'system', content: system },
    ...LAURA_FEW_SHOTS,
    ...history.slice(-60).map((m) => ({ role: m.sender === 'client' ? 'user' : 'assistant', content: m.body })),
  ];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: process.env.AI_MODEL || cfg.model, messages, temperature: 0.8, max_tokens: 350 }),
    });
    if (!res.ok) throw new Error(`${provider} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json: any = await res.json();
    const body = String(json.choices?.[0]?.message?.content ?? '').trim().slice(0, 2000);
    if (!body) throw new Error(`${provider}: réponse vide`);
    return { body, provider, distress: false };
  } finally {
    clearTimeout(timer);
  }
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
      if (up.error) throw new Error(/chat_one_active|duplicate/i.test(up.error.message) ? 'Laura est déjà en conversation' : up.error.message);
    }
  }
  // Message d'accueil en arrière-plan : le client voit l'échange démarrer sans attendre la génération.
  void (async () => {
    const { data } = await db.from('chat_messages').select('id,sender,body,created_at,ai').eq('room_id', room.id)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60);
    const history = ((data ?? []) as Msg[]).reverse();
    if (history[history.length - 1]?.sender === 'client') return; // la boucle répondra au dernier message
    const startedAt = Date.now();
    typingRooms.add(room.id);
    try {
      let body: string;
      try { body = (await generateSafe(history, room.name, await clientProfile(db, room))).body; }
      catch { body = mockGreeting(room.name.split(' ')[0] ?? ''); }
      const parts = humanize(splitParts(body));
      await sendParts(db, room.id, parts, `ai-greet:${room.id}:${history.length}`, Math.min(14000, 3000 + parts[0]!.length * 110) - (Date.now() - startedAt));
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
    // Message tout juste reçu : « Laura écrit… » s'affiche déjà, la réponse part une fois la rafale terminée.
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
      // Détresse : l'IA se retire de cette conversation, Laura reprend.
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
      const { data } = await db.from('chat_rooms').select('id,name,user_id').eq('state', 'active').eq('ai_paused', false);
      const rooms = (data ?? []) as Room[];
      if (effective === 'auto') {
        // Présence « côté Laura » tenue par l'IA : sans elle, l'échange se mettrait en pause au bout de 30 s.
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
