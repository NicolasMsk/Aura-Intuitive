/* Propositions de Grok (AI_MODE=draft) : génération immédiate, envoi, suppression, nouvelle proposition. Base en mémoire. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const ROOM = 'room-1', C1 = 'c1';
/** Petite base façon PostgREST : tables en mémoire, filtres eq, tri par created_at. */
function memoryDb({ messages, drafts = [], sendFails = false }) {
  const tables = { chat_messages: messages, ai_drafts: drafts, chat_presence: [{ id: true, available: true, heartbeat: new Date().toISOString() }],
    chat_rooms: [{ id: ROOM, name: 'Camille', state: 'active', ai_paused: false, ai_generation: 0, segment_seconds: 0, user_id: null }] };
  const sent = [];
  const db = {
    tables, sent,
    from(table) {
      const filters = []; let op = 'select', patch, desc = false, max;
      const rows = () => tables[table].filter(r => filters.every(([k, v]) => r[k] === v));
      const run = async () => {
        if (op === 'update') { for (const r of rows()) Object.assign(r, patch); return { data: null, error: null }; }
        if (op === 'delete') { tables[table] = tables[table].filter(r => !filters.every(([k, v]) => r[k] === v)); return { data: null, error: null }; }
        let out = rows();
        if (desc) out = [...out].sort((a, b) => b.created_at.localeCompare(a.created_at));
        if (max) out = out.slice(0, max);
        return { data: out, error: null };
      };
      const q = {
        select() { return q; }, eq(k, v) { filters.push([k, v]); return q; }, neq() { return q; }, in() { return q; },
        order(_k, o) { if (o?.ascending === false) desc = true; return q; }, limit(n) { max = n; return q; },
        update(p) { op = 'update'; patch = p; return q; }, delete() { op = 'delete'; return q; },
        async upsert(row, opts = {}) {
          const at = tables[table].findIndex(r => r.client_message_id === row.client_message_id);
          if (at >= 0) { if (!opts.ignoreDuplicates) tables[table][at] = { ...tables[table][at], ...row }; }
          else tables[table].push({ ...row });
          return { data: null, error: null };
        },
        single: async () => ({ data: rows()[0] ?? null }), maybeSingle: async () => ({ data: rows()[0] ?? null }),
        then(resolve, reject) { return run().then(resolve, reject); },
      };
      return q;
    },
    async rpc(name, args) {
      if (name === 'chat_action' && args.p_action === 'send') {
        if (sendFails) return { data: null, error: { message: 'down' } };
        if (!sent.some(s => s.p_request === args.p_request)) {
          sent.push(args);
          tables.chat_messages.push({ id: 'a' + sent.length, room_id: ROOM, sender: 'laura', body: args.p_body, created_at: new Date(Date.now() + sent.length).toISOString() });
        }
        return { data: { ...tables.chat_rooms[0] } };
      }
      if (name === 'chat_action') return { data: { ...tables.chat_rooms[0] } };
      throw new Error('unexpected rpc ' + name);
    },
  };
  return db;
}
const clientMsg = (id, body, ageMs = 0) => ({ id, room_id: ROOM, sender: 'client', body, created_at: new Date(Date.now() - ageMs).toISOString() });

