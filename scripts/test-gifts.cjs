// Consultations offertes : création, page personnelle par lien signé, e-mail. Sans réseau ni base réelle.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
process.env.ACCOUNT_SESSION_SECRET = 'test-secret';
const { installAccount } = require('../dist/account');

function fakeDb(state) {
  return { from(table) {
    let rows = () => state[table] || [], filters = [];
    const unescape = (s) => s.replace(/\\([\\%_])/g, '$1').toLowerCase();
    const q = {
      select() { return q; }, order() { return q; }, limit() { return q; },
      eq(k, v) { filters.push((r) => r[k] === v); return q; },
      is(k, v) { filters.push((r) => (r[k] ?? null) === v); return q; },
      ilike(k, v) { filters.push((r) => String(r[k] ?? '').toLowerCase() === unescape(v)); return q; },
      async maybeSingle() { return { data: rows().filter((r) => filters.every((f) => f(r)))[0] || null, error: null }; },
      async insert(list) { (state[table] ||= []).push(...list.map((r, i) => ({ id: table + (state[table].length + i), created_at: new Date().toISOString(), ...r }))); return { data: null, error: null }; },
      then(resolve, reject) { return Promise.resolve({ data: rows().filter((r) => filters.every((f) => f(r))), error: null }).then(resolve, reject); },
    };
    return q;
  } };
}
function setup(state = {}) {
  const sent = [];
  const resend = { emails: { send: async (m) => { sent.push(m); return { data: { id: 'x' }, error: null }; } } };
  const account = installAccount({ db: fakeDb(state), stripe: {}, resend, appUrl: 'https://aura.test', emailFrom: 'Aura <a@aura.test>', secure: false });
  return { account, state, sent };
}

test('gifts wait for her question: status paid, free, unguessable link, attached to her account when she has one', async () => {
  const { account, state } = setup({ users: [{ id: 'u1', email: 'has@account.test' }], consultations: [] });
  const r = await account.createGifts('  Jessica@Example.TEST ', 'Consultation Ressenti', 2);
  assert.equal(r.created, 2);
  assert.match(r.url, /^https:\/\/aura\.test\/mes-consultations\?t=/);
  const gifts = state.consultations;
  assert.equal(gifts.length, 2);
  for (const g of gifts) {
    assert.equal(g.status, 'paid'); assert.equal(g.amount, 0); assert.equal(g.service, 'Consultation Ressenti');
    assert.equal(g.customer_email, 'jessica@example.test'); assert.equal(g.user_id, null);
    assert.match(g.stripe_session_id, /^cadeau_[\w-]{24}$/);
  }
  assert.notEqual(gifts[0].stripe_session_id, gifts[1].stripe_session_id);
  await account.createGifts('has@account.test', 'Réponse Oui / Non', 1);
  assert.equal(state.consultations[2].user_id, 'u1');
  for (const [email, service, n] of [['pas-une-adresse', 'Consultation Ressenti', 1], ['a@b.test', 'Chat', 1], ['a@b.test', 'Consultation Ressenti', 0], ['a@b.test', 'Consultation Ressenti', 6]])
    await assert.rejects(account.createGifts(email, service, n), (e) => e.status === 400);
});

test('her personal page lists what she can still use; a tampered or foreign link shows nothing', async () => {
  const { account, state } = setup({ users: [], consultations: [
    { id: 'old', status: 'paid', service: 'Réponse Oui / Non', amount: 1, email: 'sandra@x.test', stripe_session_id: 'cs_live_1', created_at: '2026-09-01T10:00:00Z' },
    { id: 'used', status: 'submitted', service: 'Consultation Ressenti', amount: 0, customer_email: 'sandra@x.test', stripe_session_id: 'cadeau_used', created_at: '2026-12-01T10:00:00Z' },
    { id: 'other', status: 'paid', service: 'Consultation Ressenti', amount: 0, customer_email: 'other@x.test', stripe_session_id: 'cadeau_other', created_at: '2026-12-01T10:00:00Z' },
  ] });
  await account.createGifts('Sandra@x.test', 'Consultation Ressenti', 2);
  const url = new URL(account.walletUrl('sandra@x.test'));
  const app = express(); app.use('/api/account', account.router);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/account/mes-consultations?t=`;
  try {
    const ok = await (await fetch(base + url.searchParams.get('t'))).json();
    assert.equal(ok.available.length, 3, 'Her unused paid consultation + 2 gifts, not the used one nor another client’s');
    assert.deepEqual(ok.available.map((c) => c.gift), [false, true, true]);
    assert.ok(ok.available.every((c) => c.form_url.startsWith('/form?session_id=')));
    const t = url.searchParams.get('t');
    const forged = Buffer.from('other@x.test').toString('base64url') + '.' + t.split('.')[1];
    for (const bad of ['', 'abc', t.slice(0, -1) + (t.endsWith('a') ? 'b' : 'a'), forged, t + '.x'])
      assert.equal((await fetch(base + encodeURIComponent(bad))).status, 400, bad);
  } finally { await new Promise((r) => server.close(r)); }
});

test('gift email: right wording, her page link, name escaped, optional note', async () => {
  const { account, sent } = setup({ users: [], consultations: [] });
  const two = account.giftEmail('<b>Laurie</b>', 'Consultation Ressenti', 2, 'https://aura.test/mes-consultations?t=abc', 'Petit mot\nd’Aura');
  assert.equal(two.subject, 'Aura vous offre 2 consultations ✦');
  assert.match(two.html, /2 Consultations Ressenti<\/strong> \(valeur 10 € chacune\)/);
  assert.match(two.html, /mes-consultations\?t=abc/);
  assert.match(two.html, /&lt;b&gt;Laurie&lt;\/b&gt;/);
  assert.match(two.html, /Petit mot<br>d’Aura/);
  const one = account.giftEmail('Sandra', 'Réponse Oui / Non', 1, 'https://aura.test/x');
  assert.match(one.html, /une <strong>Réponse Oui \/ Non<\/strong> \(valeur 1 €\)/);
  await account.sendGiftEmail('sandra@x.test', 'Sandra', 'Consultation Ressenti', 2);
  assert.equal(sent.length, 1); assert.equal(sent[0].to, 'sandra@x.test'); assert.match(sent[0].html, /mes-consultations\?t=/);
});

test('page scripts are syntactically valid', () => {
  for (const path of ['public/mes-consultations.html', 'public/admin.html']) {
    const html = fs.readFileSync(path, 'utf8');
    for (const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) new vm.Script(m[1], { filename: path });
  }
  new vm.Script(fs.readFileSync('public/compte.js', 'utf8'), { filename: 'compte.js' });
});
