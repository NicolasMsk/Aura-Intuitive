// Inscription ouverte : un nouveau compte se crée ; les consultations OFFERTES à son adresse l'attendent dans son espace,
// rien d'autre (consultations payées ou passées d'autres personnes / sans preuve d'adresse) n'est rattaché.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
process.env.ACCOUNT_SESSION_SECRET = 'registration-test-secret';
const { installAccount } = require('../dist/account');

function fakeDb(state) {
  return { from(table) {
    const filters = []; let patch = null, inserted = null;
    const like = (pattern) => new RegExp('^' + pattern.replace(/\\_/g, '\u0000').replace(/[.*+?^${}()|[\]]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.').replace(/\u0000/g, '_') + '$');
    const unescape = (s) => s.replace(/\\([\\%_])/g, '$1').toLowerCase();
    const match = () => (state[table] ||= []).filter((r) => filters.every((f) => f(r)));
    const q = {
      select() { return q; }, order() { return q; }, limit() { return q; },
      eq(k, v) { filters.push((r) => r[k] === v); return q; },
      is(k, v) { filters.push((r) => (r[k] ?? null) === v); return q; },
      like(k, v) { const re = like(v); filters.push((r) => re.test(String(r[k] ?? ''))); return q; },
      ilike(k, v) { filters.push((r) => String(r[k] ?? '').toLowerCase() === unescape(v)); return q; },
      update(p) { patch = p; return q; },
      insert(row) {
        if (table === 'users' && state.users.some((u) => u.email === row.email)) { inserted = { error: { code: '23505', message: 'duplicate' } }; return q; }
        const r = { id: '22222222-2222-4222-8222-22222222222' + state.users.length, balance_seconds: 0, created_at: new Date().toISOString(), ...row };
        state[table].push(r); inserted = { data: r, error: null }; return q;
      },
      async single() { return inserted || { data: match()[0] || null, error: null }; },
      async maybeSingle() { return { data: match()[0] || null, error: null }; },
      then(resolve, reject) {
        const rows = match();
        if (patch) rows.forEach((r) => Object.assign(r, patch));
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return q;
  } };
}

test('anyone can register; only gifts offered to that address join the new account', async () => {
  const state = { users: [], consultations: [
    { id: 'g1', status: 'paid', amount: 0, service: 'Consultation Ressenti', customer_email: 'jessica@x.test', stripe_session_id: 'cadeau_aaa', user_id: null },
    { id: 'g2', status: 'paid', amount: 0, service: 'Consultation Ressenti', customer_email: 'JESSICA@x.test', stripe_session_id: 'cadeau_bbb', user_id: null },
    { id: 'old', status: 'answered', amount: 10, service: 'Consultation Ressenti', email: 'jessica@x.test', stripe_session_id: 'cs_live_old', response: 'Réponse privée', user_id: null },
    { id: 'bought', status: 'paid', amount: 1, service: 'Réponse Oui / Non', customer_email: 'jessica@x.test', stripe_session_id: 'cs_live_paid', user_id: null },
    { id: 'usedgift', status: 'submitted', amount: 0, customer_email: 'jessica@x.test', stripe_session_id: 'cadeau_used', user_id: null },
    { id: 'lookalike', status: 'paid', amount: 0, customer_email: 'jessica@x.test', stripe_session_id: 'cadeauXfake', user_id: null },
    { id: 'other', status: 'paid', amount: 0, customer_email: 'sandra@x.test', stripe_session_id: 'cadeau_ccc', user_id: null },
  ] };
  const mails = [];
  const account = installAccount({ db: fakeDb(state), stripe: {}, resend: { emails: { send: async (m) => { mails.push(m); return { data: { id: 'm' }, error: null }; } } },
    appUrl: 'https://aura.test', emailFrom: 'a@aura.test', secure: false });
  const app = express(); app.use(express.json()); app.use('/api/account', account.router);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/account/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const res = await post({ email: ' Jessica@X.test ', name: 'Jessica', password: 'un mot de passe', cgv: true });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.gifts, 2);
    assert.match(res.headers.get('set-cookie') || '', /aura_user=/, 'Registered and logged in');
    const uid = data.user.id;
    const owned = state.consultations.filter((c) => c.user_id === uid).map((c) => c.id).sort();
    assert.deepEqual(owned, ['g1', 'g2'], 'Only her unused gifts; never past answers, Stripe purchases, look-alikes or another address');
    assert.match(mails[0].html, /2 consultations offertes vous attendent/);
    // A second account on the same address is refused; a newcomer without gifts registers normally.
    assert.equal((await post({ email: 'jessica@x.test', name: 'J', password: 'un mot de passe', cgv: true })).status, 409);
    const plain = await post({ email: 'new@x.test', name: 'Nouvelle', password: 'un mot de passe', cgv: true });
    assert.equal(plain.status, 200); assert.equal((await plain.json()).gifts, 0);
    assert.doesNotMatch(mails[1].html, /offerte/);
    for (const bad of [{ email: 'x', name: 'A', password: 'un mot de passe', cgv: true }, { email: 'a@b.test', name: 'A', password: 'court', cgv: true }, { email: 'a@b.test', name: 'A', password: 'un mot de passe' }])
      assert.equal((await post(bad)).status, 400);
  } finally { await new Promise((r) => server.close(r)); }
});

test('welcome offer: +3 minutes on the first chat purchase only, and the gift popup only for that payment', async () => {
  const state = { users: [], consultations: [], transactions: [], packages: [], chat_rooms: [] };
  const account = installAccount({ db: fakeDb(state), stripe: {}, resend: { emails: { send: async () => ({ data: { id: 'm' }, error: null }) } },
    appUrl: 'https://aura.test', emailFrom: 'a@aura.test', secure: false });
  const app = express(); app.use(express.json()); app.use('/api/account', account.router);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/account`;
  try {
    const reg = await fetch(base + '/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'lea@x.test', name: 'Léa', password: 'un mot de passe', cgv: true }) });
    const cookie = (reg.headers.get('set-cookie') || '').split(';')[0];
    const uid = (await reg.json()).user.id;
    const me = async () => (await (await fetch(base + '/me', { headers: { cookie } })).json()).welcome_offer;
    assert.equal(await me(), true, 'New account: welcome offer');
    state.transactions.push({ id: 't0', user_id: uid, kind: 'purchase', package_id: 'oneshot_ressenti', amount_cents: 800, stripe_session_id: 'cs_ressenti' });
    assert.equal(await me(), true, 'A Ressenti purchase does not use up the chat welcome offer');
    assert.equal(await account.welcomeFor(uid, 'cs_ressenti'), false, 'No gift popup before any gift');
    state.transactions.push({ id: 't1', user_id: uid, kind: 'purchase', package_id: 'minutes_12', amount_cents: 2000, stripe_session_id: 'cs_first' });
    state.transactions.push({ id: 'g', user_id: uid, kind: 'adjustment', seconds_delta: 180, stripe_session_id: 'bienvenue:' + uid });
    assert.equal(await me(), false, 'Gone after the first chat purchase');
    assert.equal(await account.welcomeFor(uid, 'cs_first'), true, 'Gift popup for the first chat payment');
    state.transactions.push({ id: 't2', user_id: uid, kind: 'purchase', package_id: 'minutes_12', amount_cents: 2000, stripe_session_id: 'cs_second' });
    assert.equal(await account.welcomeFor(uid, 'cs_second'), false, 'No gift popup on later payments');
  } finally { await new Promise((r) => server.close(r)); }
});

test('Christmas offer: 10 chat minutes on every new account while the offer runs', async () => {
  const state = { users: [], consultations: [], transactions: [] };
  const mails = [];
  const account = installAccount({ db: fakeDb(state), stripe: {}, resend: { emails: { send: async (m) => { mails.push(m); return { data: { id: 'm' }, error: null }; } } },
    appUrl: 'https://aura.test', emailFrom: 'a@aura.test', secure: false });
  const app = express(); app.use(express.json()); app.use('/api/account', account.router);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/account/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const prev = process.env.CHRISTMAS_GIFT_UNTIL;
  try {
    process.env.CHRISTMAS_GIFT_UNTIL = new Date(Date.now() + 86400000).toISOString();
    const res = await post({ email: 'noel@x.test', name: 'Noëlle', password: 'un mot de passe', cgv: true });
    const data = await res.json();
    assert.equal(data.christmas_minutes, 10);
    const u = state.users.find((x) => x.email === 'noel@x.test');
    assert.equal(u.balance_seconds, 600);
    assert.deepEqual(state.transactions.map((t) => [t.kind, t.seconds_delta, t.stripe_session_id]), [['adjustment', 600, 'noel2026:' + u.id]]);
    assert.match(mails[0].html, /Offre spéciale Noël : 10 minutes de tchat/);
    process.env.CHRISTMAS_GIFT_UNTIL = new Date(Date.now() - 1000).toISOString();
    const late = await (await post({ email: 'tard@x.test', name: 'Tard', password: 'un mot de passe', cgv: true })).json();
    assert.equal(late.christmas_minutes, 0, 'After the offer ends: nothing');
    assert.equal(state.users.find((x) => x.email === 'tard@x.test').balance_seconds, 0);
  } finally { if (prev === undefined) delete process.env.CHRISTMAS_GIFT_UNTIL; else process.env.CHRISTMAS_GIFT_UNTIL = prev; await new Promise((r) => server.close(r)); }
});
