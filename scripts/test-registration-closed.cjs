const assert = require('node:assert/strict');
const { scryptSync } = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const { installAccount } = require('../dist/account');

async function run() {
  const savedSecret = process.env.ACCOUNT_SESSION_SECRET;
  process.env.ACCOUNT_SESSION_SECRET = 'registration-test-session-secret';
  const salt = Buffer.alloc(16, 7);
  const password = 'Existing password 123';
  const user = { id: '11111111-1111-4111-8111-111111111111', name: 'Existing', email: 'existing@example.test', balance_seconds: 578,
    password_hash: `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 64).toString('hex')}`,
    marketing_opt_in: false, created_at: '2026-11-01T10:00:00Z' };
  let databaseReads = 0, mailCalls = 0;
  const db = { from(table) {
    assert.equal(table, 'users');
    let email;
    const query = { select() { return query; }, eq(column, value) { assert.equal(column, 'email'); email = value; return query; },
      async maybeSingle() { databaseReads++; return { data: email === user.email ? user : null }; } };
    // Toute tentative d’insert/update échoue : ces tests n’écrivent dans aucune base.
    return query;
  } };
  const app = express(); app.use(express.json());
  const account = installAccount({ db, stripe: {}, resend: { emails: { send() { mailCalls++; throw new Error('No mail expected'); } } },
    appUrl: 'http://example.test', emailFrom: 'test@example.test', secure: false });
  app.use('/api/account', account.router);
  const server = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
  const url = `http://127.0.0.1:${server.address().port}/api/account`;
  const post = (route, body, extraHeaders = {}) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...extraHeaders }, body: JSON.stringify(body) });
  try {
    for (const body of [{ email: 'new@example.test', name: 'New', password, cgv: true }, { email: user.email, name: user.name, password, cgv: true }, {}]) {
      const response = await post('/register', body);
      assert.equal(response.status, 403, 'Every registration request is refused');
      assert.match((await response.json()).error, /inscriptions.*fermées/);
      assert.equal(response.headers.get('set-cookie'), null, 'Refusal does not create a session');
    }
    assert.equal(databaseReads, 0, 'Closed registration does not access the database');
    assert.equal(mailCalls, 0, 'Closed registration sends no email');
    const login = await post('/login', { email: user.email, password });
    assert.equal(login.status, 200, 'Existing users can still log in');
    const loggedIn = await login.json();
    assert.equal(loggedIn.user.id, user.id);
    assert.equal(loggedIn.user.balance_seconds, 578);
    assert.equal(loggedIn.user.password_hash, undefined);
    const cookie = login.headers.get('set-cookie');
    assert.match(cookie, /aura_user=/);
    const authenticatedRegister = await post('/register', { email: 'second@example.test', name: 'Second', password, cgv: true }, { Cookie: cookie.split(';')[0] });
    assert.equal(authenticatedRegister.status, 403, 'Being logged in grants no registration exception');
    const forgot = await post('/forgot', { email: 'missing@example.test' });
    assert.equal(forgot.status, 200, 'Password recovery remains available');
    await testLegacyLinks();
    console.log('Registration closure: direct requests, empty payload, existing address and logged-in request blocked; existing login and recovery preserved.');
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (savedSecret === undefined) delete process.env.ACCOUNT_SESSION_SECRET; else process.env.ACCOUNT_SESSION_SECRET = savedSecret;
  }
}

async function testLegacyLinks() {
  const html = fs.readFileSync('public/compte.html', 'utf8');
  const source = fs.readFileSync('public/compte.js', 'utf8');
  for (const search of ['?inscription&suite=chat', '?offre=minutes_5']) {
    const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([,id]) => [id, {
      hidden: false, textContent: '', handlers: {}, addEventListener(event, handler) { this.handlers[event] = handler; },
    }]));
    for (const tag of html.matchAll(/<[^>]+id="([^"]+)"[^>]*>/g)) if (tag[0].includes(' hidden')) elements[tag[1]].hidden = true;
    const calls = [], storage = new Map();
    const context = {
      document: { querySelector(selector) { const el = elements[selector.slice(1)]; assert.ok(el, 'Unknown selector: ' + selector); return el; }, querySelectorAll: () => [], addEventListener() {} },
      location: { search }, history: { replaceState() {} },
      sessionStorage: { getItem: key => storage.get(key) || null, setItem: (key,value) => storage.set(key,value), removeItem: key => storage.delete(key) },
      URLSearchParams, setTimeout() {}, clearTimeout() {},
      fetch: async url => { calls.push(url); return { ok: true, json: async () => ({ user: null, packages: [{ id: 'minutes_5', kind: 'minutes', minutes: 5, price_cents: 400 }] }) }; },
    };
    vm.runInNewContext(source, context);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    assert.equal(elements.loading.hidden, true, 'Account page initializes without a removed-element error');
    assert.equal(elements.auth.hidden, false);
    assert.equal(elements.loginForm.hidden, false, 'Old registration and purchase links now show login');
    assert.equal(elements.forgotForm.hidden, true);
    assert.equal(elements.registrationClosed.hidden, false);
    assert.equal(elements.registerForm, undefined, 'No registration form is offered');
    assert.ok(calls.every(url => !url.includes('/register')));
    elements.showForgot.handlers.click();
    assert.equal(elements.forgotForm.hidden, false, 'Password recovery can still be opened');
    elements.backToLogin.handlers.click();
    assert.equal(elements.loginForm.hidden, false);
  }
}
const result = run();
module.exports = result;
if (require.main === module) result.catch(error => { console.error(error); process.exitCode = 1; });
