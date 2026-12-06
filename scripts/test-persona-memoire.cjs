// Onglet « Mémoire » de /persona (Laura) : caché pour Aura, simuler / voir / comparer / mémoriser par le relais,
// texte des clientes toujours échappé, « Tester avec cette mémoire » remplit le test, erreurs affichées.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(process.env.PERSONA_HTML || 'public/persona.html', 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const hiddenAtLoad = new Set([...html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)].filter(m => /class="[^"]*\bhidden\b/.test(m[0])).map(m => m[1]));

class Element {
  constructor(id) {
    this.id = id; this.value = ''; this.textContent = ''; this.className = ''; this.innerHTML = ''; this.disabled = false;
    this.checked = false; this.open = false; this.children = []; this.handlers = {}; this.dataset = {}; this.style = {};
    const hidden = new Set(hiddenAtLoad.has(id) ? ['hidden'] : []);
    this.classList = { toggle: (n, force) => { (force ?? !hidden.has(n)) ? hidden.add(n) : hidden.delete(n); }, contains: n => hidden.has(n) };
  }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  remove() { this.parent.children = this.parent.children.filter(c => c !== this); }
  querySelectorAll() { return []; }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  insertRow() { const row = new Element(); row.insertCell = () => row.appendChild(new Element()); return this.appendChild(row); }
  focus() {}
}

async function fixture(bot, confirmAnswer = true) {
  const el = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element(m[1])]));
  el.tVisits.value = '0'; el.tHours.value = '';
  const requests = [], confirms = [];
  const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
  const active = { persona: 'Test persona', examples: '', savedAt: '', note: '' };
  const context = {
    document: { getElementById: id => { assert.ok(el[id], id); return el[id]; }, querySelectorAll: () => [], createElement: () => new Element() },
    window: { addEventListener() {} }, location: { search: bot === 'laura' ? '?bot=laura' : '' },
    URLSearchParams, AbortController, Date, setTimeout, clearTimeout,
    confirm: (q) => { confirms.push(q); return confirmAnswer; },
    fetch: (url, opts = {}) => {
      if (!opts.method) return Promise.resolve(response({ active, defaults: active, versions: [] }));
      return new Promise(resolve => requests.push({ url, payload: JSON.parse(opts.body), resolve: (data, status) => resolve(response(data, status)) }));
    },
  };
  vm.createContext(context); vm.runInContext(source, context);
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  await flush();
  return { el, requests, confirms, flush };
}

const REPORT = { sources: 2, ecrit: false, collision_possible: false, operations: {},
  acceptes: [{ cle: 'situation:travail', valeur: 'vendeuse <img src=x onerror=alert(1)>', nature: 'fait_declare', origine: 'cliente',
    citation: 'je suis vendeuse', source_date: '2026-12-03', echeance: null, sensible: 0 },
  { cle: 'prediction:retour_ryan', valeur: 'Ryan revient d’ici janvier', nature: 'prediction_laura', origine: 'assistant_ia',
    citation: 'Je le vois revenir d’ici janvier', source_date: '2026-12-03', echeance: '2027-01-31', sensible: 0 }],
  rejetes: [{ cle: 'situation:logement', valeur: '(masquée)', raison: 'donnée non nécessaire (téléphone, e-mail, adresse ou lien)' }],
  episodes: [{ date: '2026-12-03', provenance: 'agent', sujets: ['retour de Ryan'], resume: 'Elle demande pour Ryan.', predictions: [{ texte: 'retour d’ici janvier', echeance: '2027-01-31' }] }] };

