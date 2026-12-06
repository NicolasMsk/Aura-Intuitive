// Persona test chat: bursts, messages during generation, resets and failed requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('public/persona.html', 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];

class Element {
  constructor() {
    this.value = ''; this.textContent = ''; this.className = ''; this.disabled = false;
    this.children = []; this.handlers = {}; this.style = {}; this.dataset = {};
    this.classList = { toggle() {} };
  }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  remove() { this.parent.children = this.parent.children.filter(c => c !== this); }
  querySelectorAll() { return this.children.filter(c => /\b(bubble|meta)\b/.test(c.className)); }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  insertRow() { const row = new Element(); row.insertCell = () => row.appendChild(new Element()); return this.appendChild(row); }
  focus() { this.focused = true; }
}

async function fixture(bot = 'aura', failedLoad = false) {
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  elements.tVisits.value = '0'; elements.tHours.value = '';
  const requests = [], timers = new Map(); let now = 0, timerId = 0;
  const response = (data, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => data });
  const active = { persona: 'Test persona', examples: '', savedAt: '', note: '' };
  const context = {
    document: { getElementById: id => { assert.ok(elements[id], id); return elements[id]; },
      querySelectorAll: () => [], createElement: () => new Element() },
    window: { addEventListener() {} }, location: { search: bot === 'laura' ? '?bot=laura' : '' },
    URLSearchParams, AbortController, confirm: () => true,
    Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout: id => timers.delete(id),
    fetch: (url, opts = {}) => {
      if (!opts.method) return Promise.resolve(response(failedLoad ? { error: 'Chargement refusé' } : { active, defaults: active, versions: [] }, !failedLoad));
      return new Promise((resolve, reject) => requests.push({ url, payload: JSON.parse(opts.body), signal: opts.signal,
        resolve: (parts, ok = true) => resolve(response(ok ? { parts, ms: 1200, provider: 'grok' } : { error: parts }, ok)), reject }));
    },
  };
  vm.createContext(context); vm.runInContext(source, context);
  async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
  async function tick(ms) {
    const end = now + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a,b) => a[1].at-b[1].at)[0];
      if (!next) break;
      now = next[1].at; timers.delete(next[0]); next[1].fn(); await flush();
    }
    now = end; await flush();
  }
  const bubbles = sender => elements.chat.children.filter(c => c.className === 'bubble ' + sender).map(c => c.textContent);
  const send = text => { elements.tInput.value = text; elements.sendBtn.onclick(); };
  await flush();
  return { elements, requests, tick, flush, bubbles, send };
}

async function run() {
  for (const bot of ['aura', 'laura']) {
    const f = await fixture(bot);
    f.send('Bonjour'); f.send('Il revient ?'); f.send('Il s’appelle Julien');
    assert.deepEqual(f.bubbles('client'), ['Bonjour', 'Il revient ?', 'Il s’appelle Julien']);
    assert.equal(f.elements.sendBtn.disabled, false);
    await f.tick(1499); assert.equal(f.requests.length, 0);
    await f.tick(1); assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, '/api/admin/persona' + (bot === 'laura' ? '/laura' : '') + '/test');
    assert.equal(f.requests[0].payload.history.length, 3);
    f.send('Il m’a écrit hier');
    assert.equal(f.elements.sendBtn.disabled, false, 'Sending stays available during generation');
    assert.equal(f.requests.length, 1, 'No parallel generation for the same chat');
    f.requests[0].resolve(['Réponse devenue obsolète']); await f.flush();
    assert.deepEqual(f.bubbles('laura'), []);
    await f.tick(1500);
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.requests[1].payload.history.map(m => m.body), ['Bonjour', 'Il revient ?', 'Il s’appelle Julien', 'Il m’a écrit hier']);
    f.requests[1].resolve(['Merci pour la précision', 'Je regarde']); await f.flush();
    assert.deepEqual(f.bubbles('laura'), ['Merci pour la précision', 'Je regarde']);
    f.send('Et quand ?'); await f.tick(1500);
    assert.deepEqual(f.requests[2].payload.history.map(m => m.sender), ['client','client','client','client','laura','laura','client']);
    f.requests[2].resolve(['Dans quelques semaines']); await f.flush();
  }

  {
    const f = await fixture();
    f.send('Ancien échange'); await f.tick(1500);
    f.elements.clearBtn.onclick();
    assert.equal(f.requests[0].signal.aborted, true);
    f.send('Nouvel échange'); await f.tick(1500);
    f.requests[0].resolve(['Ancienne réponse tardive']); await f.flush();
    assert.deepEqual(f.bubbles('laura'), []);
    assert.equal(f.elements.startBtn.disabled, true, 'An old completion cannot unlock the new request');
    f.requests[1].resolve(['Nouvelle réponse']); await f.flush();
    assert.deepEqual(f.bubbles('client'), ['Nouvel échange']);
    assert.deepEqual(f.bubbles('laura'), ['Nouvelle réponse']);
    assert.equal(f.elements.startBtn.disabled, false);
    f.send('Message en attente'); f.elements.clearBtn.onclick(); await f.tick(2000);
    assert.equal(f.requests.length, 2, 'Reset cancels buffered bursts too');
  }

  {
    const f = await fixture();
    f.elements.startBtn.onclick();
    f.send('Question pendant l’accueil');
    f.requests[0].resolve('Erreur de l’ancien appel', false); await f.flush();
    await f.tick(1500);
    assert.equal(f.requests.length, 2, 'A stale error still triggers the updated request');
    assert.equal(f.requests[1].payload.history[0].body, 'Question pendant l’accueil');
    f.requests[1].resolve('Erreur courante', false); await f.flush();
    assert.equal(f.elements.testMsg.textContent, 'Erreur courante');
    assert.equal(f.elements.sendBtn.disabled, false);
    f.elements.retryBtn.onclick();
    assert.equal(f.requests.length, 3);
    f.requests[2].resolve(['Réponse après reprise']); await f.flush();
    assert.deepEqual(f.bubbles('laura'), ['Réponse après reprise']);
  }

  {
    const f = await fixture();
    f.send('   '); await f.tick(2000); assert.equal(f.requests.length, 0);
    f.elements.tInput.value = 'Deux lignes';
    let prevented = false;
    f.elements.tInput.handlers.keydown({ key: 'Enter', shiftKey: true });
    f.elements.tInput.handlers.keydown({ key: 'Enter', isComposing: true });
    assert.deepEqual(f.bubbles('client'), []);
    f.elements.tInput.handlers.keydown({ key: 'Enter', preventDefault() { prevented = true; } });
    assert.equal(prevented, true); assert.deepEqual(f.bubbles('client'), ['Deux lignes']);
    await f.tick(1500); f.requests[0].resolve(['OK']); await f.flush();
  }

  {
    const f = await fixture('laura', true);
    f.send('Ne pas envoyer sans persona'); await f.tick(2000);
    assert.equal(f.requests.length, 0); assert.deepEqual(f.bubbles('client'), []);
  }
  console.log('Persona test chat: Aura/Laura bursts, stale responses, reset, errors, retry and keyboard passed.');
}
run().catch(e => { console.error(e); process.exitCode = 1; });
