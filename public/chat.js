(() => {
  'use strict';
  const admin = document.body.dataset.chatAdmin === 'true';
  const $ = id => document.getElementById(id);
  const base = admin ? '/api/chat/admin/rooms' : '/api/chat/rooms';
  let selected = null, current = null, messages = [], olderMessages = [];
  let busy = false, online = false, available = false, polling = false, lastRender = '', mode = 'offline', lauraStatus = 'offline', synced = false;
  let pending = null, outgoing = null, pollTimer = null, endedRoom = null, creditOffered = null, openRequested = false, starting = false, topUpOpen = false, lastState = {}, unread = 0, baseTitle = document.title, snapshotAt = 0, serverSeconds = 0, connected = false;
  let roomListKey = '', selectedVersion = 0, restoredRooms = new Set(), aiOn = false, aiLive = false, currentAiMode = 'off';
  // Proposition de Grok affichée (console) ; propositions mises de côté ici (modifiées ou supprimées).
  let suggestion = null, suggestKey = '';
  const setAside = new Set();
  // Téléphone : pas d'ouverture automatique du clavier (il écraserait la conversation).
  const coarse = matchMedia('(pointer:coarse)').matches;
  let stuck = true, declinedRoom = null, pollFailures = 0, olderKey = '';
  const draftInFlight = new Set();
  // Messages envoyés à la suite : chacun part dans l'ordre, sans jamais bloquer la saisie.
  const sendQueue = []; let pumping = false;
  // Client silencieux : Aura le relance, puis la conversation se ferme (secondes données par le serveur).
  let idleLeft = null, idleAt = 0, idleRoom = null, typedAt = 0, closeAfterEnd = false;
  const embedded = new URLSearchParams(location.search).get('embed') === '1';
  if (embedded) document.body.classList.add('embedded');
  function notifyParent() { if (embedded) parent.postMessage({ type: 'aura-chat-active', active: current?.state === 'active' }, location.origin); }
  async function api(url, body) {
    const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(12000) });
    const data = await response.json();
    if (!response.ok) { const err = new Error(response.status === 401 && admin ? 'Connectez-vous à l’administration avant d’ouvrir cet espace.' : data.error || 'Connexion impossible. Réessayez dans un instant.'); err.status = response.status; err.login = data.login === true; throw err; }
    return data;
  }
  function showError(e) { $('error').textContent = e.message || String(e); $('error').hidden = false; }
  function clearError() { $('error').hidden = true; $('error').textContent = ''; }
  async function task(fn, button) {
    if (busy) return;
    busy = true; clearError();
    if (current) updateControls();
    const label = button?.textContent;
    if (button) { button.disabled = true; button.textContent = 'Un instant…'; button.setAttribute('aria-busy', 'true'); }
    try { await fn(); } catch (e) { showError(e); }
    finally { busy = false; if (button) { button.textContent = label; button.removeAttribute('aria-busy'); button.disabled = false; } if (current) updateControls(); }
  }
  function draftKey(id) { return 'aura-chat-draft-' + id; }
  function storeDraft() { if (selected) try { sessionStorage.setItem(draftKey(selected), $('message').value); } catch {} }
  function readDraft(id) { try { return sessionStorage.getItem(draftKey(id)) || ''; } catch { return ''; } }
  function updateInput() {
    $('charCount').textContent = $('message').value.length.toLocaleString('fr-FR') + ' / 2 000';
    $('message').style.height = 'auto'; $('message').style.height = Math.min($('message').scrollHeight, 160) + 'px';
    $('sendButton').disabled = current?.state !== 'active' || observingBot() || !$('message').value.trim();
  }
  function observingBot() { return admin && currentAiMode === 'auto' && !current?.ai_paused; }
  function showCredit(show) { if (admin) return; $('creditPanel').hidden = !show; $('showCredit').setAttribute('aria-expanded', String(show)); }
  const STATE_LABEL = { active: 'En cours', waiting: 'En attente', paused: 'En pause', ended: 'Terminée' };
  function updateControls() {
    const active = current.state === 'active';
    $('sessionBadge').textContent = STATE_LABEL[current.state] || 'En pause';
    $('sessionBadge').classList.toggle('active', active);
    $('sessionBadge').classList.toggle('ended', current.state === 'ended');
    $('message').disabled = !active || observingBot();
    $('message').placeholder = observingBot() ? 'Prenez la main pour écrire vous-même…' : active ? 'Votre message à ' + (admin ? 'votre client' : 'Aura') + '…' : 'Votre échange n’a pas encore commencé…';
    $('stop').disabled = busy || !active || !connected;
    // Le client peut démarrer avec le bot, même si Aura observe depuis sa console.
    if (!admin) { $('begin').hidden = !aiLive || active || !current.remaining_seconds; $('begin').disabled = busy || !connected; }
    if (admin) $('start').disabled = busy || active || current.state === 'ended' || !current.remaining_seconds || !available || !connected;
    else { $('buy').disabled = busy || !online || !connected; $('showCredit').textContent = current.remaining_seconds ? 'Ajouter du temps' : 'Choisir mon temps'; }
    $('sessionHint').textContent = !connected ? 'Reconnexion en cours…' : active && !clientWrote() ? (admin ? 'Le temps démarre au premier message du client.' : 'Votre temps démarre à votre premier message.') : active ? 'Prenez votre temps, votre espace vous appartient.' : !current.remaining_seconds ? (admin ? 'Le client doit ajouter du crédit avant de commencer.' : 'Choisissez votre crédit pour préparer votre échange. Le temps d’attente est gratuit.') : admin ? 'Accueillez le client pour commencer le décompte.' : aiLive ? 'Cliquez sur « Commencer » quand vous êtes prêt(e).' : 'Votre crédit est conservé. Aura va commencer l’échange.';
    $('composerHint').textContent = !connected ? 'Votre brouillon est conservé sur cet onglet.' : active ? 'Entrée pour envoyer · Maj + Entrée pour une nouvelle ligne' : 'Aucun temps décompté pendant l’attente.';
    if (admin) {
      $('aiToggle').disabled = busy || !connected || !active || currentAiMode === 'off';
      if (active && observingBot()) $('composerHint').textContent = 'Le bot répond. Cliquez sur « Prendre la main » pour intervenir.';
      else if (active && current.ai_paused) $('composerHint').textContent = 'Vous répondez au client. Le bot est arrêté pour cette conversation.';
    }
    if (!admin) clientState(active);
    updateInput(); drawTimer(); notifyParent();
  }
  const fmtDuration = s => { s = Math.max(0, s | 0); const m = Math.floor(s / 60), r = s % 60; return m ? m + ' min' + (r ? ' ' + String(r).padStart(2, '0') + ' s' : '') : r + ' s'; };
  // Côté client : fin de conversation, crédit épuisé. Pas de reprise : un échange arrêté est terminé.
  function clientState(active) {
    if (active) endedRoom = null;
    // Aura accepte l'échange depuis sa console : même signal clair de début.
    if (active && lastState[selected] && lastState[selected] !== 'active' && !starting) go();
    lastState[selected] = current.state;
    const ended = current.state === 'ended' || (endedRoom === selected && !active);
    const hasMessages = messages.some(m => !m.pending);
    $('end').hidden = ended;
    $('end').disabled = busy || !connected;
    $('stop').hidden = true; // une pause fermerait la conversation : seul « Terminer » (avec confirmation) reste
    $('endPanel').hidden = !ended;
    $('send').hidden = ended;
    $('showCredit').hidden = ended;
    $('endTopUp').textContent = current.remaining_seconds ? 'Recharger mes minutes' : 'Recharger mes minutes (0 min restante)';
    if (ended) {
      const reason = idleRoom === selected ? 'Sans réponse de votre part, la conversation a été fermée. ' : !current.remaining_seconds ? 'Votre temps est écoulé. ' : '';
      if (declinedRoom === selected) $('endSummary').textContent = 'Aura ne peut pas vous accueillir pour le moment. Rien n’a été décompté : vos ' + fmtDuration(current.remaining_seconds) + ' restent sur votre compte. Réessayez un peu plus tard ✦';
      else $('endSummary').textContent = reason + 'Durée de la conversation : ' + fmtDuration(current.used_seconds) + ' · Temps restant sur votre compte : ' + fmtDuration(current.remaining_seconds) + '. Merci pour cet échange ✦';
      $('begin').hidden = true; if (!topUpOpen) showCredit(false); $('endConfirm').hidden = true;
      $('sessionBadge').textContent = 'Terminée'; $('sessionBadge').classList.add('ended');
      $('sessionHint').textContent = 'Conversation terminée. Pour écrire à nouveau à Aura, ouvrez une nouvelle conversation.';
    }
    $('begin').textContent = 'Commencer mon échange';
    // Carte « Aura est prête » : le moment de démarrer est clair, le temps ne court qu'après le décompte.
    const ready = !$('begin').hidden && !ended;
    const waitingLaura = !aiLive && online && !active && !ended && current.remaining_seconds >= 300;
    $('readyCard').hidden = !(ready || waitingLaura);
    if (ready) {
      $('readyStatus').textContent = 'Aura est en ligne';
      $('readyTitle').textContent = 'Aura est prête à vous écouter';
      $('readyText').textContent = 'Prenez un instant pour vous installer. Quand vous êtes prêt(e), un court compte à rebours lance l’échange.';
      $('readyNote').textContent = 'Il vous reste ' + fmtDuration(current.remaining_seconds) + ' · décompté seulement pendant l’échange';
    } else if (waitingLaura) {
      $('readyStatus').textContent = lauraStatus === 'busy' ? 'Aura termine une consultation' : 'Aura est en ligne';
      $('readyTitle').textContent = 'Aura a été prévenue';
      $('readyText').textContent = 'Elle vous accueille dans un instant. Le compte à rebours démarrera dès qu’elle sera là, rien n’est décompté d’ici là.';
      $('readyNote').textContent = 'Il vous reste ' + fmtDuration(current.remaining_seconds);
    }
    if (ready || waitingLaura) $('sessionHint').textContent = '';
    else if (!admin && !active && !ended && current.remaining_seconds > 0 && current.remaining_seconds < 300) $('sessionHint').textContent = 'Il faut au moins 5 minutes sur votre compteur pour lancer un chat. Ajoutez du temps pour commencer.';
    if (!ended && !active && !current.remaining_seconds && hasMessages) {
      $('sessionHint').textContent = 'Votre temps est écoulé. Ajoutez du temps pour ouvrir une nouvelle conversation avec Aura.';
      if (creditOffered !== selected && !ended) { creditOffered = selected; showCredit(true); }
    }
  }
  const clientWrote = () => messages.some(m => m.sender === 'client');
  function drawTimer() {
    if (!current) return;
    // Le temps ne court qu'à partir du premier message de la cliente.
    const estimate = connected && current.state === 'active' && clientWrote() ? Math.floor((Date.now() - snapshotAt) / 1000) : 0;
    const seconds = Math.max(0, serverSeconds - Math.min(estimate, 30));
    $('timer').textContent = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    $('timer').classList.toggle('low-credit', seconds < 60);
    $('timer').setAttribute('aria-label', 'Crédit restant : ' + Math.floor(seconds / 60) + ' minutes et ' + seconds % 60 + ' secondes');
    if (!admin) $('lowCredit').hidden = !(current.state === 'active' && seconds > 0 && seconds <= 60);
    if (!admin) {
      const left = idleLeft === null || current.state !== 'active' ? null : Math.max(0, idleLeft - Math.floor((Date.now() - idleAt) / 1000));
      $('idleWarning').hidden = left === null;
      if (left !== null) $('idleSeconds').textContent = String(left);
    }
  }
  function scrollBottom() { const log = $('messages'); log.scrollTop = log.scrollHeight; $('newMessages').hidden = true; }
  // Ce qui est déjà affiché : permet d'ajouter les nouveaux messages sans redessiner la liste
  // (sinon le défilement au doigt est coupé et la position de lecture saute).
  let painted = { room: null, ids: [], day: '', prevSender: '' };
  const GIFT_RE = /^\[\[cadeau:(\d+)\]\]$/, END_GIFT_RE = /^\[\[cadeau-fin:(\d+)\]\]$/;
  // Fin de consultation : minutes ajoutées au compteur pour la prochaine fois (offertes par Aura et/ou cadeau de fidélité).
  let endGiftShown = null;
  function endGift(data, fromEnd) {
    const total = (data.end_gift_seconds || 0) + (fromEnd ? data.gift_seconds || 0 : 0);
    if (!total) { if (fromEnd) $('endGift').hidden = true; return; }
    const min = Math.round(total / 60);
    $('endGift').textContent = '✦ Aura a ajouté ' + min + ' minute' + (min > 1 ? 's' : '') + ' à votre compteur pour la prochaine fois ✦'; $('endGift').hidden = false;
    if (endGiftShown !== selected + ':' + total) { endGiftShown = selected + ':' + total; celebrateGift(total); }
  }
  // Animation « +X min » au-dessus de la conversation.
  function celebrateGift(seconds) {
    if (admin) return;
    const box = $('giftToast'); const min = Math.max(1, Math.round(seconds / 60));
    $('giftPlus').textContent = '+' + min; $('giftLabel').textContent = 'Aura vous a ajouté ' + min + ' minute' + (min > 1 ? 's' : '') + ' ✦';
    box.hidden = false; box.classList.remove('show'); void box.offsetWidth; box.classList.add('show');
    $('timer').classList.add('gifted'); setTimeout(() => { box.hidden = true; box.classList.remove('show'); $('timer').classList.remove('gifted'); }, 4200);
  }
  function appendBubble(message, state, target) {
    const date = new Date(message.created_at), dateKey = date.toLocaleDateString('fr-FR');
    const later = END_GIFT_RE.exec(message.body || '');
    if (later) {
      if (!admin) return; // la cliente le découvre à la fin de la consultation
      const min = Math.round(Number(later[1]) / 60);
      const pill = document.createElement('p'); pill.className = 'chat-gift later';
      pill.textContent = '⏳ ' + min + ' minute' + (min > 1 ? 's' : '') + ' offerte' + (min > 1 ? 's' : '') + ' pour la fin de la consultation';
      target.append(pill); state.prevSender = ''; return;
    }
    const gift = GIFT_RE.exec(message.body || '');
    if (gift) {
      const min = Math.round(Number(gift[1]) / 60);
      const pill = document.createElement('p'); pill.className = 'chat-gift';
      pill.textContent = admin ? '✦ ' + min + ' minute' + (min > 1 ? 's' : '') + ' offerte' + (min > 1 ? 's' : '') + ' ✦' : '✦ Aura vous a ajouté ' + min + ' minute' + (min > 1 ? 's' : '') + ' ✦';
      target.append(pill); state.prevSender = ''; return;
    }
    if (dateKey !== state.day) { state.day = dateKey; state.prevSender = ''; const separator = document.createElement('p'); separator.className = 'chat-date'; separator.textContent = date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }); target.append(separator); }
    const bubble = document.createElement('div'); bubble.className = 'chat-bubble ' + message.sender + (admin && message.ai ? ' ai' : '') + (message.pending ? ' pending' : '') + (state.prevSender === message.sender ? ' grouped' : ''); state.prevSender = message.sender;
    const author = document.createElement('span'); author.className = 'chat-author'; author.textContent = message.sender === 'laura' ? (admin && message.ai ? 'Aura · réponse IA' : 'Aura') : admin ? current.name : 'Vous';
    const text = document.createElement('span'); text.className = 'chat-text'; text.textContent = message.body;
    const time = document.createElement('time'); time.className = 'chat-meta'; time.dateTime = message.created_at; time.textContent = date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    bubble.append(author, text, time); target.append(bubble);
  }
  function paintMessages(forceBottom = false) {
    const key = selected + JSON.stringify(messages);
    if (key === lastRender) return;
    const firstRender = !lastRender;
    lastRender = key;
    const log = $('messages');
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 100;
    const previousHeight = log.scrollHeight, previousTop = log.scrollTop, wasEmpty = !painted.ids.length;
    const ids = messages.map(m => m.id);
    const appendOnly = !loadingOlder && painted.room === selected && painted.ids.length > 0 && ids.length > painted.ids.length && painted.ids.every((id, i) => ids[i] === id);
    const fragment = document.createDocumentFragment();
    if (appendOnly) {
      const added = messages.slice(painted.ids.length);
      const incoming = added.filter(m => !m.pending && m.sender === (admin ? 'client' : 'laura')).length;
      if (incoming && document.hidden) { unread += incoming; document.title = '(' + unread + ') ' + (admin ? 'Nouveau message' : 'Aura vous a répondu') + ' · ' + baseTitle; }
      for (const message of added) { appendBubble(message, painted, fragment); const g = GIFT_RE.exec(message.body || ''); if (g) celebrateGift(Number(g[1])); }
      log.append(fragment);
    } else {
      painted = { room: selected, ids: [], day: '', prevSender: '' };
      if (!messages.length) {
        const empty = document.createElement('div'); empty.className = 'message-empty';
        const star = document.createElement('span'); star.textContent = '✧'; star.setAttribute('aria-hidden', 'true');
        const title = document.createElement('strong'); title.textContent = 'Votre conversation prend place ici.';
        const description = document.createElement('span'); description.textContent = admin ? 'Les messages apparaîtront ici après le début de l’échange.' : 'Dès qu’Aura vous accueille, vous pouvez lui écrire.';
        empty.append(star, title, description); fragment.append(empty);
      }
      for (const message of messages) appendBubble(message, painted, fragment);
      log.replaceChildren(fragment);
    }
    painted.ids = ids;
    $('older').hidden = messages.length < 500;
    if (forceBottom || firstRender || nearBottom || wasEmpty) scrollBottom();
    else {
      // La personne relit plus haut : on ne bouge pas sa position, on signale juste les nouveaux messages.
      if (!appendOnly) log.scrollTop = previousTop + (loadingOlder ? log.scrollHeight - previousHeight : 0);
      if (!loadingOlder) $('newMessages').hidden = false;
    }
  }
  let loadingOlder = false;
  function render(data, forceBottom = false) {
    current = data.room; serverSeconds = current.remaining_seconds; snapshotAt = Date.now();
    if (data.declined) declinedRoom = selected;
    if (!admin && current.state === 'ended') endGift(data, false);
    if (current.state === 'active') { idleLeft = data.idle_left ?? null; idleAt = Date.now(); if (idleLeft !== null) idleRoom = selected; }
    const combined = new Map([...olderMessages, ...data.messages].map(m => [m.id, m]));
    messages = [...combined.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    if (outgoing && outgoing.room === selected) messages.push(outgoing.message);
    for (const q of sendQueue) if (q.room === selected && !messages.some(m => m.id === q.message.id)) messages.push(q.message);
    $('typing').hidden = !data.typing;
    $('welcome').hidden = true; $('conversation').hidden = false; if (openRequested || current.state === 'active') document.body.classList.add('in-conversation');
    $('roomName').textContent = admin ? current.name : 'Aura';
    $('roomSubtitle').textContent = admin ? 'Conversation privée avec votre client' : 'Votre guidance personnelle';
    aiUi(data); notesUi(data.notes); updateControls(); paintMessages(forceBottom);
  }
  // ── Demandes de consultation (console) : grande carte Accepter / Refuser, son, vibration et notification ──
  const requestSeen = new Map(); // id → moment où la demande est apparue ici
  // Le son des demandes est toujours actif sur la console : pas d'interrupteur pour le couper.
  let audioCtx = null, bellEl = null, bellReady = false, ringTimer = null, sinceTimer = null, requestList = [];
  const CHIME = [[1318.5, 0], [987.8, 0.2], [1318.5, 0.4], [1975.5, 0.6]];
  function audio() {
    if (!audioCtx) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; try { audioCtx = new C(); audioCtx.onstatechange = soundUi; } catch { return null; } }
    if (audioCtx.state !== 'running' && audioCtx.state !== 'closed') audioCtx.resume().then(soundUi, () => {});
    return audioCtx;
  }
  // Même carillon en fichier audio : joue même quand le navigateur a mis la page en sommeil.
  function bellUrl() {
    const rate = 22050, len = Math.floor(rate * 1.8), data = new Int16Array(len);
    for (const [f, d] of CHIME) {
      const start = Math.floor(d * rate);
      for (let i = 0; i < rate * 1.15 && start + i < len; i++) {
        const t = i / rate, env = Math.min(1, t / 0.02) * Math.exp(-t * 5.5);
        data[start + i] = Math.max(-32767, Math.min(32767, data[start + i] + Math.sin(2 * Math.PI * f * t) * env * 12000));
      }
    }
    const buf = new ArrayBuffer(44 + len * 2), v = new DataView(buf), w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + len * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, len * 2, true);
    new Int16Array(buf, 44).set(data);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  // Appelé à chaque geste d'Aura : garde le son déverrouillé pour toute la session.
  function unlockSound() {
    audio();
    try {
      if (!bellEl && typeof Audio === 'function') { bellEl = new Audio(bellUrl()); bellEl.preload = 'auto'; }
      if (bellEl && !bellReady) { bellEl.muted = true; const p = bellEl.play(); if (p && p.then) p.then(() => { bellEl.pause(); bellEl.currentTime = 0; bellEl.muted = false; bellReady = true; soundUi(); }, () => { bellEl.muted = false; }); }
    } catch {}
  }
  function playBell() {
    if (!bellEl) return false;
    try { bellEl.muted = false; bellEl.currentTime = 0; const p = bellEl.play(); if (p && p.catch) p.catch(() => {}); return true; } catch { return false; }
  }
  function playOscillators(ctx) {
    const t0 = ctx.currentTime + 0.02;
    for (const [f, d] of CHIME) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.4, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 1.1);
      o.connect(g); g.connect(ctx.destination); o.start(t0 + d); o.stop(t0 + d + 1.15);
    }
  }
  // Carillon de quatre notes, assez fort pour être entendu dans la pièce. Si le navigateur a endormi le son,
  // on le réveille d'abord ; s'il refuse, on joue le fichier audio.
  async function chime() {
    const ctx = audio();
    if (ctx && ctx.state !== 'running') { try { await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 400))]); } catch {} }
    if (ctx && ctx.state === 'running') playOscillators(ctx);
    else playBell();
    soundUi();
  }
  function soundUi() {
    const b = $('soundToggle'); if (!b) return;
    const locked = !bellReady && (!audioCtx || audioCtx.state !== 'running');
    b.dataset.state = locked ? 'locked' : 'on';
    b.textContent = locked ? '🔔 Touchez ici pour activer le son des demandes' : '🔔 Son des demandes activé';
    const alert = $('soundAlert'); if (alert) alert.hidden = !locked;
  }
  // Minuteries de la console dans un worker : le navigateur ne les ralentit pas quand l'onglet est en arrière-plan.
  const bgTimer = (() => {
    try {
      if (typeof Worker !== 'function' || typeof Blob !== 'function' || !admin) return null;
      const w = new Worker(URL.createObjectURL(new Blob(['const t={};onmessage=e=>{const[i,ms]=e.data;clearTimeout(t[i]);delete t[i];if(ms>=0)t[i]=setTimeout(()=>{delete t[i];postMessage(i)},ms)}'], { type: 'text/javascript' })));
      let n = 0; const cbs = new Map();
      w.onmessage = e => { const f = cbs.get(e.data); cbs.delete(e.data); if (f) f(); };
      return { set(f, ms) { const i = ++n; cbs.set(i, f); w.postMessage([i, ms]); return i; }, clear(i) { if (cbs.delete(i)) w.postMessage([i, -1]); } };
    } catch { return null; }
  })();
  const later = (f, ms) => bgTimer ? { w: bgTimer.set(f, ms) } : { t: setTimeout(f, ms) };
  const cancelLater = h => { if (!h) return; if (h.w) bgTimer.clear(h.w); else clearTimeout(h.t); };
  function ringLoop() { ringTimer = later(() => { ringTimer = null; if (requestList.length) { chime(); try { navigator.vibrate?.([300, 120, 300]); } catch {} ringLoop(); } }, 4000); }
  // Garde l'écran allumé tant que la console est affichée, pour que le téléphone ne coupe pas le son.
  let wakeLock = null;
  async function keepAwake() {
    try { if (admin && !document.hidden && !wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener?.('release', () => { wakeLock = null; }); } } catch { wakeLock = null; }
  }
  const since = at => { const s = Math.max(0, Math.floor((Date.now() - at) / 1000)); return s < 10 ? 'à l’instant' : s < 60 ? 'il y a ' + s + ' s' : 'il y a ' + Math.floor(s / 60) + ' min' + (s % 60 ? ' ' + String(s % 60).padStart(2, '0') + ' s' : ''); };
  function requestCard(r, othersActive) {
    const card = document.createElement('article'); card.className = 'request-card';
    const bell = document.createElement('span'); bell.className = 'request-bell'; bell.setAttribute('aria-hidden', 'true'); bell.textContent = '🔔';
    const text = document.createElement('div'); text.className = 'request-text';
    const eyebrow = document.createElement('p'); eyebrow.className = 'request-eyebrow'; eyebrow.textContent = 'Nouvelle demande de consultation';
    const title = document.createElement('h2'); title.textContent = r.name + ' souhaite vous parler';
    const meta = document.createElement('p'); meta.className = 'request-meta';
    const wait = document.createElement('span'); wait.dataset.since = r.id; wait.textContent = since(requestSeen.get(r.id) || Date.now());
    meta.append(Math.floor((r.remaining_seconds || 0) / 60) + ' min de crédit · demande reçue ', wait);
    text.append(eyebrow, title, meta);
    if (othersActive) { const note = document.createElement('p'); note.className = 'request-note'; note.textContent = 'Terminez la conversation en cours pour accepter.'; text.append(note); }
    const actions = document.createElement('div'); actions.className = 'request-actions';
    const accept = document.createElement('button'); accept.type = 'button'; accept.className = 'primary-button request-accept'; accept.textContent = 'Accepter'; accept.disabled = othersActive;
    const decline = document.createElement('button'); decline.type = 'button'; decline.className = 'secondary-button request-decline'; decline.textContent = 'Refuser';
    accept.onclick = () => task(async () => {
      await select(r.id, true);
      await api(base + '/' + r.id + '/start', {});
      requestSeen.delete(r.id); await refresh();
      if (!coarse) $('message').focus();
    }, accept);
    decline.onclick = () => {
      if (!confirm('Refuser la demande de ' + r.name + ' ? Rien ne lui sera décompté.')) return;
      task(async () => { await api(base + '/' + r.id + '/decline', {}); requestSeen.delete(r.id); await refresh(); }, decline);
    };
    actions.append(accept, decline);
    card.append(bell, text, actions);
    return card;
  }
  function requestsUi(list) {
    const reqs = list.filter(r => r.requesting), now = Date.now();
    const othersActive = list.some(r => r.state === 'active');
    for (const id of [...requestSeen.keys()]) if (!reqs.some(r => r.id === id)) requestSeen.delete(id);
    const fresh = reqs.filter(r => !requestSeen.has(r.id));
    for (const r of fresh) requestSeen.set(r.id, now);
    requestList = reqs;
    const box = $('requests'); box.hidden = !reqs.length;
    document.body.classList.toggle('has-request', reqs.length > 0);
    const key = reqs.map(r => r.id + ':' + r.remaining_seconds).join() + ':' + othersActive;
    if (key !== box.dataset.key) { box.dataset.key = key; box.replaceChildren(...reqs.map(r => requestCard(r, othersActive))); }
    if (reqs.length) document.title = '🔔 Demande de ' + reqs[0].name + ' · ' + baseTitle;
    else if (String(document.title || '').startsWith('🔔')) document.title = baseTitle;
    if (fresh.length) {
      chime(); try { navigator.vibrate?.([300, 120, 300]); } catch {}
      if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        try { new Notification('Nouvelle demande de consultation', { body: fresh[0].name + ' souhaite vous parler', tag: 'aura-request', requireInteraction: true }); } catch {}
      }
    }
    // Tant qu'Aura n'a ni accepté ni refusé, ça sonne sans arrêt (toutes les 4 secondes).
    if (reqs.length && !ringTimer) ringLoop();
    if (!reqs.length && ringTimer) { cancelLater(ringTimer); ringTimer = null; }
    if (reqs.length && !sinceTimer) sinceTimer = setInterval(() => { for (const el of document.querySelectorAll('[data-since]')) el.textContent = since(requestSeen.get(el.dataset.since) || Date.now()); }, 1000);
    if (!reqs.length && sinceTimer) { clearInterval(sinceTimer); sinceTimer = null; }
  }
  // ── Notes sur la cliente : résumé de Grok (dernière conversation) + notes d'Aura, enregistrées toutes seules ──
  let notesRoom = null, notesDirty = false, notesTimer = null;
  function notesUi(n) {
    if (!admin) return; const panel = $('notesPanel');
    panel.hidden = !n; if (!n) return;
    $('notesName').textContent = current.name;
    if (notesRoom !== selected) {
      notesRoom = selected; notesDirty = false; $('notesText').value = n.notes; $('notesSaved').textContent = '';
      panel.open = !!(n.notes || n.summary) && !coarse && window.innerWidth > 760;
    } else if (!notesDirty && document.activeElement !== $('notesText')) $('notesText').value = n.notes;
    const box = $('notesSummary'); box.replaceChildren();
    if (n.summary) for (const line of n.summary.split('\n').map(l => l.trim()).filter(Boolean)) { const p = document.createElement('p'); p.textContent = line; box.append(p); }
    else { const p = document.createElement('p'); p.className = 'notes-empty'; p.textContent = 'Le résumé de Grok apparaîtra ici à la fin de sa première conversation.'; box.append(p); }
    $('notesMeta').textContent = n.summary_at ? 'résumé du ' + new Date(n.summary_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : n.notes ? 'notes' : 'aucune note';
  }
  async function saveNotes() {
    if (!notesDirty || !selected) return;
    const room = selected, value = $('notesText').value;
    clearTimeout(notesTimer); $('notesSaved').textContent = 'Enregistrement…';
    try { await api(base + '/' + room + '/notes', { notes: value }); if (room === selected && $('notesText').value === value) { notesDirty = false; $('notesSaved').textContent = 'Enregistré ✓'; } }
    catch (e) { if (room === selected) $('notesSaved').textContent = 'Non enregistré : ' + (e.message || 'réessayez'); }
  }
  // Propositions : la plus récente dans la grande carte, les précédentes restent au-dessus, inchangées, au choix d'Aura.
  let lastViews = [], latestView = null, proposalActions = null;
  function repaintProposals() {
    paintSuggestion(latestView);
    paintOlder(lastViews.filter(v => v.state === 'ready' && v.client_message_id !== latestView?.client_message_id && !setAside.has(v.client_message_id)));
  }
  function paintOlder(list) {
    const box = $('aiOlder'); if (!box) return;
    const key = list.map(d => d.client_message_id + '\u0001' + d.parts.join('\u0001')).join('|');
    if (key === olderKey) return; olderKey = key;
    box.hidden = !list.length;
    box.replaceChildren(...list.map(d => {
      const card = document.createElement('div'); card.className = 'ai-suggest ai-older-card';
      const head = document.createElement('div'); head.className = 'ai-suggest-head';
      const spark = document.createElement('span'); spark.className = 'ai-spark'; spark.setAttribute('aria-hidden', 'true'); spark.textContent = '✦';
      const title = document.createElement('strong'); title.textContent = 'Proposition pour';
      const quote = document.createElement('span'); quote.className = 'ai-older-quote';
      const asked = messages.find(m => m.id === d.client_message_id)?.body || '';
      quote.textContent = '« ' + (asked.length > 60 ? asked.slice(0, 60).trimEnd() + '…' : asked) + ' »';
      head.append(spark, title, quote);
      const body = document.createElement('div'); body.className = 'ai-suggest-body';
      for (const part of d.parts) { const p = document.createElement('p'); p.className = 'ai-bubble'; p.textContent = part; body.append(p); }
      const actions = document.createElement('div'); actions.className = 'ai-suggest-actions';
      const send = document.createElement('button'); send.type = 'button'; send.className = 'primary-button ai-send'; send.textContent = 'Envoyer';
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'secondary-button'; edit.textContent = 'Modifier';
      const drop = document.createElement('button'); drop.type = 'button'; drop.className = 'ai-link ai-dismiss'; drop.textContent = 'Supprimer';
      send.onclick = () => proposalActions?.send(d); edit.onclick = () => proposalActions?.edit(d); drop.onclick = () => proposalActions?.dismiss(d);
      actions.append(send, edit, drop); card.append(head, body, actions);
      return card;
    }));
  }
  // IA : brouillon et pause côté Aura.
  function aiUi(data) {
    if (!admin) return;
    const mode = data.ai_mode || currentAiMode;
    currentAiMode = mode;
    $('aiPanel').hidden = mode === 'off';
    $('aiPanel').classList.toggle('is-draft', mode === 'draft');
    $('aiState').textContent = current.state === 'ended' ? 'Conversation terminée' : current.ai_paused ? (mode === 'draft' ? 'Grok est coupé pour cette conversation' : 'Vous avez la main') : mode === 'auto' ? 'Bot actif · vous observez' : 'Grok propose, vous décidez';
    $('aiToggle').textContent = current.ai_paused ? (mode === 'auto' ? 'Relancer le bot' : 'Réactiver Grok') : mode === 'draft' ? 'Couper Grok ici' : 'Prendre la main';
    $('aiHint').hidden = mode === 'draft';
    $('aiHint').textContent = current.ai_paused ? 'Écrivez au client ci-dessous. Le bot restera arrêté jusqu’à votre décision de le relancer.' : mode === 'auto' ? 'Suivez les réponses en direct. Prendre la main arrête le bot sans interrompre la consultation.' : 'Vous choisissez et envoyez les réponses. Vous pouvez aussi arrêter les brouillons.';
    const on = mode === 'draft' && current.state === 'active' && !current.ai_paused;
    lastViews = on ? (data.ai_drafts || (data.ai_draft ? [data.ai_draft] : [])) : [];
    latestView = on ? data.ai_draft || null : null;
    repaintProposals();
  }
  // Carte de proposition : « Grok prépare… », puis les bulles telles qu'elles partiront, ou un échec à relancer.
  function paintSuggestion(d) {
    if (d && setAside.has(d.client_message_id)) d = null;
    suggestion = d || null;
    const key = d ? d.state + ':' + d.client_message_id + ':' + (d.parts || []).join('\u0001') : '';
    if (key === suggestKey) return;
    suggestKey = key;
    const box = $('aiSuggest');
    box.hidden = !d;
    if (!d) return;
    box.dataset.state = d.state;
    const body = $('aiSuggestBody'); body.replaceChildren();
    if (d.state === 'pending') {
      const wait = document.createElement('p'); wait.className = 'ai-wait';
      const dots = document.createElement('span'); dots.className = 'typing-dots'; dots.setAttribute('aria-hidden', 'true'); dots.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
      wait.append(dots, 'Grok prépare une réponse…'); body.append(wait);
    } else if (d.state === 'failed') {
      const p = document.createElement('p'); p.className = 'ai-failed'; p.textContent = 'Grok n’a pas pu proposer de réponse.'; body.append(p);
    } else for (const part of d.parts) { const p = document.createElement('p'); p.className = 'ai-bubble'; p.textContent = part; body.append(p); }
    $('aiRetry').hidden = d.state === 'pending';
    $('aiRetry').textContent = d.state === 'failed' ? '↻ Réessayer' : '↻ Autre proposition';
  }

  // Mobile : la conversation passe en plein écran seulement si la personne l'ouvre (ou si un échange est en cours).
  async function select(id, focus = false) {
    if (focus) openRequested = true;
    topUpOpen = false;
    // Déjà chargée (sélectionnée en arrière-plan) : on l'ouvre simplement.
    if (selected === id && current) { if (focus) { document.body.classList.add('in-conversation'); scrollBottom(); } return; }
    storeDraft(); selected = id; current = null; lastRender = ''; olderMessages = []; messages = [];
    const version = ++selectedVersion;
    const data = await api(base + '/' + id);
    if (version !== selectedVersion) return;
    connected = true; $('message').value = readDraft(id); render(data, true);
    if (!admin && !data.room.remaining_seconds && !restoredRooms.has(id)) { showCredit(true); restoredRooms.add(id); }
    else if (!admin) showCredit(false);
    $('sidebar').classList.remove('history-open'); $('historyToggle').setAttribute('aria-expanded', 'false');
    roomListKey = ''; if (focus && current.state === 'active' && !coarse) $('message').focus();
  }
  async function rooms() {
    const data = await api(base);
    if (admin) requestsUi(data);
    const key = selected + JSON.stringify(data);
    if (key !== roomListKey) {
      roomListKey = key; const list = $('rooms'); const fragment = document.createDocumentFragment();
      if (!data.length && admin) { const empty = document.createElement('p'); empty.className = 'sidebar-empty'; empty.textContent = 'Vos conversations apparaîtront ici.'; fragment.append(empty); }
      for (const room of data) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'chat-room'; b.setAttribute('aria-pressed', String(room.id === selected));
        const title = document.createElement('span'); title.className = 'room-title'; title.textContent = admin ? room.name : 'Avec Aura';
        const date = document.createElement('span'); date.className = 'room-date'; date.textContent = new Date(room.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
        const state = document.createElement('span'); state.className = 'room-state ' + room.state; state.textContent = STATE_LABEL[room.state] || 'En pause';
        b.append(title, date, state); b.onclick = () => task(async () => { await select(room.id, true); await rooms(); }); fragment.append(b);
      }
      list.replaceChildren(fragment);
    }
    if (!selected && data.length) await select(data[0].id);
  }
  async function presence() { await api('/api/chat/admin/presence', { status: mode }); }
  // Accueil de /chat : le texte suit le statut d’Aura (en ligne · en consultation · hors ligne).
  const WELCOME = {
    online: { pill: 'En ligne maintenant', title: 'Aura est là pour vous.', lead: 'Elle est en ligne et disponible tout de suite pour un échange personnel, pour faire le point sur ce qui vous tient à cœur.', step: 'Le compteur démarre quand Aura vous accueille.', note: 'Le temps d’attente n’est pas décompté.' },
    busy: { pill: 'En consultation', title: 'Aura termine une consultation.', lead: 'Elle est avec une autre personne en ce moment. Préparez votre conversation : elle vous accueille dès qu’elle est libre.', step: 'Le compteur ne démarre qu’au moment où Aura vous accueille.', note: 'Votre attente n’est jamais décomptée.' },
    offline: { pill: 'Hors ligne', title: 'Aura n’est pas en ligne pour le moment.', lead: 'Revenez un peu plus tard pour échanger avec elle en direct.', step: 'Dès qu’Aura est en ligne, vous pourrez lui écrire depuis cette page.', note: '' },
  };
  function welcome(status) {
    const w = WELCOME[status]; if (admin || !w || !$('welcomeStatus')) return;
    $('welcomeStatus').hidden = false; $('welcomeStatus').dataset.status = status;
    $('welcomeStatusText').textContent = w.pill; $('welcomeTitle').textContent = w.title;
    $('welcomeLead').innerHTML = w.lead; $('welcomeStep3').textContent = w.step;
    $('welcomeNote').textContent = w.note; $('welcomeNote').hidden = !w.note;
  }
  async function refresh() {
    if (polling || loadingOlder) return;
    polling = true;
    try {
      const status = await api('/api/chat/status'); connected = status.enabled; pollFailures = 0; aiOn = !!status.ai; aiLive = !!status.ai_live;
      if (admin) { $('lauraStatus').disabled = !status.enabled; if (status.enabled) {
        // Le statut est celui enregistré sur le serveur : ouvrir la console ne le change pas.
        if (!synced) { mode = (await api('/api/chat/admin/presence')).status; available = mode !== 'offline'; synced = true;
          for (const r of document.getElementsByName('lauraStatus')) r.checked = r.value === mode; }
        await api('/api/chat/admin/heartbeat', {}); status.available = available; status.status = mode; } }
      online = status.available; lauraStatus = status.status || (online ? 'online' : 'offline');
      $('presenceDot').classList.toggle('online', lauraStatus === 'online');
      $('presenceDot').classList.toggle('busy', lauraStatus === 'busy');
      if (status.enabled) welcome(lauraStatus);
      $('status').textContent = !status.enabled ? 'Le chat ouvrira prochainement.'
        : admin ? { online: 'Vous êtes en ligne : le site l’annonce à vos clients.', busy: 'Vous êtes affichée « en consultation ».', offline: 'Vous êtes hors ligne.' }[lauraStatus]
        : { online: 'Aura est en ligne', busy: 'Aura est en consultation. Préparez votre conversation : elle vous accueille dès qu’elle est libre.', offline: 'Aura est hors ligne pour le moment.' }[lauraStatus];
      if (!status.enabled) { if (current) updateControls(); return; }
      if (!admin) { $('newRoom').hidden = !online; $('loginGate').hidden = true; }
      const id = selected, version = selectedVersion;
      // Le client est en train d'écrire : le serveur ne le considère pas comme absent.
      const typing = !admin && current?.state === 'active' && Date.now() - typedAt < 8000 ? '?typing=1' : '';
      const [, data] = await Promise.all([rooms(), id ? api(base + '/' + id + typing) : null]);
      if (data && version === selectedVersion && id === selected) render(data);
    } catch (e) {
      // Compte obligatoire : sans connexion, on invite à se connecter au lieu d’afficher une erreur.
      if (e.login && !admin) { $('loginGate').hidden = false; $('newRoom').hidden = true; $('status').textContent = online ? 'Aura est disponible. Connectez-vous pour lui écrire.' : 'Connectez-vous pour retrouver vos conversations.'; return; }
      // Un appel raté de temps en temps ne se voit pas : on ne signale qu'une vraie coupure (3 échecs de suite).
      if (++pollFailures < 3 && navigator.onLine !== false) return;
      connected = false; $('presenceDot').classList.remove('online');
      $('status').textContent = 'Reconnexion en cours…';
      if (current) updateControls();
      if (!current) showError(e);
    } finally { polling = false; }
  }
  $('historyToggle').onclick = () => { const open = $('sidebar').classList.toggle('history-open'); $('historyToggle').setAttribute('aria-expanded', String(open)); };
  if (admin) {
    $('aiToggle').onclick = () => task(async () => {
      if (!current || current.state !== 'active') return;
      const id = selected, version = ++selectedVersion;
      const data = await api(base + '/' + id + '/ai', { paused: !current.ai_paused });
      if (id === selected && version === selectedVersion) { render(data); if (current.ai_paused) $('message').focus(); }
    });
    // Propositions de Grok : l'écran réagit tout de suite, le serveur confirme derrière.
    const draftAction = (d, action, onError) => {
      const room = selected, key = d?.client_message_id + ':' + action; if (!d || !room || draftInFlight.has(key)) return;
      draftInFlight.add(key); clearError();
      (async () => {
        try {
          const data = await api(base + '/' + room + '/draft-' + action, { client_message_id: d.client_message_id });
          if (outgoing?.message.id === 'pending-draft-' + d.client_message_id) outgoing = null; // la vraie bulle remplace la bulle provisoire
          if (room === selected) { render(data, action === 'send'); schedule(); }
        } catch (e) { onError?.(); await refresh(); throw e; }
      })().catch(showError).finally(() => { draftInFlight.delete(key); });
    };
    const sendProposal = d => {
      if (!d || d.state !== 'ready' || draftInFlight.has(d.client_message_id + ':send')) return;
      outgoing = { room: selected, message: { id: 'pending-draft-' + d.client_message_id, sender: 'laura', body: d.parts[0], created_at: new Date().toISOString(), pending: true } };
      messages = [...messages, outgoing.message]; paintMessages(true); setAside.add(d.client_message_id); repaintProposals();
      draftAction(d, 'send', () => { setAside.delete(d.client_message_id); outgoing = null; messages = messages.filter(m => !m.pending); paintMessages(); });
    };
    const editProposal = d => {
      if (!d || d.state !== 'ready') return;
      setAside.add(d.client_message_id); repaintProposals();
      const box = $('message'); box.value = (box.value.trim() ? box.value.trimEnd() + '\n' : '') + d.parts.join('\n'); storeDraft(); updateInput(); box.focus(); box.setSelectionRange(box.value.length, box.value.length);
    };
    const dismissProposal = d => { if (!d) return; setAside.add(d.client_message_id); repaintProposals(); draftAction(d, 'dismiss', () => setAside.delete(d.client_message_id)); };
    proposalActions = { send: sendProposal, edit: editProposal, dismiss: dismissProposal };
    $('aiSend').onclick = () => sendProposal(suggestion);
    $('aiEdit').onclick = () => editProposal(suggestion);
    $('aiDismiss').onclick = () => dismissProposal(suggestion);
    $('aiRetry').onclick = () => { const d = suggestion; if (!d) return; paintSuggestion({ state: 'pending', client_message_id: d.client_message_id }); draftAction(d, 'retry'); };
    // Ctrl/Cmd + Entrée : envoie la proposition quand la zone de saisie est vide.
    document.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && suggestion?.state === 'ready' && !$('message').value.trim()) { e.preventDefault(); $('aiSend').onclick(); } });
    for (const input of document.getElementsByName('lauraStatus')) input.onchange = () => task(async () => {
      const previous = mode; mode = input.value; available = mode !== 'offline';
      try { await presence(); await refresh(); } catch (e) { mode = previous; available = mode !== 'offline'; for (const r of document.getElementsByName('lauraStatus')) r.checked = r.value === mode; throw e; }
    });
    // Offrir des minutes : Aura choisit « maintenant » (le compteur monte tout de suite) ou « à la fin »
    // (ajoutées au compteur pour la prochaine fois). Seul le bouton attend : Aura continue d'écrire.
    const giftLabel = () => { const m = Number($('giftMinutes').value); return m + ' minute' + (m > 1 ? 's' : ''); };
    const closeGift = () => { $('giftChoice').hidden = true; $('gift').setAttribute('aria-expanded', 'false'); };
    $('gift').onclick = e => {
      e.stopPropagation(); const open = $('giftChoice').hidden;
      $('giftChoiceMin').textContent = giftLabel(); $('giftEnd').hidden = !current?.user_id;
      $('giftChoice').hidden = !open; $('gift').setAttribute('aria-expanded', String(open));
    };
    document.addEventListener('click', e => { if (!$('giftChoice').hidden && !$('giftChoice').contains(e.target)) closeGift(); });
    const giveMinutes = async (when, btn) => {
      const room = selected, gift = $('gift'); if (!room || gift.disabled) return;
      closeGift(); const label = gift.textContent; gift.disabled = true; gift.textContent = '…';
      try { const data = await api(base + '/' + room + '/gift', { minutes: Number($('giftMinutes').value), when }); if (room === selected) render(data); gift.textContent = when === 'end' ? '✓ Pour la fin' : '✓ Offert'; await pause(1500); }
      catch (e) { showError(e); }
      finally { gift.textContent = label; gift.disabled = false; }
    };
    $('giftNow').onclick = () => giveMinutes('now');
    $('giftEnd').onclick = () => giveMinutes('end');
    soundUi();
    // Le navigateur n'autorise le son qu'après un geste d'Aura : le premier toucher l'active.
    // Chaque geste d'Aura (toucher, clic, touche) garde le son déverrouillé ; le retour sur l'onglet le réveille.
    for (const ev of ['pointerdown', 'touchstart', 'keydown']) document.addEventListener(ev, unlockSound, true);
    const wake = () => { if (audioCtx) audio(); soundUi(); keepAwake(); };
    document.addEventListener('visibilitychange', wake); window.addEventListener('focus', wake); window.addEventListener('pageshow', wake);
    keepAwake();
    $('soundToggle').onclick = () => {
      unlockSound(); setTimeout(chime, 150);
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
      soundUi();
    };
    if ($('soundAlert')) $('soundAlert').onclick = () => $('soundToggle').onclick();
    $('notesText').addEventListener('input', () => { notesDirty = true; $('notesSaved').textContent = ''; clearTimeout(notesTimer); notesTimer = setTimeout(saveNotes, 1200); });
    $('notesText').addEventListener('blur', saveNotes);
    $('start').onclick = () => task(async () => { await api(base + '/' + selected + '/start', {}); await refresh(); if (!coarse) $('message').focus(); }, $('start'));
  } else {
    $('showCredit').onclick = () => showCredit($('creditPanel').hidden);
    $('newRoom').onsubmit = e => { e.preventDefault(); task(async () => { if (!online) throw new Error('Aura est actuellement indisponible.'); const room = await api(base, { name: $('name').value }); openRequested = true; await select(room.id); await rooms(); }, $('newRoom').querySelector('button')); };
    $('buy').onclick = () => task(async () => { storeDraft(); const result = await api(base + '/' + selected + '/checkout', { minutes: Number($('minutes').value) });
      // Stripe Checkout opens at the top level, including from the site’s chat window.
      if (embedded) parent.postMessage({ type: 'aura-chat-checkout', url: result.url }, location.origin); else location.assign(result.url);
    }, $('buy'));
  }
  const pause = ms => new Promise(r => setTimeout(r, ms));
  // Aura accepte la demande : 5 à 10 s d'attente avant le décompte (rien n'est décompté).
  async function accepting() {
    const box = $('countdown');
    box.hidden = false; box.classList.remove('tick', 'go'); box.classList.add('wait');
    $('countdownNum').textContent = '…';
    $('countdownText').textContent = 'Patientez quelques secondes, Aura accepte votre demande de chat…';
    await pause(5000 + Math.floor(Math.random() * 5001));
    box.classList.remove('wait');
  }
  const STEPS = ['Aura a accepté ✦ Installez-vous confortablement…', 'Respirez profondément.', 'Pensez à ce que vous voulez savoir.', 'Aura se connecte à votre énergie.', 'C’est presque à vous…'];
  async function countdown() {
    const box = $('countdown');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    box.hidden = false; box.classList.remove('go');
    for (let n = 5; n >= 1; n--) {
      box.classList.remove('tick'); void box.offsetWidth; box.classList.add('tick');
      $('countdownNum').textContent = String(n); $('countdownText').textContent = STEPS[5 - n];
      await pause(1000);
    }
  }
  async function go() {
    const box = $('countdown');
    box.hidden = false; box.classList.remove('tick'); box.classList.add('go');
    $('countdownNum').textContent = '✦'; $('countdownText').textContent = 'C’est parti ! Vous pouvez écrire, Aura arrive.';
    await pause(1600);
    box.hidden = true; box.classList.remove('go');
  }
  // Acceptation d'Aura puis décompte (aucun temps décompté), puis « C'est parti » affiché pendant que l'échange démarre.
  async function startExchange(room) {
    starting = true;
    try {
      await accepting();
      await countdown();
      const shown = go();
      try { await api(base + '/' + room + '/begin', {}); }
      catch (e) { $('countdown').hidden = true; throw e; }
      endedRoom = null; await refresh(); await shown;
    } finally { starting = false; }
    $('message').focus();
  }
  // 5 minutes minimum pour lancer un chat : sinon, une fenêtre explique et propose d'ajouter du temps.
  const MIN_START_SECONDS = 300;
  function showMinTime(show) { $('minTime').hidden = !show; if (show) $('minTimeBuy').focus(); }
  if (!admin) {
    $('minTimeClose').onclick = () => showMinTime(false);
    if ($('welcomeGiftClose')) $('welcomeGiftClose').onclick = () => { $('welcomeGift').hidden = true; };
    $('minTimeBuy').onclick = () => { showMinTime(false); showCredit(true); };
    $('minTime').addEventListener('keydown', (e) => { if (e.key === 'Escape') showMinTime(false); });
  }
  if (!admin) $('begin').onclick = () => {
    if (!current || (current.remaining_seconds || 0) < MIN_START_SECONDS) { showMinTime(true); return; }
    task(async () => {
      try { await startExchange(selected); }
      catch (e) { if (/5 minutes/.test(e.message)) { showMinTime(true); return; } throw e; }
    }, $('begin'));
  };
  if (!admin) {
    // Terminer : fenêtre de confirmation, puis fin définitive côté serveur.
    $('end').onclick = () => { $('endConfirm').hidden = false; $('endConfirmBtn').focus(); };
    $('endCancel').onclick = () => { closeAfterEnd = false; $('endConfirm').hidden = true; $('end').focus(); };
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('endConfirm').hidden) { e.preventDefault(); closeAfterEnd = false; $('endConfirm').hidden = true; } });
    $('endConfirmBtn').onclick = () => {
      const room = selected;
      task(async () => {
        const data = await api(base + '/' + room + '/end', {});
        endGift(data, true);
        if (data.ended_pending) endedRoom = room;
        $('endConfirm').hidden = true;
        if (room === selected) render(data);
        // Fin demandée en fermant la fenêtre du site : on la ferme une fois la conversation terminée.
        if (closeAfterEnd && embedded) { closeAfterEnd = false; parent.postMessage({ type: 'aura-chat-closed' }, location.origin); }
        await rooms();
      }, $('endConfirmBtn'));
    };
    // Recharger depuis l'écran de fin : l'offre s'ouvre, le paiement crédite le compte.
    $('endTopUp').onclick = () => { topUpOpen = true; showCredit(true); $('creditPanel').scrollIntoView?.({ block: 'nearest' }); };
    $('endNew').onclick = () => { topUpOpen = false; const form = $('newRoom'); if (form.requestSubmit) form.requestSubmit(); else form.onsubmit({ preventDefault() {} }); };
    $('lowCreditBuy').onclick = () => showCredit(true);
  }
  $('backToList').onclick = () => { openRequested = false; document.body.classList.remove('in-conversation'); };
  $('stop').onclick = () => task(async () => { await api(base + '/' + selected + '/stop', {}); await refresh(); }, $('stop'));
  $('message').addEventListener('input', () => {
    storeDraft(); updateInput();
    // Il écrit : la relance d'Aura est levée tout de suite (le serveur est prévenu au prochain échange).
    typedAt = Date.now(); if (idleLeft !== null) { idleLeft = null; idleRoom = null; if (current) drawTimer(); }
  });
  $('message').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); if (!$('sendButton').disabled) $('send').requestSubmit(); } });
  $('send').onsubmit = e => { e.preventDefault();
    const body = $('message').value.trim(); if (!body || !selected || current?.state !== 'active' || observingBot()) return;
    const room = selected, request_id = crypto.randomUUID();
    const message = { id: 'pending-' + request_id, sender: admin ? 'laura' : 'client', body, created_at: new Date().toISOString(), pending: true };
    sendQueue.push({ room, body, request_id, message, tries: 0 });
    messages = [...messages, message]; paintMessages(true);
    $('message').value = ''; storeDraft(); updateInput(); if (!coarse) $('message').focus();
    pumpSends();
  };
  async function pumpSends() {
    if (pumping) return; pumping = true;
    try {
      while (sendQueue.length) {
        const item = sendQueue[0];
        try { await api(base + '/' + item.room + '/messages', { body: item.body, request_id: item.request_id }); sendQueue.shift(); }
        catch (err) {
          // Coupure passagère : nouvel essai tout seul, avec le même identifiant (jamais de message en double).
          const transient = !err.status || err.status === 429 || err.status >= 500;
          if (transient && ++item.tries < 8) { await pause(Math.min(4000, 700 * item.tries)); continue; }
          sendQueue.shift(); messages = messages.filter(m => m.id !== item.message.id); paintMessages();
          // Le texte n'est jamais perdu : il revient dans la zone de saisie.
          if (item.room === selected) { const box = $('message'); box.value = item.body + (box.value.trim() ? '\n' + box.value : ''); storeDraft(); updateInput(); }
          showError(err);
        }
      }
    } finally { pumping = false; }
    await refresh(); schedule();
  }
  async function loadOlder() {
    const first = messages[0]; if (!first) return [];
    const id = selected;
    const items = await api(base + '/' + id + '/history?before=' + encodeURIComponent(first.created_at) + '&before_id=' + encodeURIComponent(first.id));
    if (id !== selected) return [];
    olderMessages = [...items, ...messages]; render({ room: current, messages });
    if (!items.length) $('older').hidden = true;
    return items;
  }
  $('older').onclick = () => task(async () => { loadingOlder = true; try { await loadOlder(); } finally { loadingOlder = false; } }, $('older'));
  $('newMessages').onclick = scrollBottom;
  $('messages').addEventListener('scroll', () => { const log = $('messages'); const gap = log.scrollHeight - log.scrollTop - log.clientHeight; stuck = gap < 100; if (gap < 80) $('newMessages').hidden = true; });
  // Clavier du téléphone ouvert ou fermé : la conversation reste collée au dernier message.
  const keepBottom = () => { if (stuck && current) requestAnimationFrame(scrollBottom); };
  window.visualViewport?.addEventListener('resize', keepBottom); window.addEventListener('resize', keepBottom);
  function schedule() {
    if (pollTimer && typeof pollTimer === 'object') cancelLater(pollTimer); else clearTimeout(pollTimer);
    // Console d'Aura : même en arrière-plan, on regarde les demandes toutes les 5 s.
    const delay = admin ? (current?.state === 'active' ? (suggestion?.state === 'pending' ? 600 : 1500) : 5000) : document.hidden ? 15000 : current?.state === 'active' ? 1500 : 5000;
    const run = async () => { await refresh(); schedule(); };
    pollTimer = admin ? later(run, delay) : setTimeout(run, delay);
  }
  async function init() {
    if (!admin) {
      const payment = new URLSearchParams(location.search).get('payment');
      if (payment) try { const result = await api('/api/chat/payment', { session_id: payment }); if (!result.paid) showError(new Error('Paiement en attente de confirmation.')); else { window.history.replaceState({}, '', location.pathname + (embedded ? '?embed=1' : '')); openRequested = true; await select(result.room_id); if (result.welcome && $('welcomeGift')) $('welcomeGift').hidden = false; } } catch (e) { showError(e); }
    }
    await refresh(); schedule(); setInterval(drawTimer, 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { unread = 0; document.title = baseTitle; refresh().then(schedule); } });
    window.addEventListener('online', refresh);
    window.addEventListener('offline', () => { connected = false; if (current) updateControls(); });
  }
  if (embedded) {
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); parent.postMessage({ type: 'aura-chat-request-close' }, location.origin); } });
    window.addEventListener('message', event => {
      if (event.origin !== location.origin || event.source !== parent || event.data?.type !== 'aura-chat-pause-and-close') return;
      // Fermer pendant un échange le terminerait (pas de reprise) : on demande d'abord confirmation.
      if (!admin && selected && current?.state === 'active') {
        closeAfterEnd = true; $('endConfirm').hidden = false; $('endConfirmBtn').focus();
        parent.postMessage({ type: 'aura-chat-close-failed' }, location.origin); // la fenêtre reste ouverte
        return;
      }
      parent.postMessage({ type: 'aura-chat-closed' }, location.origin);
    });
  }
  init();
})();