async function run() {
  // Aura : pas d'onglet Mémoire
  let f = await fixture('aura');
  assert.ok(f.el.memTab.classList.contains('hidden'), 'onglet caché pour Aura');

  f = await fixture('laura');
  const { el } = f;
  assert.ok(!el.memTab.classList.contains('hidden'), 'onglet visible pour Laura');
  // Sans pseudo : message clair, aucune requête
  el.mVoir.onclick(); await f.flush();
  assert.equal(f.requests.length, 0); assert.match(el.mMsg.textContent, /pseudo/); assert.match(el.mMsg.className, /err/);

  // Simuler : relais, boutons bloqués pendant l'attente, rapport affiché et échappé
  el.mPseudo.value = '  sandra.b '; el.mSim.onclick(); await f.flush();
  assert.equal(f.requests[0].url, '/api/admin/persona/laura/memoire/simuler');
  assert.deepEqual(f.requests[0].payload, { pseudo: 'sandra.b' });
  assert.ok(['mSim', 'mVoir', 'mCmp', 'mMem'].every(id => el[id].disabled));
  el.mSim.onclick(); await f.flush(); assert.equal(f.requests.length, 1, 'pas de double envoi');
  f.requests[0].resolve(REPORT); await f.flush();
  assert.ok(!el.mSim.disabled);
  const out = el.mOut.innerHTML;
  assert.match(out, /2 consultations lues · 2 souvenirs retenus · 1 proposition refusée\. Rien n'a été enregistré\./);
  assert.ok(out.includes('vendeuse &lt;img src=x onerror=alert(1)&gt;') && !out.includes('<img'), 'texte échappé');
  assert.match(out, /Travail/); assert.match(out, /Prédiction de Laura : retour ryan/); assert.match(out, /échéance 31\/01\/2027/);
  assert.match(out, /\(masquée\)/); assert.match(out, /dit par la cliente, 03\/12\/2026/);

  // Ce qui est gardé : cliente inconnue → explication
  el.mVoir.onclick(); await f.flush();
  f.requests[1].resolve({ inconnue: true }); await f.flush();
  assert.match(el.mOut.innerHTML, /Rien dans sa nouvelle mémoire/);
  el.mVoir.onclick(); await f.flush();
  f.requests[2].resolve({ pseudos: [{ pseudo: 'sandra.b', type: 'plateforme' }], travail: [], episodes: REPORT.episodes,
    souvenirs: [{ ...REPORT.acceptes[0], id: 1, statut: 'valide' }, { cle: 'situation:travail', valeur: 'serveuse', statut: 'remplace', origine: 'cliente' }] });
  await f.flush();
  assert.match(el.mOut.innerHTML, /Ce que Laura sait \(1\)/); assert.match(el.mOut.innerHTML, /Historique : valeurs remplacées ou retirées \(1\)/);

  // Comparer sans fiche : pas de bouton fiche
  el.mCmp.onclick(); await f.flush();
  f.requests[3].resolve({ brut: 'Client : je suis vendeuse', fiche: null, visits: 3, hoursSinceLast: 71.9, tutoie: true }); await f.flush();
  assert.match(el.mOut.innerHTML, /data-use="brut"/); assert.ok(!el.mOut.innerHTML.includes('data-use="fiche"'));
  assert.match(el.mOut.innerHTML, /Pas encore de fiche/);
  // Comparer avec fiche, puis « Tester avec cette mémoire » → formulaire de test rempli
  el.mCmp.onclick(); await f.flush();
  const fiche = 'IDENTITÉ\n- Prénom : Sandra\nSITUATION\n- Travail : vendeuse';
  f.requests[4].resolve({ brut: 'Client : je suis vendeuse', fiche, visits: 3, hoursSinceLast: 71.9, tutoie: true }); await f.flush();
  assert.match(el.mOut.innerHTML, /Nouvelle fiche \(mode structure\) · 57 caractères/);
  el.mOut.handlers.click({ target: { closest: () => ({ dataset: { use: 'fiche' } }) } });
  assert.equal(el.tMemory.value, fiche); assert.equal(el.tFirstName.value, 'sandra.b');
  assert.equal(el.tVisits.value, '3'); assert.equal(el.tHours.value, '71.9'); assert.equal(el.tTutoie.checked, true);
  assert.equal(el.tMemoryBox.open, true); assert.match(el.testMsg.textContent, /Mémoire en fiche de sandra\.b chargée \(57 caractères\)/);
  assert.equal(el.tVisits.children.length, 1, 'option « comme la cliente » ajoutée');
  el.mOut.handlers.click({ target: { closest: () => null } }); // clic ailleurs : rien

  // Mémoriser : confirmation, puis erreur du serveur affichée et boutons rendus
  el.mMem.onclick(); await f.flush();
  assert.equal(f.confirms.length, 1); assert.match(f.confirms[0], /sandra\.b/);
  assert.equal(f.requests[5].url, '/api/admin/persona/laura/memoire/memoriser');
  f.requests[5].resolve({ error: 'Une consultation est en cours avec elle : sa mémoire sera mise à jour à la fin.' }, 400); await f.flush();
  assert.match(el.mMsg.textContent, /consultation est en cours/); assert.match(el.mMsg.className, /err/); assert.ok(!el.mMem.disabled);

  // Mémoriser refusé à la confirmation : aucune requête
  const g = await fixture('laura', false);
  g.el.mPseudo.value = 'sandra.b'; g.el.mMem.onclick(); await g.flush();
  assert.equal(g.requests.length, 0);

  console.log('Persona Mémoire: hidden for Aura, simulate/view/compare/memorize relayed, escaped output, test form filled, errors shown passed.');
}

run().catch((e) => { console.error(e); process.exit(1); });
