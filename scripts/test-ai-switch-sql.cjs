// Test-only PostgreSQL engine: npm install --prefix output/pg-switch-test --no-save --ignore-scripts --package-lock=false @electric-sql/pglite
const { PGlite } = require('../output/pg-switch-test/node_modules/@electric-sql/pglite');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE chat_presence(id boolean PRIMARY KEY, available boolean);
      INSERT INTO chat_presence VALUES(true,true);
      CREATE TABLE users(id uuid PRIMARY KEY,balance_seconds integer);
      CREATE TABLE chat_rooms(id uuid PRIMARY KEY,state text,ai_paused boolean DEFAULT false,
        user_id uuid,remaining_seconds integer DEFAULT 300,client_seen timestamptz DEFAULT now(),
        settled_at timestamptz,admin_seen timestamptz,segment_seconds integer,ended_at timestamptz);
      CREATE TABLE chat_messages(room_id uuid,request_id uuid,body text,ai boolean DEFAULT false);
      CREATE FUNCTION chat_action(p_room uuid,p_actor text,p_action text,p_body text DEFAULT NULL,p_request uuid DEFAULT NULL)
      RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
        IF p_action='send' THEN INSERT INTO chat_messages VALUES(p_room,p_request,p_body,false); END IF;
        IF p_action='stop' THEN UPDATE chat_rooms SET state='paused' WHERE id=p_room; END IF;
        RETURN '{}'::jsonb;
      END $$;
      INSERT INTO chat_rooms(id,state) VALUES('11111111-1111-4111-8111-111111111111','active');
    `);
    await db.exec(fs.readFileSync('migrations/20261130_manual_takeover.sql', 'utf8'));
    const migration = fs.readFileSync('migrations/20261207_chat_ai_switch.sql', 'utf8');
    await db.exec(migration);
    const value = async sql => (await db.query(sql)).rows[0];
    const id = "'11111111-1111-4111-8111-111111111111'";
    const send = async generation => (await value(`SELECT chat_ai_send_guarded(${id},'draft','22222222-2222-4222-8222-222222222222',${generation}) AS result`)).result.sent;
    assert.equal(await send(0), true);
    await db.exec('SELECT chat_ai_global_control(false)');
    assert.equal(await send(0), false);
    assert.deepEqual(await value('SELECT available,ai_enabled FROM chat_presence'), { available: true, ai_enabled: false });
    assert.deepEqual(await value('SELECT state,ai_paused,ai_generation FROM chat_rooms'), { state: 'active', ai_paused: true, ai_generation: 1 });
    assert.equal((await value(`SELECT chat_ai_stop_guarded(${id},0) AS result`)).result.stopped, false);
    assert.equal((await value(`SELECT chat_ai_heartbeat_guarded(${id},0) AS result`)).result.skipped, true, 'An old heartbeat cannot affect the human consultation');
    await assert.rejects(db.exec(`SELECT chat_ai_start(${id})`), /éteint/);
    await assert.rejects(db.exec(`SELECT chat_ai_control(${id},false)`), /éteint/);
    await db.exec(migration);
    assert.equal((await value('SELECT ai_enabled FROM chat_presence')).ai_enabled, false, 'Rerunning migration preserves OFF');
    await db.exec('SELECT chat_ai_global_control(true)');
    assert.equal((await value('SELECT ai_paused FROM chat_rooms')).ai_paused, true, 'ON preserves Aura takeover');
    await db.exec(`SELECT chat_ai_control(${id},false)`);
    assert.equal(await send(0), false, 'Old remote generation stays invalid after OFF/ON and explicit resume');
    assert.equal(await send(2), true);
    await db.exec('SELECT chat_ai_global_control(false)');
    await db.exec(`SELECT chat_human_send(${id},'Aura replies','33333333-3333-4333-8333-333333333333')`);
    assert.equal((await value("SELECT count(*)::int AS n FROM chat_messages WHERE body='Aura replies' AND NOT ai")).n, 1, 'Manual replies still work while OFF');
    assert.equal((await value("SELECT has_function_privilege('anon','chat_ai_global_control(boolean)','EXECUTE') AS allowed")).allowed, false);
    console.log('PostgreSQL: migration rerun, OFF/ON, obsolete replies, human ownership, manual sends and permissions passed.');
  } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
