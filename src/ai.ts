/* ═══════════════════════════════════════════════════════
   IA du chat — lit les conversations actives en temps réel
   et répond dans le style de Laura.

   AI_MODE     off (défaut) | draft (l'IA propose, Laura envoie) | auto (l'IA répond)
   AI_PROVIDER mock (défaut, réponses de test) | openai | grok
   AI_MODEL    optionnel (défaut : gpt-4.1-mini / grok-3-mini)
   OPENAI_API_KEY ou XAI_API_KEY selon le fournisseur.
   ═══════════════════════════════════════════════════════ */

import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LAURA_SYSTEM_PROMPT, LAURA_FEW_SHOTS, mockReply, DISTRESS_RE, DISTRESS_REPLY } from './laura-persona';

export type AiMode = 'off' | 'draft' | 'auto';
type Msg = { id: string; sender: 'client' | 'laura'; body: string; created_at: string; ai?: boolean };

const PROVIDERS = {
  openai: { url: 'https://api.openai.com/v1/chat/completions', key: 'OPENAI_API_KEY', model: 'gpt-4.1-mini' },
  grok: { url: 'https://api.x.ai/v1/chat/completions', key: 'XAI_API_KEY', model: 'grok-3-mini' },
} as const;

export function aiConfig() {
  const mode = (['off', 'draft', 'auto'].includes(process.env.AI_MODE ?? '') ? process.env.AI_MODE : 'off') as AiMode;
  const provider = (['openai', 'grok'].includes(process.env.AI_PROVIDER ?? '') ? process.env.AI_PROVIDER : 'mock') as 'mock' | 'openai' | 'grok';
  return { mode, provider };
}

/** request_id déterministe : une seule réponse IA par message client, même après redémarrage. */
const replyRequestId = (clientMessageId: string) => {
  const h = createHash('sha256').update('ai-reply:' + clientMessageId).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** Génère une réponse à partir de l'historique (le plus ancien d'abord). */
export async function generateReply(history: Msg[], clientName: string): Promise<{ body: string; provider: string; distress: boolean }> {
  const last = history[history.length - 1]!;
  const recentClientText = history.filter((m) => m.sender === 'client').slice(-3).map((m) => m.body).join(' ');
  if (DISTRESS_RE.test(recentClientText)) return { body: DISTRESS_REPLY, provider: 'safety', distress: true };

  const { provider } = aiConfig();
  if (provider === 'mock') {
    const turn = history.filter((m) => m.sender === 'laura').length;
    return { body: mockReply(last.body, turn), provider: 'mock', distress: false };
  }

  const cfg = PROVIDERS[provider];
  const apiKey = process.env[cfg.key];
  if (!apiKey) throw new Error(`${cfg.key} manquante pour AI_PROVIDER=${provider}`);
  const messages = [
    { role: 'system', content: `${LAURA_SYSTEM_PROMPT}\n\nPrénom indiqué par la personne : ${clientName.slice(0, 80)}.` },
    ...LAURA_FEW_SHOTS,
    ...history.slice(-30).map((m) => ({ role: m.sender === 'client' ? 'user' : 'assistant', content: m.body })),
  ];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: process.env.AI_MODEL || cfg.model, messages, temperature: 0.8, max_tokens: 300 }),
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
 * Boucle temps réel : toutes les 3 s, repère les conversations actives dont le dernier
 * message vient du client (et date d'au moins 4 s, pour laisser finir une rafale de messages).
 */
export function startAiWorker(db: SupabaseClient, hooks: { onDistress?: (room: { id: string; name: string }, message: string) => Promise<void> } = {}) {
  const inFlight = new Set<string>();
  let running = false;

  async function handleRoom(room: { id: string; name: string }, mode: AiMode): Promise<void> {
    const { data, error } = await db.from('chat_messages').select('id,sender,body,created_at,ai')
      .eq('room_id', room.id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(30);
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
      const reply = await generateReply(history, room.name);
      if (mode === 'draft') {
        await db.from('ai_drafts').upsert({ client_message_id: last.id, room_id: room.id, body: reply.body, provider: reply.provider }, { onConflict: 'client_message_id', ignoreDuplicates: true });
      } else {
        const { error: sendError } = await db.rpc('chat_ai_send', { p_room: room.id, p_body: reply.body, p_request: replyRequestId(last.id) });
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
      const { data } = await db.from('chat_rooms').select('id,name').eq('state', 'active').eq('ai_paused', false);
      await Promise.all((data ?? []).map((room) => handleRoom(room, mode)));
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
