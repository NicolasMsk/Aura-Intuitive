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

const closed = (p: string) => p === DRAFT_FAILED || p === DRAFT_DISMISSED || p === DRAFT_SENT;
const lastClientOf = (messages: Msg[]) => [...messages].reverse().find((m) => m.sender === 'client' && !GIFT_RE.test(m.body));

/**
 * Ce que la console affiche : une proposition par message de la cliente encore sans réponse choisie.
 * Une proposition déjà faite ne change jamais ; un nouveau message en ajoute une autre (la plus récente en dernier).
 */
export async function draftViews(db: SupabaseClient, messages: Msg[], paused: boolean): Promise<DraftView[]> {
  if (paused) return [];
  const clients = messages.filter((m) => m.sender === 'client' && !GIFT_RE.test(m.body)).slice(-6);
  const latest = clients[clients.length - 1];
  if (!latest) return [];
  const { data } = await db.from('ai_drafts').select('client_message_id,body,provider').in('client_message_id', clients.map((c) => c.id));
  const byId = new Map(((data ?? []) as Array<{ client_message_id: string; body: string; provider: string }>).map((d) => [d.client_message_id, d]));
  const views: DraftView[] = [];
  for (const c of clients) {
    const d = byId.get(c.id);
    if (!d) { if (c.id === latest.id) views.push({ state: 'pending', client_message_id: c.id }); continue; }
    if (d.provider === DRAFT_FAILED) { if (c.id === latest.id) views.push({ state: 'failed', client_message_id: c.id }); continue; }
    if (closed(d.provider)) continue;
    const parts = draftParts(d.body);
    views.push(parts.length ? { state: 'ready', client_message_id: c.id, parts, provider: d.provider } : { state: 'failed', client_message_id: c.id });
  }
  return views.slice(-3);
}

/** Ancienne vue (une seule carte) : la proposition du dernier message de la cliente. */
export async function draftView(db: SupabaseClient, messages: Msg[], paused: boolean): Promise<DraftView | null> {
  const latest = lastClientOf(messages);
  return (await draftViews(db, messages, paused)).find((v) => v.client_message_id === latest?.id) ?? null;
}

/** Aura a répondu elle-même : les propositions encore ouvertes de ce chat ne servent plus. */
export async function closeOpenDrafts(db: SupabaseClient, roomId: string): Promise<void> {
  const { data: msgs } = await db.from('chat_messages').select('id,sender,body').eq('room_id', roomId).eq('sender', 'client')
    .order('created_at', { ascending: false }).limit(10);
  const ids = ((msgs ?? []) as Msg[]).filter((m) => !GIFT_RE.test(m.body)).map((m) => m.id);
  if (!ids.length) return;
  const { data: rows } = await db.from('ai_drafts').select('client_message_id,provider').in('client_message_id', ids);
  const state = new Map(((rows ?? []) as Array<{ client_message_id: string; provider: string }>).map((r) => [r.client_message_id, r.provider]));
  const open = ids.filter((id) => !closed(state.get(id) ?? ''));
  for (const id of open) await db.from('ai_drafts').upsert({ client_message_id: id, room_id: roomId, body: '', provider: DRAFT_DISMISSED }, { onConflict: 'client_message_id' });
}

/** La proposition appartient bien à ce chat ; « Autre proposition » ne vaut que pour le dernier message de la cliente. */
async function current(db: SupabaseClient, roomId: string, clientMessageId: string, latestOnly: boolean): Promise<void> {
  const { data } = await db.from('chat_messages').select('id,sender,body').eq('room_id', roomId).eq('sender', 'client')
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(10);
  const list = ((data ?? []) as Msg[]).filter((m) => !GIFT_RE.test(m.body ?? ''));
  if (!list.some((m) => m.id === clientMessageId)) throw new DraftError('Cette proposition n’est plus disponible.');
  if (latestOnly && list[0]?.id !== clientMessageId) throw new DraftError('La cliente a écrit depuis : une nouvelle proposition arrive.');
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
  await current(db, roomId, clientMessageId, false);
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
  await current(db, roomId, clientMessageId, true);
  const { error } = await db.from('ai_drafts').delete().eq('client_message_id', clientMessageId).eq('room_id', roomId);
  if (error) throw new DraftError('Nouvelle proposition impossible. Réessayez.', 503);
}
