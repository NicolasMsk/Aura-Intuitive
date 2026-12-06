// AI_PROVIDER mal écrit (« Grok », espaces, guillemets) ne fait plus passer Aura en réponses de test,
// et l'onglet Laura de /persona ne relaie que les routes persona vers la page de contrôle du bot Voyance Tchat.
const assert = require('node:assert/strict');
const express = require('express');
const { aiConfig } = require('../dist/ai');
const { personaRouter } = require('../dist/persona-admin');

async function run() {
  const saved = { p: process.env.AI_PROVIDER, u: process.env.LAURA_CONTROL_URL };
  for (const [raw, want] of [['grok', 'grok'], ['Grok', 'grok'], [' grok ', 'grok'], ['"grok"', 'grok'], ['xai', 'grok'], ["'openai'", 'openai'], ['OpenAI', 'openai'], ['grock', 'mock'], ['', 'mock']]) {
    process.env.AI_PROVIDER = raw;
    assert.equal(aiConfig().provider, want, raw);
  }

  // Faux serveur de Laura : on vérifie ce que le relais lui envoie. Le relais exige https ; on teste donc ici les refus et l'absence de lien.
  const app = express();
  app.use('/p', personaRouter((_q, _r, next) => next()));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/p/laura`;
  try {
    delete process.env.LAURA_CONTROL_URL;
    let r = await fetch(base);
    assert.equal(r.status, 503);
    assert.match((await r.json()).error, /n'existe pas/);
    process.env.LAURA_CONTROL_URL = 'sslip.io/court';
    r = await fetch(base);
    assert.equal(r.status, 503);
    assert.match((await r.json()).error, /mal écrite/);
    // Copier-coller imparfait accepté (guillemets, nom recopié, barre finale) : la route part bien vers le serveur (ici injoignable → 502)
    for (const v of ['"https://exemple.invalid/' + 'y'.repeat(24) + '"', 'LAURA_CONTROL_URL=https://exemple.invalid/' + 'y'.repeat(24), ' https://exemple.invalid/' + 'y'.repeat(24) + '/ ']) {
      process.env.LAURA_CONTROL_URL = v;
      r = await fetch(base);
      assert.equal(r.status, 502, v);
    }

    process.env.LAURA_CONTROL_URL = 'https://exemple.invalid/' + 'x'.repeat(24);
    for (const [method, path] of [['POST', '/pause'], ['POST', '/resume'], ['GET', '/state'], ['GET', '/versions/../../state'], ['DELETE', ''],
      // Mémoire : jamais d'effacement ni de purge depuis l'admin (commandes serveur seulement), et seulement en POST
      ['POST', '/memoire/oublier'], ['POST', '/memoire/purger'], ['POST', '/memoire/corriger'], ['POST', '/memoire'], ['GET', '/memoire/voir'],
      ['POST', '/memoire/voir/x']]) {
      r = await fetch(base + path, { method });
      assert.equal(r.status, 404, `${method} ${path}`);
    }
    for (const action of ['simuler', 'voir', 'profil', 'memoriser']) { // routes Mémoire relayées (serveur injoignable ici → 502)
      r = await fetch(`${base}/memoire/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"pseudo":"sandra.b"}' });
      assert.equal(r.status, 502, action);
    }
    r = await fetch(base); // route permise, serveur injoignable : erreur claire, sans l'adresse secrète
    assert.equal(r.status, 502);
    const err = (await r.json()).error;
    assert.match(err, /Serveur de Laura injoignable/);
    assert.ok(!err.includes('xxxxxxxx'), 'le lien secret ne doit jamais apparaître');
  } finally {
    server.close();
    process.env.AI_PROVIDER = saved.p ?? '';
    if (saved.u === undefined) delete process.env.LAURA_CONTROL_URL; else process.env.LAURA_CONTROL_URL = saved.u;
  }
  console.log('Persona Laura: tolerant AI_PROVIDER, relay limited to persona routes, clear errors without the secret link passed.');
}

run().catch((e) => { console.error(e); process.exit(1); });
