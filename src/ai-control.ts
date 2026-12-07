import type { SupabaseClient } from '@supabase/supabase-js';

export const typingRooms = new Set<string>();
export interface AiTurn { roomId: string; generation: number; controller: AbortController }
const turns = new Map<string, AiTurn>();

/** Durable switch shared by every server process. Missing migration fails closed. */
export async function aiEnabled(db: SupabaseClient): Promise<boolean> {
  const { data, error } = await db.from('chat_presence').select('ai_enabled').eq('id', true).single();
  return !error && data?.ai_enabled === true;
}

export async function setAiEnabled(db: SupabaseClient, enabled: boolean): Promise<void> {
  const { error } = await db.rpc('chat_ai_global_control', { p_enabled: enabled });
  if (error) throw new Error('Impossible de changer le statut de Grok. Réessayez dans un instant.');
  if (!enabled) for (const id of [...turns.keys()]) cancelAiTurn(id);
}

export function cancelAiTurn(roomId: string): void {
  turns.get(roomId)?.controller.abort();
  turns.delete(roomId);
  typingRooms.delete(roomId);
}

export function aiTurn(roomId: string, generation: number): AiTurn {
  const existing = turns.get(roomId);
  if (existing?.generation === generation) return existing;
  if (existing && existing.generation > generation) {
    const stale = { roomId, generation, controller: new AbortController() };
    stale.controller.abort();
    return stale;
  }
  cancelAiTurn(roomId);
  const turn = { roomId, generation, controller: new AbortController() };
  turns.set(roomId, turn);
  return turn;
}

export function clearAiTyping(turn: AiTurn): void {
  if (turns.get(turn.roomId) === turn) typingRooms.delete(turn.roomId);
}

export async function aiTurnCurrent(db: SupabaseClient, turn: AiTurn): Promise<boolean> {
  if (turn.controller.signal.aborted) return false;
  if (!await aiEnabled(db)) return false;
  const { data, error } = await db.from('chat_rooms').select('state,ai_paused,ai_generation').eq('id', turn.roomId).single();
  return !error && !turn.controller.signal.aborted && data?.state === 'active' && !data.ai_paused && data.ai_generation === turn.generation;
}

export async function waitAiTurn(turn: AiTurn, ms: number): Promise<boolean> {
  const signal = turn.controller.signal;
  if (signal.aborted) return false;
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(!signal.aborted); };
    const timer = setTimeout(finish, Math.max(0, ms));
    signal.addEventListener('abort', finish, { once: true });
  });
}

export async function sendAiMessage(db: SupabaseClient, turn: AiTurn, body: string, requestId: string): Promise<boolean> {
  if (turn.controller.signal.aborted) return false;
  const { data, error } = await db.rpc('chat_ai_send_guarded', {
    p_room: turn.roomId, p_body: body, p_request: requestId, p_generation: turn.generation,
  });
  if (error) throw new Error(error.message);
  return data?.sent === true;
}

export async function stopAiChat(db: SupabaseClient, turn: AiTurn): Promise<void> {
  if (turn.controller.signal.aborted) return;
  const { error } = await db.rpc('chat_ai_stop_guarded', { p_room: turn.roomId, p_generation: turn.generation });
  if (error) throw new Error(error.message);
}

export async function setAiPaused(db: SupabaseClient, roomId: string, paused: boolean): Promise<void> {
  const { data, error } = await db.rpc('chat_ai_control', { p_room: roomId, p_paused: paused });
  if (error) throw new Error(error.message);
  const current = turns.get(roomId);
  // Le worker peut déjà avoir démarré la nouvelle génération pendant le retour de la requête.
  if (!current || current.generation < data.ai_generation || (paused && current.generation === data.ai_generation)) cancelAiTurn(roomId);
}