async function draftActions() {
  const { draftView, draftViews, closeOpenDrafts, sendDraft, dismissDraft, retryDraft, DraftError } = require('../dist/ai-draft');
  const { DRAFT_SENT, DRAFT_DISMISSED } = require('../dist/ai');
  const twoParts = 'Je ressens un vrai retour vers vous.\nPatience, ma belle.';

  // Rien en base : Grok prépare.
  let db = memoryDb({ messages: [clientMsg(C1, 'Il va revenir ?', 1000)] });
  assert.deepEqual(await draftView(db, db.tables.chat_messages, false), { state: 'pending', client_message_id: C1 });
  assert.equal(await draftView(db, db.tables.chat_messages, true), null, 'Grok coupé : aucune carte');

  // Proposition prête : envoyée en bulles, la 1re tout de suite, la suite derrière ; un double clic ne renvoie rien.
  db = memoryDb({ messages: [clientMsg(C1, 'Il va revenir ?', 1000)], drafts: [{ client_message_id: C1, room_id: ROOM, body: twoParts, provider: 'grok' }] });
  const view = await draftView(db, db.tables.chat_messages, false);
  assert.equal(view.state, 'ready'); assert.equal(view.parts.length, 2, 'Une bulle par ligne, comme une réponse automatique');
  const waits = []; let release; const gate = new Promise(r => { release = r; });
  const { rest } = await sendDraft(db, ROOM, C1, ms => { waits.push(ms); return gate; });
  assert.equal(db.sent.length, 1, 'La 1re bulle part avant la réponse au clic');
  assert.ok(require('../dist/ai-control').typingRooms.has(ROOM), '« Aura écrit… » pendant la bulle suivante');
  release(); await rest;
  assert.equal(require('../dist/ai-control').typingRooms.has(ROOM), false);
  assert.equal(db.sent.length, 2, 'La 2e bulle suit');
  assert.ok(waits.every(ms => ms <= 2500), 'Les bulles suivantes partent vite');
  assert.equal(db.tables.ai_drafts[0].provider, DRAFT_SENT);
  assert.ok(db.sent.every(s => s.p_actor === 'laura' && s.p_action === 'send'), 'Envoyée au nom d’Aura, comme ses propres messages');
  assert.equal(await draftView(db, db.tables.chat_messages, false), null, 'Aura a répondu : plus de carte');
  await assert.rejects(sendDraft(db, ROOM, C1), DraftError, 'Un second envoi est refusé');
  assert.equal(db.sent.length, 2);

  // La cliente a réécrit : la 1re proposition reste telle quelle, une 2e s'ajoute pour le nouveau message ; Aura choisit.
  db = memoryDb({ messages: [clientMsg(C1, 'Il va revenir ?', 3000), clientMsg('c2', 'Et au travail ?', 0)], drafts: [{ client_message_id: C1, room_id: ROOM, body: twoParts, provider: 'grok' }] });
  let views = await draftViews(db, db.tables.chat_messages, false);
  assert.deepEqual(views.map(v => [v.client_message_id, v.state]), [[C1, 'ready'], ['c2', 'pending']], 'Ancienne proposition gardée, nouvelle en préparation');
  assert.deepEqual(views[0].parts, view.parts, 'La proposition déjà faite ne change pas');
  await sendDraft(db, ROOM, C1, async () => {});
  assert.equal(db.sent[0].p_body, view.parts[0], 'Aura peut envoyer la proposition du message précédent');
  await assert.rejects(retryDraft(db, ROOM, C1), DraftError, '« Autre proposition » seulement pour le dernier message');
  // Aura écrit elle-même : les propositions encore ouvertes disparaissent.
  db.tables.ai_drafts.push({ client_message_id: 'c2', room_id: ROOM, body: 'Pour le travail je vois du mieux', provider: 'grok' });
  await closeOpenDrafts(db, ROOM);
  assert.deepEqual(await draftViews(db, db.tables.chat_messages, false), [], 'Plus de carte après une réponse écrite à la main');

  // Proposition d'une autre conversation : refusée.
  db = memoryDb({ messages: [clientMsg(C1, 'Il va revenir ?', 1000)], drafts: [{ client_message_id: C1, room_id: 'other', body: twoParts, provider: 'grok' }] });
  await assert.rejects(sendDraft(db, ROOM, C1), DraftError);

  // Envoi en panne : erreur claire, la proposition reste disponible.
  db = memoryDb({ messages: [clientMsg(C1, 'Il va revenir ?', 1000)], drafts: [{ client_message_id: C1, room_id: ROOM, body: twoParts, provider: 'grok' }], sendFails: true });
  await assert.rejects(sendDraft(db, ROOM, C1), e => e.status === 503);
  assert.equal(db.tables.ai_drafts[0].provider, 'grok');

  // Supprimer, même pendant la préparation : la carte ne revient pas.
  db = memoryDb({ messages: [clientMsg(C1, 'Il va revenir ?', 1000)] });
  await dismissDraft(db, ROOM, C1);
  assert.equal(db.tables.ai_drafts[0].provider, DRAFT_DISMISSED);
  assert.equal(await draftView(db, db.tables.chat_messages, false), null);

  // Autre proposition / Réessayer : la ligne disparaît, Grok repropose.
  db = memoryDb({ messages: [clientMsg(C1, 'Il va revenir ?', 1000)], drafts: [{ client_message_id: C1, room_id: ROOM, body: '', provider: 'failed' }] });
  assert.equal((await draftView(db, db.tables.chat_messages, false)).state, 'failed');
  await retryDraft(db, ROOM, C1);
  assert.equal(db.tables.ai_drafts.length, 0);
  assert.equal((await draftView(db, db.tables.chat_messages, false)).state, 'pending');
}

