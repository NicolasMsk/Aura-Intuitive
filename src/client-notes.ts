/* Notes d'Aura par cliente (compte) et résumé de la dernière conversation.
   À la fin de chaque chat, Grok résume l'échange ; Aura écrit ses propres notes dans sa console.
   Table chat_client_notes (migration 20261220) : sans elle, la fonction reste simplement cachée. */
import type { SupabaseClient } from '@supabase/supabase-js';

export type ClientNotes = { notes: string; summary: string; summary_at: string | null };
type Msg = { sender: 'client' | 'laura'; body: string; created_at: string };
export type Summarize = (history: Msg[], name: string, previous: string) => Promise<string>;

const MISSING = /chat_client_notes|relation|schema cache|does not exist/i;
// Table absente : on revérifie toutes les 5 minutes (la migration peut être lancée après le déploiement).
let missingUntil = 0;
const tableMissing = () => Date.now() < missingUntil;
const markMissing = () => { missingUntil = Date.now() + 5 * 60000; };

/** Notes d'une cliente ; null si la table n'existe pas encore (la console masque alors le panneau). */
export async function readNotes(db: SupabaseClient, userId: string | null | undefined): Promise<ClientNotes | null> {
  if (!userId || tableMissing()) return null;
  try {
    const { data, error } = await db.from('chat_client_notes').select('notes,summary,summary_at').eq('user_id', userId).maybeSingle();
    if (error) { if (MISSING.test(error.message)) markMissing(); return null; }
    return { notes: data?.notes ?? '', summary: data?.summary ?? '', summary_at: data?.summary_at ?? null };
  } catch { return null; }
}

export async function saveNotes(db: SupabaseClient, userId: string, notes: string): Promise<void> {
  const { error } = await db.from('chat_client_notes').upsert({ user_id: userId, notes, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
  if (error) { if (MISSING.test(error.message)) markMissing(); throw new Error(error.message); }
}

/** Texte ajouté au contexte de Grok : ce qu'Aura sait déjà de la personne. */
export function notesContext(n: ClientNotes | null): string {
  if (!n) return '';
  const parts: string[] = [];
  if (n.notes.trim()) parts.push('[Notes d’Aura sur cette personne]\n' + n.notes.trim());
  if (n.summary.trim()) parts.push('[Résumé de la dernière conversation]\n' + n.summary.trim());
  return parts.join('\n\n');
}

/** Résume les conversations terminées depuis le dernier résumé (une par cliente, la plus récente). */
export async function summarizeEnded(db: SupabaseClient, summarize: Summarize, failed: Map<string, number>, now = Date.now()): Promise<number> {
  if (tableMissing()) return 0;
  const since = new Date(now - 3 * 86400000).toISOString();
  const { data: rooms, error } = await db.from('chat_rooms').select('id,name,user_id,ended_at,used_seconds')
    .eq('state', 'ended').not('user_id', 'is', null).gte('ended_at', since).gte('used_seconds', 60)
    .order('ended_at', { ascending: false }).limit(50);
  if (error || !rooms?.length) return 0;
  const latest = new Map<string, any>();
  for (const r of rooms) if (!latest.has(r.user_id)) latest.set(r.user_id, r);
  let done = 0;
  for (const room of latest.values()) {
    if ((failed.get(room.id) ?? 0) > now) continue;
    const { data: cur, error: e } = await db.from('chat_client_notes').select('summary,summary_room,summary_at').eq('user_id', room.user_id).maybeSingle();
    if (e) { if (MISSING.test(e.message)) markMissing(); return done; }
    if (cur?.summary_room === room.id) continue;
    if (cur?.summary_at && Date.parse(cur.summary_at) >= Date.parse(room.ended_at)) continue;
    const { data: msgs } = await db.from('chat_messages').select('sender,body,created_at').eq('room_id', room.id)
      .order('created_at', { ascending: true }).limit(300);
    const history = (msgs ?? []).filter((m: any) => !/^\[\[[a-z-]+:\d+\]\]$/.test(m.body)) as Msg[];
    if (!history.some((m) => m.sender === 'client')) continue;
    try {
      const summary = (await summarize(history, room.name, cur?.summary ?? '')).trim();
      if (!summary) throw new Error('résumé vide');
      const { error: up } = await db.from('chat_client_notes').upsert({ user_id: room.user_id, summary, summary_room: room.id,
        summary_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() }, { onConflict: 'user_id' });
      if (up) throw new Error(up.message);
      done += 1;
    } catch (err: any) {
      console.error('Résumé de conversation :', err?.message ?? err);
      failed.set(room.id, now + 10 * 60000); // nouvel essai dans 10 minutes
    }
  }
  return done;
}

export function startNotesWorker(db: SupabaseClient, summarize: Summarize, everyMs = 60000) {
  const failed = new Map<string, number>();
  let running = false;
  const tick = async () => {
    if (running) return; running = true;
    try { await summarizeEnded(db, summarize, failed); } catch (e: any) { console.error('Notes :', e?.message ?? e); } finally { running = false; }
  };
  setTimeout(tick, 15000);
  return setInterval(tick, everyMs);
}
