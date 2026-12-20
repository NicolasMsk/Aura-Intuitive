const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('public/chat.js', 'utf8');
class Element {
  constructor(id = '') { this.id = id; this.children = []; this.hidden = false; this.disabled = false; this.value = ''; this.textContent = ''; this.dataset = {}; this.style = {}; this.attrs = {}; this.handlers = {}; this.scrollHeight = 100; this.clientHeight = 100; this.scrollTop = 0; this.classes = new Set(); this.classList = { add: n => this.classes.add(n), remove: n => this.classes.delete(n), toggle: (n, force) => { const on = force === undefined ? !this.classes.has(n) : force; on ? this.classes.add(n) : this.classes.delete(n); return on; } }; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes.flatMap(n => n.id === '#fragment' ? n.children : [n]); }
  setAttribute(k,v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(k,v) { this.handlers[k] = v; }
  querySelector() { return this.button ||= new Element(); }
  focus() { this.focused = true; }
  setSelectionRange(a, b) { this.selection = [a, b]; }
  requestSubmit() { this.onsubmit({ preventDefault() {} }); }
}
async function fixture({ admin = false, active = false, enabled = true, failSend = false, failTakeover = false, embedded = false, ai = false, aiDraft = null, loggedOut = false, lauraStatus = null, aiLive = false, credit = 0, idleLeft = null } = {}) {
  const html = fs.readFileSync(admin ? 'public/chat-admin.html' : 'public/chat.html', 'utf8');
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element(m[1])]));
  for (const tag of html.matchAll(/<[^>]+id="([^"]+)"[^>]*>/g)) if (tag[0].includes(' hidden')) elements[tag[1]].hidden = true;
  const body = new Element(); body.dataset.chatAdmin = String(admin);
  const documentHandlers = {}, windowHandlers = {}, calls = [], parentMessages = [], timers = [];
  const room = { id: '11111111-1111-4111-8111-111111111111', name: '<b>Camille</b>', state: active ? 'active' : 'waiting', ai_paused: false, remaining_seconds: active ? (credit || 300) : credit, segment_seconds: 0, created_at: '2026-11-27T10:00:00Z' };
  let history = ai ? [{ id: 'c1', sender: 'client', body: 'Il va revenir ?', created_at: '2026-11-27T10:00:30Z' }, { id: 'l1', sender: 'laura', body: 'Coucou ma belle', created_at: '2026-11-27T10:00:40Z', ai: true }] : [], messageNumber = 0;
  const snapshot = () => ({ room: { ...room }, messages: history.map(m => ({ ...m })), idle_left: room.state === 'active' ? idleLeft : null, ...(admin && ai ? { ai_mode: aiDraft ? 'draft' : 'auto', ai_draft: aiDraft } : {}) });
  const context = {
    document: { body, getElementById: id => { assert.ok(elements[id], 'Missing element: ' + id); return elements[id]; }, getElementsByName: name => name === 'lauraStatus' ? [['statusOnline', 'online'], ['statusBusy', 'busy'], ['statusOffline', 'offline']].map(([id, v]) => { assert.ok(elements[id], 'Missing element: ' + id); elements[id].value = v; return elements[id]; }) : [], createElement: () => new Element(), createDocumentFragment: () => new Element('#fragment'), addEventListener: (k,v) => { documentHandlers[k] = v; (documentHandlers["all:" + k] ||= []).push(v); } },
    location: { search: embedded ? '?embed=1' : '', origin: 'https://example.test', pathname: '/chat', assign() {} },
    parent: { postMessage: data => parentMessages.push(data) },
    window: { addEventListener: (k,v) => { windowHandlers[k] = v; }, history: { replaceState() {} } },
    fetch: async (url, options) => {
      calls.push({ url, options });
      let data;
      if (url === '/api/chat/status') data = { enabled, available: enabled && lauraStatus !== 'offline', status: lauraStatus || (enabled ? 'online' : 'offline'), ai, ai_live: aiLive };
      else if (loggedOut) return { ok: false, status: 401, json: async () => ({ error: 'Connectez-vous à votre compte pour écrire à Laura.', login: true }) };
      else if (url.endsWith('/begin')) { room.state = 'active'; data = { room: { ...room }, messages: [] }; }
      else if (url.endsWith('/admin/presence') && !options?.body) data = { status: lauraStatus || 'offline' };
      else if (url.endsWith('/presence') || url.endsWith('/heartbeat')) data = { success: true };
      else if (url.endsWith('/rooms')) data = [{ ...room }];
      else if (url.endsWith('/ai')) {
        if (failTakeover) return { ok: false, status: 503, json: async () => ({ error: 'Reprise impossible' }) };
        room.ai_paused = JSON.parse(options.body).paused; data = snapshot();
      }
      else if (/\/draft-(send|dismiss|retry)$/.test(url)) {
        const action = url.split('/draft-')[1], payload = JSON.parse(options.body);
        assert.equal(payload.client_message_id, aiDraft.client_message_id, 'The action names the message it answers');
        if (action === 'send') { history.push({ id: 'd' + (++messageNumber), sender: 'laura', body: aiDraft.parts[0], created_at: '2026-11-27T10:01:00Z' }); aiDraft = null; }
        else if (action === 'dismiss') aiDraft = null;
        else aiDraft = { state: 'pending', client_message_id: aiDraft.client_message_id };
        data = snapshot();
      }
      else if (url.endsWith('/messages')) {
        if (failSend) return { ok: false, status: failSend === true ? 409 : failSend, json: async () => ({ error: 'Test: envoi refusé' }) };
        const payload = JSON.parse(options.body);
        history.push({ id: String(++messageNumber), sender: admin ? 'laura' : 'client', body: payload.body, created_at: '2026-11-27T10:01:00Z' }); data = {};
      } else if (url.endsWith('/stop')) { room.state = 'paused'; data = room; }
      else if (url.endsWith('/end')) { room.state = 'ended'; data = snapshot(); }
      else data = snapshot();
      return { ok: true, status: 200, json: async () => data };
    },
    sessionStorage: { values: new Map(), setItem(k,v) { this.values.set(k,v); }, getItem(k) { return this.values.get(k); } },
    URLSearchParams, URL, AbortSignal, Date, Map, Set, JSON, String, Math, Number, Blob,
    crypto: { randomUUID: () => '22222222-2222-4222-8222-222222222222' },
    setInterval() {}, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}, matchMedia: () => ({ matches: true })
  };
  vm.createContext(context); vm.runInContext(source, context);
  const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
  await flush();
  return { elements, context, calls, room, flush, parentMessages, windowHandlers, documentHandlers, timers };
}
async function run() {
  for (const admin of [false, true]) {
    const f = await fixture({ admin });
    assert.equal(f.elements.message.disabled, true, 'No message before acceptance');
    assert.equal(f.elements.timer.textContent, '00:00');
    assert.equal(f.elements.roomName.textContent, admin ? '<b>Camille</b>' : 'Aura');
    assert.equal(f.elements.error.hidden, true, 'Normal initialization has no error');
  }
  const disabled = await fixture({ enabled: false });
  assert.equal(disabled.elements.status.textContent, 'Le chat ouvrira prochainement.');
  assert.ok(!disabled.calls.some(c => c.url.endsWith('/rooms')), 'No DB requests when disabled');
  const active = await fixture({ active: true });
  assert.equal(active.elements.message.disabled, false);
  assert.equal(active.elements.timer.textContent, '05:00');
  active.elements.message.value = 'Bonjour Laura';
  active.elements.message.handlers.input();
  active.elements.send.onsubmit({ preventDefault() {} }); await active.flush();
  assert.equal(active.elements.message.value, '', 'Draft clears after successful send');
  assert.equal(active.calls.filter(c => c.url.endsWith('/messages')).length, 1);
  const failed = await fixture({ active: true, failSend: true });
  failed.elements.message.value = 'Mon brouillon'; failed.elements.message.handlers.input();
  failed.elements.send.onsubmit({ preventDefault() {} }); await failed.flush();
  assert.equal(failed.elements.message.value, 'Mon brouillon', 'Failed send keeps draft');
  assert.equal(failed.elements.error.hidden, false);
  // Coupure passagère (503, 429, réseau) : le message reste affiché, nouvel essai automatique, la saisie reste libre.
  const flaky = await fixture({ active: true, failSend: 503 });
  flaky.elements.message.value = 'Tu es là ?'; flaky.elements.message.handlers.input();
  flaky.elements.send.onsubmit({ preventDefault() {} }); await flaky.flush();
  assert.equal(flaky.elements.message.value, '', 'The composer stays free during a transient failure');
  assert.equal(flaky.elements.message.disabled, false, 'Nothing blocks typing');
  assert.equal(flaky.elements.error.hidden, true, 'No error shown for a transient failure');
  assert.ok(JSON.stringify(flaky.elements.messages.children).includes('Tu es là ?'), 'The message stays in the conversation while it is retried');
  assert.ok(flaky.timers.some(x => x.ms === 700), 'A retry is scheduled');
  // Deux messages à la suite : le second n'attend pas, les deux sont affichés.
  flaky.elements.message.value = 'Allô ?'; flaky.elements.message.handlers.input();
  flaky.elements.send.onsubmit({ preventDefault() {} }); await flaky.flush();
  assert.equal(flaky.elements.message.value, '', 'A second message is accepted at once');
  assert.ok(JSON.stringify(flaky.elements.messages.children).includes('Allô ?'));
  const embedded = await fixture({ active: true, embedded: true });
  await embedded.windowHandlers.message({ origin: 'https://example.test', source: embedded.context.parent, data: { type: 'aura-chat-pause-and-close' } });
  await embedded.flush();
  // Pas de reprise : fermer la fenêtre pendant un échange demande confirmation, puis termine la conversation.
  assert.equal(embedded.elements.endConfirm.hidden, false, 'Closing an active chat asks for confirmation');
  assert.equal(embedded.calls.filter(c => c.url.endsWith('/stop') || c.url.endsWith('/end')).length, 0, 'Nothing stops before confirming');
  assert.ok(!embedded.parentMessages.some(m => m.type === 'aura-chat-closed'), 'Window stays open until confirmed');
  embedded.elements.endConfirmBtn.onclick(); await embedded.flush();
  assert.equal(embedded.room.state, 'ended', 'Confirming ends the conversation');
  assert.ok(embedded.parentMessages.some(m => m.type === 'aura-chat-closed'), 'Window closes after the end');
  const idle = await fixture({ active: true, ai: true, aiLive: true, idleLeft: 30 });
  assert.equal(idle.elements.idleWarning.hidden, false, 'Silent client sees the closing countdown');
  assert.equal(idle.elements.idleSeconds.textContent, '30');
  idle.elements.message.value = 'Oui je suis là'; idle.elements.message.handlers.input();
  assert.equal(idle.elements.idleWarning.hidden, true, 'Typing lifts the countdown at once');
  const calm = await fixture({ active: true, ai: true, aiLive: true });
  assert.equal(calm.elements.idleWarning.hidden, true, 'No countdown while the client is present');
  assert.equal(calm.elements.stop.hidden, true, 'No pause button for the client: a stopped exchange is over');
  const withAi = await fixture({ active: true, ai: true, aiLive: true });
  const bubbles = withAi.elements.messages.children.filter(n => (n.className || '').startsWith('chat-bubble'));
  assert.equal(bubbles[1].children[0].textContent, 'Aura', 'Client sees Laura as the author');
  assert.equal(bubbles[0].children[0].textContent, 'Vous');
  // Propositions de Grok : visibles en bulles, envoyées en un clic, modifiables, supprimables, relançables.
  const ready = () => ({ state: 'ready', client_message_id: 'c1', parts: ['Je ressens un retour', 'Patience ma belle'], provider: 'mock' });
  const draft = await fixture({ admin: true, active: true, ai: true, aiDraft: ready() });
  assert.equal(draft.elements.aiPanel.hidden, false); assert.equal(draft.elements.aiSuggest.hidden, false);
  assert.deepEqual(draft.elements.aiSuggestBody.children.map(n => n.textContent), ['Je ressens un retour', 'Patience ma belle'], 'The proposal shows the bubbles as they will be sent');
  assert.equal(draft.elements.message.disabled, false, 'Aura can still write her own reply');
  assert.match(draft.elements.aiState.textContent, /Grok propose/);
  draft.elements.aiSend.onclick(); assert.equal(draft.elements.aiSuggest.hidden, true, 'The card closes at once on send');
  await draft.flush();
  assert.equal(draft.calls.filter(c => c.url.endsWith('/draft-send')).length, 1, 'One click sends the proposal');
  assert.ok(draft.elements.messages.children.some(n => JSON.stringify(n).includes('Je ressens un retour')), 'The sent bubble is in the conversation');
  const edit = await fixture({ admin: true, active: true, ai: true, aiDraft: ready() });
  edit.elements.aiEdit.onclick();
  assert.equal(edit.elements.message.value, 'Je ressens un retour\nPatience ma belle', 'Modifier puts the proposal in the composer');
  assert.equal(edit.elements.message.focused, true); assert.equal(edit.elements.aiSuggest.hidden, true);
  assert.equal(edit.calls.filter(c => c.url.includes('/draft-')).length, 0, 'Editing sends nothing');
  const dismiss = await fixture({ admin: true, active: true, ai: true, aiDraft: ready() });
  dismiss.elements.aiDismiss.onclick(); await dismiss.flush();
  assert.equal(dismiss.elements.aiSuggest.hidden, true); assert.equal(dismiss.calls.filter(c => c.url.endsWith('/draft-dismiss')).length, 1);
  const retry = await fixture({ admin: true, active: true, ai: true, aiDraft: ready() });
  retry.elements.aiRetry.onclick(); await retry.flush();
  assert.equal(retry.calls.filter(c => c.url.endsWith('/draft-retry')).length, 1);
  assert.equal(retry.elements.aiSuggest.dataset.state, 'pending', 'Asking for another proposal shows Grok at work');
  assert.equal(retry.elements.aiRetry.hidden, true);
  const pending = await fixture({ admin: true, active: true, ai: true, aiDraft: { state: 'pending', client_message_id: 'c1' } });
  assert.equal(pending.elements.aiSuggest.hidden, false); assert.equal(pending.elements.aiSuggest.dataset.state, 'pending');
  assert.ok(pending.timers.some(t => t.ms === 600), 'The console checks faster while Grok prepares');
  const failedDraft = await fixture({ admin: true, active: true, ai: true, aiDraft: { state: 'failed', client_message_id: 'c1' } });
  assert.equal(failedDraft.elements.aiRetry.textContent, '↻ Réessayer');
  const shortcut = await fixture({ admin: true, active: true, ai: true, aiDraft: ready() });
  shortcut.documentHandlers["all:keydown"].forEach(h => h({ key: 'Enter', ctrlKey: true, preventDefault() {} })); await shortcut.flush();
  assert.equal(shortcut.calls.filter(c => c.url.endsWith('/draft-send')).length, 1, 'Ctrl+Enter sends the proposal');
  const shortcutBusy = await fixture({ admin: true, active: true, ai: true, aiDraft: ready() });
  shortcutBusy.elements.message.value = 'Ma réponse';
  shortcutBusy.documentHandlers["all:keydown"].forEach(h => h({ key: 'Enter', ctrlKey: true, preventDefault() {} })); await shortcutBusy.flush();
  assert.equal(shortcutBusy.calls.filter(c => c.url.endsWith('/draft-send')).length, 0, 'Ctrl+Enter never overrides what Aura is typing');
  const observe = await fixture({ admin: true, active: true, ai: true, lauraStatus: 'online' });
  assert.match(observe.elements.aiState.textContent, /Bot actif/);
  assert.equal(observe.elements.aiToggle.textContent, 'Prendre la main');
  assert.equal(observe.elements.message.disabled, true, 'Observation does not allow competing manual replies');
  assert.equal(observe.calls.filter(c => c.url.endsWith('/ai')).length, 0, 'Opening the console does not pause the bot');
  observe.elements.message.value = 'Message à conserver';
  observe.elements.send.onsubmit({ preventDefault() {} }); await observe.flush();
  assert.equal(observe.calls.filter(c => c.url.endsWith('/messages')).length, 0, 'Programmatic submit cannot bypass observation');
  observe.elements.aiToggle.onclick(); await observe.flush();
  assert.equal(observe.room.ai_paused, true);
  assert.equal(observe.room.state, 'active', 'Taking over keeps the consultation active');
  assert.equal(observe.elements.timer.textContent, '05:00', 'Taking over keeps the available time');
  assert.equal(observe.elements.aiToggle.textContent, 'Relancer le bot');
  assert.equal(observe.elements.message.disabled, false);
  assert.equal(observe.elements.message.focused, true);
  assert.equal(observe.elements.message.value, 'Message à conserver', 'Taking over preserves the draft');
  observe.elements.send.onsubmit({ preventDefault() {} }); await observe.flush();
  assert.equal(observe.calls.filter(c => c.url.endsWith('/messages')).length, 1, 'Aura can reply after taking over');
  observe.elements.aiToggle.onclick(); await observe.flush();
  assert.equal(observe.room.ai_paused, false);
  assert.match(observe.elements.aiState.textContent, /Bot actif/);
  assert.equal(observe.elements.message.disabled, true, 'Returning control disables competing manual replies');
  const rejected = await fixture({ admin: true, active: true, ai: true, failTakeover: true });
  rejected.elements.aiToggle.onclick(); await rejected.flush();
  assert.equal(rejected.room.ai_paused, false, 'Failed takeover leaves the bot in control');
  assert.equal(rejected.elements.message.disabled, true);
  assert.equal(rejected.elements.error.hidden, false);
  assert.equal(rejected.elements.aiToggle.disabled, false, 'Failed takeover can be retried');
  const notStarted = await fixture({ admin: true, ai: true });
  assert.equal(notStarted.elements.aiToggle.disabled, true, 'No takeover before a conversation starts');
  console.log('Manual takeover: observation, guarded submit, takeover, manual reply, resume, rejected takeover and inactive control passed.');
  const guest = await fixture({ loggedOut: true });
  assert.equal(guest.elements.loginGate.hidden, false, 'Logged-out visitor sees the login invitation');
  assert.equal(guest.elements.newRoom.hidden, true, 'No conversation without an account');
  assert.equal(guest.elements.error.hidden, true, 'Login invitation is not shown as an error');
  const member = await fixture({});
  assert.equal(member.elements.loginGate.hidden, true, 'Logged-in client does not see the login invitation');
  const busyClient = await fixture({ lauraStatus: 'busy' });
  assert.match(busyClient.elements.status.textContent, /en consultation/, 'Client sees Laura is busy');
  assert.ok(busyClient.elements.presenceDot.classes.has('busy'));
  const kept = await fixture({ admin: true, lauraStatus: 'online' });
  assert.equal(kept.context.document.getElementsByName('lauraStatus')[0].checked, true, 'Opening the console shows the saved status');
  assert.equal(kept.calls.filter(c => c.url.endsWith('/presence') && c.options?.body).length, 0, 'Opening the console never changes the status');
  assert.ok(kept.calls.some(c => c.url.endsWith('/heartbeat')), 'Console sends a heartbeat');
  const adm = await fixture({ admin: true });
  const radios = adm.context.document.getElementsByName('lauraStatus');
  radios[1].onchange(); await adm.flush();
  const last = adm.calls.filter(c => c.url.endsWith('/presence')).pop();
  assert.equal(JSON.parse(last.options.body).status, 'busy', 'Laura can set herself busy');
  assert.match(adm.elements.status.textContent, /en consultation/);
  const covered = await fixture({ aiLive: true, credit: 600 });
  assert.equal(covered.elements.begin.hidden, false, 'Client can start when the AI covers the chat');
  assert.equal(covered.elements.readyCard.hidden, false, 'Ready card is shown before the start');
  assert.match(covered.elements.readyTitle.textContent, /prête/);
  assert.match(covered.elements.readyNote.textContent, /10 min/);
  const before = covered.timers.length;
  covered.elements.begin.onclick(); await covered.flush();
  assert.match(covered.elements.countdownText.textContent, /Aura accepte votre demande/, 'Client first waits for Aura to accept');
  assert.ok(!covered.calls.some(c => c.url.endsWith('/begin')), 'Nothing starts (nor is billed) while Aura accepts');
  const accept = covered.timers.slice(before).find(t => t.ms >= 5000 && t.ms <= 10000);
  assert.ok(accept, 'Acceptance takes 5 to 10 seconds');
  accept.fn(); await covered.flush();
  assert.ok(covered.calls.some(c => c.url.endsWith('/begin') && c.options?.method === 'POST'), 'Begin calls the server');
  // 5 minutes minimum : avec 1 min, la fenêtre s'ouvre et rien ne démarre.
  const lowCredit = await fixture({ aiLive: true, credit: 60 });
  assert.equal(lowCredit.elements.minTime.hidden, true, 'Popup hidden at first');
  lowCredit.elements.begin.onclick(); await lowCredit.flush();
  assert.equal(lowCredit.elements.minTime.hidden, false, 'Popup shown under 5 minutes');
  assert.ok(!lowCredit.calls.some(c => c.url.endsWith('/begin')), 'Nothing starts under 5 minutes');
  assert.equal(lowCredit.elements.countdown.hidden, true, 'No countdown under 5 minutes');
  lowCredit.elements.minTimeBuy.onclick();
  assert.equal(lowCredit.elements.minTime.hidden, true, 'Popup closes');
  assert.equal(lowCredit.elements.creditPanel.hidden, false, 'Buying time opens the credit panel');
  const lowWaiting = await fixture({ aiLive: false, credit: 120 });
  assert.equal(lowWaiting.elements.readyCard.hidden, true, 'Under 5 min, the client is not told Aura was notified');
  assert.match(lowWaiting.elements.sessionHint.textContent, /5 minutes/);
  const waitingLaura = await fixture({ aiLive: false, credit: 600 });
  assert.equal(waitingLaura.elements.begin.hidden, true, 'No start button when Laura is on her console');
  assert.equal(waitingLaura.elements.readyCard.hidden, false, 'Card tells the client Laura was notified');
  assert.match(waitingLaura.elements.readyTitle.textContent, /prévenue/);
  const running = await fixture({ active: true, aiLive: true });
  assert.equal(running.elements.readyCard.hidden, true, 'No ready card during the exchange');
  // Terminer : fenêtre de confirmation, puis fin définitive (statut « Terminée »).
  const ending = await fixture({ active: true, ai: true });
  assert.equal(ending.elements.end.hidden, false, 'End button is visible during the conversation');
  ending.elements.end.onclick();
  assert.equal(ending.elements.endConfirm.hidden, false, 'Confirmation dialog opens');
  assert.equal(ending.calls.filter(c => c.url.endsWith('/end')).length, 0, 'Nothing ends before confirming');
  ending.elements.endCancel.onclick();
  assert.equal(ending.elements.endConfirm.hidden, true, 'Cancel keeps the conversation');
  ending.elements.end.onclick(); ending.elements.endConfirmBtn.onclick(); await ending.flush();
  assert.equal(ending.calls.filter(c => c.url.endsWith('/end')).length, 1, 'Confirm ends the conversation on the server');
  assert.equal(ending.elements.sessionBadge.textContent, 'Terminée', 'Status becomes Terminée');
  assert.equal(ending.elements.endPanel.hidden, false, 'End summary is shown');
  assert.equal(ending.elements.send.hidden, true, 'Composer is hidden after the end');
  assert.equal(ending.elements.end.hidden, true, 'No end button once ended');
  assert.match(ending.elements.endSummary.textContent, /Temps restant/);
  // Crédit faible : alerte sous une minute.
  const low = await fixture({ active: true, credit: 45 });
  assert.equal(low.elements.lowCredit.hidden, false, 'Low credit warning under one minute');
  const plenty = await fixture({ active: true, credit: 600 });
  assert.equal(plenty.elements.lowCredit.hidden, true);
  // Crédit épuisé : message clair et offre de recharge ouverte.
  const empty = await fixture({ ai: true, credit: 0 });
  assert.match(empty.elements.sessionHint.textContent, /écoulé/);
  assert.equal(empty.elements.creditPanel.hidden, false, 'Top-up offer opens when time is up');
  console.log('Conversation end & credit: 4 scenarios passed (confirm, summary, low credit, time up).');
  console.log('AI takeover: 2 scenarios passed (client starts when AI covers, waits for Laura otherwise).');
  console.log('Laura status: 3 scenarios passed (client sees busy, console keeps saved status, admin sets busy).');
  console.log('Account gate: 2 scenarios passed (logged out, logged in).');
  console.log('Chat UX: 7 scenarios passed (client, admin, disabled, active, send, failed draft, close asks to end) + 2 AI scenarios (label, draft) + Grok proposals (send, edit, dismiss, retry, pending, failed, shortcut).');
  console.log('Idle client: 3 scenarios passed (countdown shown, typing lifts it, no pause button).');
}
module.exports = run();
