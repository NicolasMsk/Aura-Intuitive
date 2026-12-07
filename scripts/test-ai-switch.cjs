const assert = require('node:assert/strict');
const express = require('express');
const { installChat } = require('../dist/chat');

(async () => {
  process.env.CHAT_ENABLED = 'true';
  process.env.AI_MODE = 'auto';
  let enabled = true, fail = false, calls = 0;
  const db = {
    from(table) {
      assert.equal(table, 'chat_presence');
      const q = { select() { return q; }, eq() { return q; }, async single() {
        return fail ? { error: { message: 'not migrated' } } : { data: { ai_enabled: enabled } };
      } }; return q;
    },
    async rpc(name, args) {
      assert.equal(name, 'chat_ai_global_control'); calls++;
      if (fail) return { error: { message: 'private database error' } };
      enabled = args.p_enabled; return { data: { enabled } };
    },
  };
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.session = { admin: req.headers['x-test-admin'] === 'yes' }; next(); });
  app.use('/api/chat', installChat(db, {}, 'https://aura.test').router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/chat/admin/ai-status`;
  const headers = { 'x-test-admin': 'yes', 'Content-Type': 'application/json' };
  const post = (body, extra = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await post({ enabled: false }, { 'x-test-admin': 'no' })).status, 401);
    assert.equal((await post({ enabled: false }, { Origin: 'https://other.test' })).status, 403);
    assert.equal((await post({ enabled: 'false' })).status, 400);
    assert.equal(calls, 0);
    const state = await fetch(url, { headers });
    assert.match(state.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await state.json(), { enabled: true, configured: true, mode: 'auto' });
    assert.equal((await post({ enabled: false })).status, 200);
    assert.equal(enabled, false);
    assert.equal((await (await fetch(url, { headers })).json()).enabled, false, 'Durable state is read back');
    process.env.AI_MODE = 'off';
    assert.equal((await post({ enabled: true })).status, 409);
    assert.equal(enabled, false);
    fail = true;
    assert.equal((await fetch(url, { headers })).status, 503);
    const failure = await post({ enabled: false });
    assert.equal(failure.status, 503);
    assert.doesNotMatch(JSON.stringify(await failure.json()), /private database error/);
    console.log('Global AI switch API: auth, origin, validation, durable status, server configuration and failures passed.');
  } finally { await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
