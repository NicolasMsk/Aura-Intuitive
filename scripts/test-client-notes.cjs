/* Notes d'Aura par cliente : résumé de Grok à la fin du chat, une fois par conversation, notes gardées. Base en mémoire. */
const assert = require('node:assert/strict');
const { readNotes, saveNotes, notesContext, summarizeEnded } = require('../dist/client-notes');

function memoryDb(tables, { missing = false } = {}) {
  return {
    tables,
    from(table) {
      const filters = []; let desc = false, max, op = 'select';
      const err = missing && table === 'chat_client_notes' ? { message: 'relation "chat_client_notes" does not exist' } : null;
      const rows = () => (tables[table] || []).filter(r => filters.every(f => f(r)));
      const q = {
        select() { return q; },
        eq(k, v) { filters.push(r => r[k] === v); return q; },
        not(k, _op, _v) { filters.push(r => r[k] !== null && r[k] !== undefined); return q; },
        gte(k, v) { filters.push(r => (typeof v === 'number' ? r[k] >= v : String(r[k]) >= v)); return q; },
        order(_k, o) { if (o?.ascending === false) desc = true; return q; },
        limit(n) { max = n; return q; },
        async maybeSingle() { return err ? { data: null, error: err } : { data: rows()[0] ?? null, error: null }; },
        async upsert(row) {
          if (err) return { error: err };
          const list = tables[table] ||= [];
          const at = list.findIndex(r => r.user_id === row.user_id);
          if (at >= 0) list[at] = { ...list[at], ...row }; else list.push({ notes: '', summary: '', summary_room: null, summary_at: null, ...row });
          return { error: null };
        },
        then(resolve, reject) {
          let out = rows();
          if (table === 'chat_messages') out = [...out].sort((a, b) => a.created_at.localeCompare(b.created_at));
          else if (desc) out = [...out].sort((a, b) => String(b.ended_at).localeCompare(String(a.ended_at)));
          if (max) out = out.slice(0, max);
          return Promise.resolve(err ? { data: null, error: err } : { data: out, error: null }).then(resolve, reject);
        },
      };
      return q;
    },
  };
}
const iso = ms => new Date(ms).toISOString();

(async () => {
  const now = Date.parse('2026-12-20T18:00:00Z');
  const tables = {
    chat_rooms: [
      { id: 'r-old', name: 'Camille', user_id: 'u1', state: 'ended', ended_at: iso(now - 86400000), used_seconds: 400 },
      { id: 'r-new', name: 'Camille', user_id: 'u1', state: 'ended', ended_at: iso(now - 60000), used_seconds: 300 },
      { id: 'r-short', name: 'Inès', user_id: 'u2', state: 'ended', ended_at: iso(now - 60000), used_seconds: 20 },
      { id: 'r-live', name: 'Léa', user_id: 'u3', state: 'active', ended_at: null, used_seconds: 500 },
    ],
    chat_messages: [
      { room_id: 'r-new', sender: 'client', body: 'Bonjour, c’est pour Julien né le 3 mars', created_at: iso(now - 300000) },
      { room_id: 'r-new', sender: 'laura', body: '[[cadeau:120]]', created_at: iso(now - 250000) },
      { room_id: 'r-new', sender: 'laura', body: 'Je ressens un retour d’ici février', created_at: iso(now - 200000) },
    ],
    chat_client_notes: [{ user_id: 'u1', notes: 'Fille : Lou', summary: '- ancien résumé', summary_room: 'r-old', summary_at: iso(now - 86000000) }],
  };
  const db = memoryDb(tables);
  const seen = [];
  const summarize = async (history, name, previous) => { seen.push({ history, name, previous }); return '- Julien (3 mars), retour vu pour février'; };
  const failed = new Map();

  assert.equal(await summarizeEnded(db, summarize, failed, now), 1, 'Seule la dernière conversation terminée de Camille est résumée');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].name, 'Camille');
  assert.equal(seen[0].previous, '- ancien résumé', 'Grok reçoit le résumé précédent pour le contexte');
  assert.ok(!seen[0].history.some(m => m.body.startsWith('[[')), 'La pastille cadeau n’entre pas dans le résumé');
  const n = tables.chat_client_notes[0];
  assert.equal(n.summary, '- Julien (3 mars), retour vu pour février');
  assert.equal(n.summary_room, 'r-new');
  assert.equal(n.notes, 'Fille : Lou', 'Les notes d’Aura ne sont jamais écrasées par le résumé');

  assert.equal(await summarizeEnded(db, summarize, failed, now + 60000), 0, 'Pas de second résumé pour la même conversation');
  assert.equal(seen.length, 1);

  // Échec de Grok : nouvel essai seulement 10 minutes plus tard.
  tables.chat_rooms.push({ id: 'r-other', name: 'Maya', user_id: 'u4', state: 'ended', ended_at: iso(now), used_seconds: 200 });
  tables.chat_messages.push({ room_id: 'r-other', sender: 'client', body: 'Coucou', created_at: iso(now - 1000) });
  let calls = 0; const boom = async () => { calls += 1; throw new Error('xai down'); };
  const errLog = console.error; console.error = () => {};
  await summarizeEnded(db, boom, failed, now + 1000);
  await summarizeEnded(db, boom, failed, now + 120000);
  assert.equal(calls, 1, 'Pas de nouvel appel pendant 10 minutes après un échec');
  await summarizeEnded(db, boom, failed, now + 11 * 60000);
  assert.equal(calls, 2);
  console.error = errLog;

  // Notes d'Aura : lecture, écriture, contexte donné à Grok.
  assert.deepEqual(await readNotes(db, 'u1'), { notes: 'Fille : Lou', summary: '- Julien (3 mars), retour vu pour février', summary_at: n.summary_at });
  await saveNotes(db, 'u5', 'Aime les cartes');
  assert.equal((await readNotes(db, 'u5')).notes, 'Aime les cartes');
  assert.equal(await readNotes(db, null), null, 'Sans compte : pas de notes');
  const ctx = notesContext(await readNotes(db, 'u1'));
  assert.ok(ctx.includes('Fille : Lou') && ctx.includes('retour vu pour février'));
  assert.equal(notesContext(null), '');

  // Migration pas encore lancée : la fonction reste cachée, sans erreur.
  const fresh = require('node:module').createRequire(__filename);
  delete fresh.cache[fresh.resolve('../dist/client-notes')];
  const again = fresh('../dist/client-notes');
  assert.equal(await again.readNotes(memoryDb(tables, { missing: true }), 'u1'), null);
  assert.equal(await again.summarizeEnded(memoryDb(tables, { missing: true }), summarize, new Map(), now), 0);

  console.log('Client notes: Grok summary once per ended chat, notes kept, retry after failure, hidden without migration.');
})().catch(e => { console.error(e); process.exit(1); });
