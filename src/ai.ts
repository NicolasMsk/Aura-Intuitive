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

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + '…' : s);
const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Mémoire du client : ses consultations par e-mail (question + réponse de Laura) et ses
 * conversations précédentes, pour rester cohérente avec ce que Laura lui a déjà dit.
 */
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
export async function generateReply(history: Msg[], clientName: string, memory = ''): Promise<{ body: string; provider: string; distress: boolean }> {
  const last = history[history.length - 1];
  const greeting = !last || last.sender !== 'client';
  const recentClientText = history.filter((m) => m.sender === 'client').slice(-3).map((m) => m.body).join(' ');
  if (!greeting && DISTRESS_RE.test(recentClientText)) return { body: DISTRESS_REPLY, provider: 'safety', distress: true };

  const { provider } = aiConfig();
  if (provider === 'mock') {
    if (greeting) return { body: `Coucou ${clientName.split(' ')[0]} ❤️ Je suis là, dis-moi ce qui te préoccupe en ce moment.`, provider: 'mock', distress: false };
    const turn = history.filter((m) => m.sender === 'laura').length;
    return { body: mockReply(last!.body, turn), provider: 'mock', distress: false };
  }

  const cfg = PROVIDERS[provider];
  const apiKey = process.env[cfg.key];
  if (!apiKey) throw new Error(`${cfg.key} manquante pour AI_PROVIDER=${provider}`);
  let system = `${LAURA_SYSTEM_PROMPT}\n\nPrénom indiqué par la personne : ${clientName.slice(0, 80)}.`;
  if (memory) {
    system += `\n\nHISTORIQUE DE CETTE PERSONNE AVEC LAURA (à garder en tête)\n- Reste cohérente avec ces réponses : ne contredis pas une prédiction déjà faite, fais-y référence naturellement si c'est utile (« comme je te le disais… »), et ne redemande pas ce que tu sais déjà (prénoms, contexte).\n- Si les dates prévues sont passées, demande avec douceur comment ça s'est passé.\n\n${memory}`;
  }
  if (greeting) {
    system += `\n\nLa personne vient d'ouvrir l'échange et n'a encore rien écrit. Accueille-la en une ou deux phrases courtes${memory ? ', en montrant que tu te souviens d\'elle et de sa situation' : ''}, puis invite-la à poser sa question.`;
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
    const reply = await generateReply(history, room.name, await clientMemory(db, room));
    const { error } = await db.rpc('chat_ai_send', { p_room: room.id, p_body: reply.body, p_request: requestIdFor(`ai-greet:${room.id}:${history.length}`) });
    if (error) console.error('IA accueil:', error.message);
  })().catch((e) => console.error('IA accueil:', e.message));
}

/**
 * Boucle temps réel : toutes les 3 s, repère les conversations actives dont le dernier
 * message vient du client (et date d'au moins 4 s, pour laisser finir une rafale de messages).
 * Quand l'IA tient le chat, elle signale aussi sa présence pour que le temps soit décompté normalement.
 */
export function startAiWorker(db: SupabaseClient, hooks: {
  onDistress?: (room: { id: string; name: string }, message: string) => Promise<void>;
  onEnded?: (room: any) => Promise<void>;
} = {}) {
  const inFlight = new Set<string>();
  let running = false;

  async function handleRoom(room: Room, mode: AiMode): Promise<void> {
    const { data, error } = await db.from('chat_messages').select('id,sender,body,created_at,ai')
      .eq('room_id', room.id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60);
    if (error || !data?.length) return;
    const history = (data as Msg[]).reverse();
    const last = history[history.length - 1]!;
    if (last.sender !== 'client' || Date.now() - Date.parse(last.created_at) < 4000 || inFlight.has(last.id)) return;

    if (mode === 'draft') {
      const { data: existing } = await db.from('ai_drafts').select('client_message_id').eq('client_message_id', last.id).maybeSingle();
      if (existing) return;
    }

    inFlight.add(last.id);
    try {
      const reply = await generateReply(history, room.name, await clientMemory(db, room));
      if (mode === 'draft') {
        await db.from('ai_drafts').upsert({ client_message_id: last.id, room_id: room.id, body: reply.body, provider: reply.provider }, { onConflict: 'client_message_id', ignoreDuplicates: true });
      } else {
        const { error: sendError } = await db.rpc('chat_ai_send', { p_room: room.id, p_body: reply.body, p_request: requestIdFor('ai-reply:' + last.id) });
        if (sendError) console.error('IA envoi:', sendError.message);
      }
      // Détresse : l'IA se retire de cette conversation, Laura reprend.
      if (reply.distress) {
        await db.from('chat_rooms').update({ ai_paused: true }).eq('id', room.id);
        await hooks.onDistress?.(room, last.body).catch((e) => console.error('Alerte détresse:', e.message));
      }
    } catch (err: any) {
      console.error('IA:', err.message);
    } finally {
      // On garde la trace quelques secondes pour éviter un double traitement pendant l'écriture.
      setTimeout(() => inFlight.delete(last.id), 15000);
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
          const { data: r } = await db.rpc('chat_action', { p_room: room.id, p_actor: 'laura', p_action: 'heartbeat', p_body: null, p_request: null });
          if (r?.ended && r.user_id) await hooks.onEnded?.(r).catch((e) => console.error('Récap chat:', e.message));
        }
      }
      await Promise.all(rooms.map((room) => handleRoom(room, effective)));
    } catch (err: any) {
      console.error('IA boucle:', err.message);
    } finally {
      running = false;
    }
  }

  const interval = setInterval(() => { void tick(); }, 3000);
  interval.unref();
  const { mode, provider } = aiConfig();
  console.log(`🤖  IA du chat : mode=${mode}, fournisseur=${provider}`);
  return { tick };
}
