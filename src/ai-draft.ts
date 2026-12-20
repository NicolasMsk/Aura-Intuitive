import type { SupabaseClient } from '@supabase/supabase-js';
import { DRAFT_DISMISSED, DRAFT_FAILED, DRAFT_SENT, GIFT_RE, humanize, nextPartDelayMs, requestIdFor, splitParts } from './ai';
import { stripPeriods } from './ai-brain';
import { typingRooms } from './ai-control';

/**
 * Propositions de Grok dans la console d'Aura (AI_MODE=draft) : Grok prépare une réponse à chaque message
 * de la cliente ; la personne qui tient la console l'envoie, la modifie ou la supprime. Rien ne part sans elle.
 */
type Msg = { id: string; sender: string; body: string };
export type DraftView =
  | { state: 'pending'; client_message_id: string }
  | { state: 'failed'; client_message_id: string }
  | { state: 'ready'; client_message_id: string; parts: string[]; provider: string };
export class DraftError extends Error { constructor(message: string, readonly status = 409) { super(message); } }

/** Les bulles telles qu'elles partiront (3 au plus), comme pour une réponse automatique. */
export const draftParts = (body: string) => humanize(splitParts(body)).map(stripPeriods).filter(Boolean);

/** Ce que la console affiche pour le dernier message de la cliente. Rien quand Aura a déjà répondu. */
export async function draftView(db: SupabaseClient, messages: Msg[], paused: boolean): Promise<DraftView | null> {
  // La pastille « minutes offertes » n'est pas une réponse : la proposition reste affichée.
  const shown = messages.filter((m) => !GIFT_RE.test(m.body));
  const last = shown[shown.length - 1];
  if (paused || last?.sender !== 'client') return null;
  const { data } = await db.from('ai_drafts').select('body,provider').eq('client_message_id', last.id).maybeSingle();
  if (!data) return { state: 'pending', client_message_id: last.id };
  if (data.provider === DRAFT_FAILED) return { state: 'failed', client_message_id: last.id };
  if (data.provider === DRAFT_DISMISSED || data.provider === DRAFT_SENT) return null;
  const parts = draftParts(data.body);
  return parts.length ? { state: 'ready', client_message_id: last.id, parts, provider: data.provider } : { state: 'failed', client_message_id: last.id };
}

/** La proposition ne vaut que pour le dernier message de la cliente, sans réponse d'Aura depuis. */
async function current(db: SupabaseClient, roomId: string, clientMessageId: string): Promise<void> {
  const { data } = await db.from('chat_messages').select('id,sender,body').eq('room_id', roomId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(5);
  const last = ((data ?? []) as Msg[]).find((m) => !GIFT_RE.test(m.body ?? ''));
  if (!last || last.id !== clientMessageId || last.sender !== 'client') {
    throw new DraftError(last?.sender === 'client' ? 'La cliente vient d’écrire : une nouvelle proposition arrive.' : 'Une réponse est déjà partie pour ce message.');
  }
}

const send = async (db: SupabaseClient, roomId: string, body: string, requestId: string) => {
  const { data, error } = await db.rpc('chat_action', { p_room: roomId, p_actor: 'laura', p_action: 'send', p_body: body, p_request: requestId });
  if (error) throw new DraftError('Message non envoyé. Réessayez.', 503);
  return data;
};

/**
 * « Envoyer » : la 1re bulle part tout de suite (la console se met à jour sans attendre), les suivantes
 * suivent avec « Aura écrit… » et un court temps de frappe. Un double clic ne renvoie rien (request_id fixe).
 */
export async function sendDraft(db: SupabaseClient, roomId: string, clientMessageId: string, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<{ rest: Promise<void> }> {
  const { data: draft } = await db.from('ai_drafts').select('body,provider,room_id').eq('client_message_id', clientMessageId).maybeSingle();
  if (!draft || draft.room_id !== roomId || [DRAFT_FAILED, DRAFT_DISMISSED, DRAFT_SENT].includes(draft.provider)) throw new DraftError('Cette proposition n’est plus disponible.');
  await current(db, roomId, clientMessageId);
  const parts = draftParts(draft.body);
  if (!parts.length) throw new DraftError('Cette proposition est vide.');
  const seed = 'draft:' + clientMessageId;
  await send(db, roomId, parts[0]!, requestIdFor(seed + ':0'));
  await db.from('ai_drafts').update({ provider: DRAFT_SENT }).eq('client_message_id', clientMessageId);
  const rest = (async () => {
    try {
      for (let i = 1; i < parts.length; i++) {
        typingRooms.add(roomId);
        await wait(Math.min(2500, nextPartDelayMs(parts[i - 1]!, parts[i]!)));
        await send(db, roomId, parts[i]!, requestIdFor(seed + ':' + i));
      }
    } finally { typingRooms.delete(roomId); }
  })().catch((e) => console.error('Proposition (suite):', e.message));
  return { rest };
}

/** « Supprimer » : la proposition disparaît et Grok ne revient pas sur ce message. */
export async function dismissDraft(db: SupabaseClient, roomId: string, clientMessageId: string): Promise<void> {
  const { error } = await db.from('ai_drafts').upsert({ client_message_id: clientMessageId, room_id: roomId, body: '', provider: DRAFT_DISMISSED }, { onConflict: 'client_message_id' });
  if (error) throw new DraftError('Suppression impossible. Réessayez.', 503);
}

/** « Autre proposition » / « Réessayer » : la ligne est retirée, Grok repropose au prochain passage (< 1 s). */
export async function retryDraft(db: SupabaseClient, roomId: string, clientMessageId: string): Promise<void> {
  await current(db, roomId, clientMessageId);
  const { error } = await db.from('ai_drafts').delete().eq('client_message_id', clientMessageId).eq('room_id', roomId);
  if (error) throw new DraftError('Nouvelle proposition impossible. Réessayez.', 503);
}