/** Le worker en mode proposition : Grok commence dès le message reçu, sans les 4 s d'attente, et n'envoie rien lui-même. */
async function workerDraftsAtOnce() {
  const control = require('../dist/ai-control');
  const localRequire = createRequire(require.resolve('../dist/ai'));
  const db = memoryDb({ messages: [clientMsg(C1, 'Bonjour, il va revenir ?', 200)] });
  const sandbox = { module: { exports: {} },
    require: name => name === './ai-control' ? { ...control, waitAiTurn: async () => true } : localRequire(name),
    process: { env: { AI_MODE: 'draft', AI_PROVIDER: 'mock' } }, console: { log() {}, error: console.error },
    setInterval: (_fn, ms) => { sandbox.interval = ms; return { unref() {} }; }, setTimeout() {}, clearTimeout() {}, AbortController,
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/ai'), 'utf8'), sandbox);
  const worker = sandbox.module.exports.startAiWorker(db);
  assert.ok(sandbox.interval <= 600, 'La boucle passe au moins toutes les 0,6 s en mode proposition');
  await worker.tick();
  for (let i = 0; i < 400 && !db.tables.ai_drafts.length; i++) await new Promise(r => setImmediate(r));
  assert.equal(db.tables.ai_drafts.length, 1, 'Une proposition est prête pour un message de 0,2 s');
  assert.ok(db.tables.ai_drafts[0].body.length > 0);
  assert.equal(db.sent.length, 0, 'Grok n’envoie jamais rien lui-même en mode proposition');
  control.cancelAiTurn(ROOM);
}

// Aura offre des minutes pendant que Grok prépare : la pastille cadeau ne cache pas la proposition, et l'envoi reste possible.
async function giftKeepsDraft() {
  const { draftView, sendDraft } = require('../dist/ai-draft');
  const gift = { id: 'g1', room_id: ROOM, sender: 'laura', body: '[[cadeau:300]]', created_at: new Date().toISOString() };
  const db = memoryDb({ messages: [clientMsg(C1, 'Il va revenir ?', 2000), gift], drafts: [{ client_message_id: C1, room_id: ROOM, body: 'Je ressens un retour', provider: 'grok' }] });
  const view = await draftView(db, db.tables.chat_messages, false);
  assert.equal(view?.state, 'ready', 'La proposition reste affichée après un cadeau');
  await sendDraft(db, ROOM, C1, async () => {});
  assert.equal(db.sent.length, 1, 'Envoi accepté malgré la pastille cadeau');
}

(async () => {
  await draftActions();
  await giftKeepsDraft();
  await workerDraftsAtOnce();
  console.log('Chat drafts: Grok proposals passed (pending, send in bubbles, idempotent, client wrote again keeps the earlier proposal, other room, send failure, dismiss, retry, gift pill keeps the proposal, worker drafts at once without sending).');
})().catch(e => { console.error(e); process.exit(1); });
