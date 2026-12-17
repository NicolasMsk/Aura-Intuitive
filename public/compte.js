(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const state = { data: null, filter: 'all', letterOpen: false };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const euros = (cents) => (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: cents % 100 ? 2 : 0 });
  const longDate = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const shortDate = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });
  const perMinute = (p) => (p.price_cents / p.minutes / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
  const duration = (sec) => { sec = Math.abs(sec); const m = Math.floor(sec / 60), s = sec % 60; return s ? `${m} min ${String(s).padStart(2, '0')}` : `${m} min`; };

  async function api(path, body) {
    const res = await fetch('/api/account' + path, body === undefined
      ? { credentials: 'same-origin' }
      : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'La connexion a échoué. Vérifiez votre réseau puis réessayez.');
    return json;
  }

  function showGift() {
    const d = $('#giftDialog'); if (!d) return;
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  }

  function flash(message, type = 'ok') {
    const el = $('#flash');
    el.textContent = message; el.className = `flash ${type}`; el.hidden = false;
    clearTimeout(flash.t); flash.t = setTimeout(() => { el.hidden = true; }, 8000);
  }

  async function submitting(form, fn) {
    const btn = form.querySelector('button[type=submit]');
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Un instant…';
    try {
      const fd = new FormData(form);
      const values = Object.fromEntries(fd);
      form.querySelectorAll('input[type=checkbox]').forEach((c) => { values[c.name] = c.checked; });
      await fn(values);
    } finally { btn.disabled = false; btn.textContent = label; }
  }

  /* ── Visiteur ── */
  function showForm(which) {
    for (const f of ['login', 'register', 'forgot']) $(`#${f}Form`).hidden = f !== which;
    $('#tabLogin').setAttribute('aria-selected', String(which === 'login'));
    $('#tabRegister').setAttribute('aria-selected', String(which === 'register'));
    $('#authError').hidden = true;
  }
  const authError = (msg) => { const el = $('#authError'); el.textContent = msg; el.hidden = false; };
  $('#tabLogin').addEventListener('click', () => showForm('login'));
  $('#tabRegister').addEventListener('click', () => showForm('register'));
  $('#showForgot').addEventListener('click', () => showForm('forgot'));
  $('#backToLogin').addEventListener('click', () => showForm('login'));

  $('#loginForm').addEventListener('submit', (e) => { e.preventDefault(); submitting(e.target, async (v) => {
    try { await api('/login', v); await load(); await resumeIntent(); } catch (err) { authError(err.message); }
  }); });
  $('#registerForm').addEventListener('submit', (e) => { e.preventDefault(); submitting(e.target, async (v) => {
    if (!v.cgv) { authError('Cochez la case pour accepter les conditions générales de vente.'); return; }
    try { const r = await api('/register', v); await load(); flash(r && r.gifts ? `Votre espace est créé. ${r.gifts === 1 ? 'Une consultation offerte vous attend' : r.gifts + ' consultations offertes vous attendent'} : écrivez votre question quand vous le souhaitez.` : 'Votre espace est créé. Un e-mail de bienvenue vient de partir.'); await resumeIntent(); }
    catch (err) { authError(err.message); }
  }); });
  $('#forgotForm').addEventListener('submit', (e) => { e.preventDefault(); submitting(e.target, async (v) => {
    try { const r = await api('/forgot', v); showForm('login'); flash(r.message); } catch (err) { authError(err.message); }
  }); });

  /* ── Ce qu'elle a : consultations réglées ou offertes dont la question n'est pas encore écrite ── */
  function offer(id) { return state.data.packages.find((p) => p.id === id); }
  const unused = (service) => (state.data.consultations || []).filter((c) => c.status === 'paid' && c.form_url && c.service === service);

  /* ── Vos services : ce qu'elle a et l'action la plus utile, pour chacun des 3 services ── */
  function renderWallet() {
    const d = state.data;
    const sec = d.user.balance_seconds, min = Math.floor(sec / 60), rest = sec % 60;
    // Son chat : avec du temps, le solde et « Écrire à Aura » ; sans temps, les packs dans la carte, et pas de bloc « Ajouter du temps ».
    // 5 minutes minimum pour lancer un chat : en dessous, on propose les packs comme si elle n'avait rien.
    const hasTime = sec >= 300;
    $('#chatLow').hidden = !(sec > 0 && !hasTime);
    $('#chatLow').textContent = `Il vous reste ${duration(sec)}. Il faut au moins 5 minutes sur votre compteur pour lancer un chat avec Aura.`;
    $('#haveChat').innerHTML = `<strong>${min.toLocaleString('fr-FR')}</strong> min${rest ? ` ${String(rest).padStart(2, '0')} s` : ''}<span>de chat disponibles</span>`;
    $('#chatBalance').hidden = !hasTime;
    $('#chatBuyTop').hidden = hasTime;
    $('#chatBuyMore').hidden = !hasTime;
    for (const [key, service, pkgIds] of [['OuiNon', 'Réponse Oui / Non', ['oneshot_ouinon']], ['Ressenti', 'Consultation Ressenti', ['oneshot_ressenti_fidelite', 'oneshot_ressenti']]]) {
      const ready = unused(service), gifts = ready.filter((c) => !Number(c.amount)).length;
      const detail = !ready.length ? 'à commander quand vous voulez'
        : gifts === ready.length ? (gifts > 1 ? 'offertes par Aura' : 'offerte par Aura')
        : gifts ? `dont ${gifts} offerte${gifts > 1 ? 's' : ''}` : (ready.length > 1 ? 'déjà réglées' : 'déjà réglée');
      $('#have' + key).innerHTML = `<strong>${ready.length}</strong> ${ready.length > 1 ? 'disponibles' : 'disponible'}<span>${detail}</span>`;
      const pk = pkgIds.map(offer).find(Boolean);
      $('#act' + key).innerHTML = ready.length
        ? `<a class="btn btn-gold" href="${esc(ready[0].form_url)}">Écrire ma question</a>`
        : pk ? `<button class="btn btn-gold" type="button" data-package="${esc(pk.id)}">Commander · ${euros(pk.price_cents)}</button>${pk.id.endsWith('fidelite') ? '<span class="wallet-note">tarif fidélité, au lieu de 10 €</span>' : ''}` : '';
    }
  }

  /* ── Ce qui l'attend : consultations réglées ou offertes dont la question reste à écrire ── */
  function renderTodo() {
    const el = $('#todo');
    const ready = ['Réponse Oui / Non', 'Consultation Ressenti'].flatMap((s) => unused(s));
    el.hidden = !ready.length;
    el.innerHTML = ready.length ? `<h2 class="todo-title">À faire</h2>` + ready.map((c) => `<div class="todo-item"><span class="todo-icon" aria-hidden="true">${c.service.includes('Ressenti') ? '☾' : '✉'}</span>
      <div class="todo-what"><span class="todo-name">${esc(c.service)}</span><span class="todo-kicker">${Number(c.amount) ? 'Déjà réglée' : 'Offerte par Aura'}, écrivez votre question quand vous voulez</span></div>
      <a class="btn btn-gold" href="${esc(c.form_url)}">Écrire ma question</a></div>`).join('') : '';
  }

  /* ── La lettre : sa réponse en préparation, ou la dernière guidance d'Aura ── */
  function renderLetter() {
    const d = state.data, el = $('#letter');
    el.hidden = false;
    const cons = d.consultations;
    const waiting = cons.find((c) => c.status === 'submitted');
    const answered = cons.filter((c) => c.status === 'answered' && c.response).sort((a, b) => (b.answered_at || '').localeCompare(a.answered_at || ''))[0];
    const ready = unused('Consultation Ressenti')[0];
    const again = offer('oneshot_ressenti_fidelite') || offer('oneshot_ressenti');
    const againPrice = again ? (again.id.endsWith('fidelite') ? `${euros(again.price_cents)} au lieu de <s>8 €</s>` : euros(again.price_cents)) : '';

    if (waiting) {
      el.innerHTML = `<p class="letter-kicker">Envoyée le ${longDate(waiting.submitted_at || waiting.created_at)}</p><h2>Aura prépare votre réponse</h2>
        ${waiting.message ? `<blockquote>${esc(waiting.message)}</blockquote>` : ''}
        <p class="letter-body">Vous la recevrez par e-mail. Elle apparaîtra aussi ici, dans votre journal.</p>`;
    } else if (answered) {
      el.innerHTML = `<p class="letter-kicker">Sa dernière guidance, le ${longDate(answered.answered_at || answered.created_at)}</p><h2>${esc(answered.service)}</h2>
        <blockquote id="letterQuote" class="${state.letterOpen ? 'open' : ''}">${esc(answered.response)}</blockquote><p class="sign">Aura</p>
        <div class="letter-actions">
          ${ready ? `<a class="btn btn-gold" href="${esc(ready.form_url)}">Poser une nouvelle question</a>`
            : again ? `<button class="btn btn-gold" type="button" data-package="${esc(again.id)}">Poser une nouvelle question</button><span class="price-note">${againPrice}</span>` : ''}
          <button class="link" type="button" id="toggleLetter">${state.letterOpen ? 'Réduire' : 'Lire en entier'}</button>
        </div>`;
    } else {
      el.hidden = true; el.innerHTML = '';
    }
    const t = $('#toggleLetter');
    if (t) t.addEventListener('click', () => { state.letterOpen = !state.letterOpen; renderLetter(); });
  }

  /* ── Offres ── */
  function renderOffers() {
    const p = state.data.packages;
    const minutePacks = p.filter((x) => x.kind === 'minutes').sort((a, b) => a.minutes - b.minutes);
    const welcome = !!state.data.welcome_offer;
    // Un seul repère par tuile : l'offre de bienvenue si elle existe, sinon le meilleur tarif.
    const WELCOME_BONUS = 3;
    const offers = minutePacks.map((x) => {
      const gift = welcome ? WELCOME_BONUS : 0;
      const total = x.minutes + gift;
      return { x, gift, total, ppm: x.price_cents / total };
    });
    const ppmText = (c) => (c / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
    const minuteCards = offers.map(({ x, gift, total, ppm }) => {
      const flag = gift ? 'Offre de bienvenue' : '';
      const label = `${total} minutes pour ${euros(x.price_cents)}${gift ? `, dont ${gift} offertes` : ''}, soit ${ppmText(ppm)} la minute`;
      return `<li class="${gift ? 'welcome' : flag ? 'best' : ''}"><button type="button" data-package="${esc(x.id)}" aria-label="${esc(label)}">
        ${flag ? `<span class="tile-flag${gift ? ' tile-flag--welcome' : ''}">${flag}</span>` : ''}
        <span class="tile-min">${total}<small> min</small></span>
        ${gift ? `<span class="tile-gift">dont ${gift} min offertes</span>` : ''}
        <span class="tile-price"><span class="price">${euros(x.price_cents)}</span></span>
        <span class="desc">soit ${ppmText(ppm)} / min</span>
        <span class="tile-cta" aria-hidden="true">Choisir</span></button></li>`;
    }).join('');
    $('#minuteOffers').innerHTML = minuteCards;
    $('#minuteOffersTop').innerHTML = minuteCards;
    $('#minuteOffersMore').innerHTML = minuteCards;
    const loyal = p.find((x) => x.id === 'oneshot_ressenti_fidelite');
    // Consultations déjà réglées ou offertes, question pas encore écrite : on les utilise au lieu de repayer.
    $('#oneShotOffers').innerHTML = p.filter((x) => x.kind === 'one_shot' && !(loyal && x.id === 'oneshot_ressenti')).map((x) => {
      const service = x.id.startsWith('oneshot_ressenti') ? 'Consultation Ressenti' : 'Réponse Oui / Non';
      const ready = unused(service);
      if (ready.length) {
        return `<li class="featured"><a class="tile-link" href="${esc(ready[0].form_url)}"><span class="tile-flag">${ready.length} disponible${ready.length > 1 ? 's' : ''}</span>
        <span class="name">${esc(service)}</span>
        <span class="price">${Number(ready[0].amount) ? 'Déjà réglée' : 'Offerte'}</span>
        <span class="desc">Écrivez votre question quand vous le souhaitez.</span>
        <span class="tile-cta" aria-hidden="true">Écrire ma question</span></a></li>`;
      }
      const featured = x.id === 'oneshot_ressenti_fidelite';
      return `<li class="${featured ? 'featured' : ''}"><button type="button" data-package="${esc(x.id)}">${featured ? '<span class="tile-flag">Tarif fidélité</span>' : ''}
        <span class="name">${esc(featured ? 'Consultation Ressenti' : x.name)}</span>
        <span class="price">${featured ? '<s>8 €</s>' : ''}${euros(x.price_cents)}</span>
        <span class="desc">${esc(x.description)}</span></button></li>`;
    }).join('');
  }

  /* ── Journal ── */
  const statusLabel = { paid: 'Question à écrire', submitted: 'En préparation', answered: 'Répondue' };
  function renderJournal() {
    const d = state.data;
    const names = Object.fromEntries(d.packages.map((p) => [p.id, p.kind === 'minutes' ? `${p.minutes} minutes de chat` : p.name.replace(' — fidélité', '')]));
    names.oneshot_ressenti = names.oneshot_ressenti || 'Consultation Ressenti';
    names.oneshot_ressenti_fidelite = 'Consultation Ressenti (fidélité)';
    const items = [
      ...d.consultations.map((c) => ({ type: 'consultation', id: 'c-' + c.id, at: c.created_at, html: `
        <time datetime="${esc(c.created_at)}">${shortDate(c.created_at)}</time>
        <div><div class="what">${esc(c.service)}<span class="status ${esc(c.status)}">${statusLabel[c.status] || esc(c.status)}</span></div></div>
        <div class="value">${euros(Math.round(Number(c.amount) * 100))}</div>
        ${c.form_url ? `<div class="act"><a href="${esc(c.form_url)}">Écrire ma question</a></div>` : ''}
        ${c.message || c.response ? `<details${c.response ? '' : ' open'}><summary>${c.response ? 'Relire la question et la réponse' : 'Ma question'}</summary>
          ${c.message ? `<div class="quote plain">${esc(c.message)}</div>` : ''}${c.response ? `<div class="quote">${esc(c.response)}</div>` : ''}</details>` : ''}` })),
      ...d.chat_sessions.map((s) => ({ type: 'chat', id: 'chat-' + s.id, at: s.created_at, html: `
        <time datetime="${esc(s.created_at)}">${shortDate(s.created_at)}</time>
        <div><div class="what">Chat avec Aura</div><div class="detail">${s.state === 'active' ? 'En cours' : s.used_seconds ? 'Échange terminé' : 'Pas encore commencé'}</div></div>
        <div class="value minus">${duration(s.used_seconds)}</div>
        ${s.state === 'active' ? '<div class="act"><a href="/chat">Reprendre la conversation</a></div>' : ''}
` })),
      // Dans « Tout », l'achat d'une consultation est déjà représenté par la consultation elle-même.
      ...d.transactions.filter((t) => t.kind === 'purchase' && (state.filter === 'payment' || !String(t.package_id).startsWith('oneshot'))).map((t) => ({ type: 'payment', at: t.created_at, html: `
        <time datetime="${esc(t.created_at)}">${shortDate(t.created_at)}</time>
        <div><div class="what">${esc(names[t.package_id] || 'Achat')}</div><div class="detail">Paiement par carte${t.seconds_delta ? `, ${duration(t.seconds_delta)} ajoutées` : ''}</div></div>
        <div class="value plus">${euros(t.amount_cents)}</div>` })),
      ...(state.calls?.purchases || []).map(p => ({ type: 'payment', at: p.created_at, html: `
        <time datetime="${esc(p.created_at)}">${shortDate(p.created_at)}</time>
        <div><div class="what">Appel avec Aura · 30 minutes</div><div class="detail">${p.status === 'refunded' ? 'Remboursé' : 'Paiement confirmé'}</div></div>
        <div class="value">${euros(p.amount_cents)}</div><div class="act"><a href="/appel">Voir mes appels</a></div>` })),
    ].filter((i) => state.filter === 'all' || i.type === state.filter).sort((a, b) => b.at.localeCompare(a.at));

    const empties = {
      all: 'Votre journal est vide pour l’instant. Chaque consultation, chat et paiement y sera noté.',
      consultation: 'Aucune consultation par e-mail pour l’instant.',
      chat: 'Aucun chat pour l’instant. Ouvrez le chat pour écrire à Aura en direct.',
      payment: 'Aucun paiement pour l’instant.',
    };
    $('#entries').innerHTML = items.length
      ? items.map((i) => `<li class="entry entry--${i.type}"${i.id ? ` id="${esc(i.id)}"` : ''}>${i.html}</li>`).join('')
      : `<li class="empty">${empties[state.filter]}</li>`;
  }

  function render() {
    const d = state.data;
    $('#loading').hidden = true;
    if (!d.user) { $('#dashboard').hidden = true; $('#auth').hidden = false; return; }
    $('#auth').hidden = true; $('#dashboard').hidden = false;
    $('#greeting').textContent = `${new Date().getHours() >= 18 ? 'Bonsoir' : 'Bonjour'} ${d.user.name}`;
    const pf = $('#profileForm');
    pf.name.value = d.user.name; pf.email.value = d.user.email; pf.marketing_opt_in.checked = !!d.user.marketing_opt_in;
    renderWallet(); renderTodo(); renderLetter(); renderOffers(); renderJournal();
    showView();
  }

  /* ── Deux vues : l'accueil (#) et « Choisir une offre » (#offres, #offres-temps, #offres-mail) ── */
  function showView() {
    const h = location.hash, offers = h.startsWith('#offres');
    const changed = $('#offersView').hidden === offers;
    $('#homeView').hidden = offers; $('#offersView').hidden = !offers;
    const target = offers && h !== '#offres' ? document.getElementById(h.slice(1)) : null;
    if (target) target.scrollIntoView({ block: 'start' });
    else if (changed) { window.scrollTo(0, 0); if (offers) $('#offersTitle').focus({ preventScroll: true }); }
  }
  window.addEventListener('hashchange', () => { if (state.data && state.data.user) showView(); });

  async function load() {
    state.data = await api('/me'); state.calls = null; render();
    if (state.data.user) void loadCallsWallet(state.data.user.id);
  }
  async function loadCallsWallet(userId) {
      try {
        const response = await fetch('/api/calls/me', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
        if (response.ok) {
          const calls = await response.json();
          if (state.data.user?.id !== userId) return;
          state.calls = calls; renderJournal();
          const count = calls.available.length;
          const next = calls.bookings.filter(b => b.status === 'booked' && b.slot).sort((a,b) => a.slot.starts_at.localeCompare(b.slot.starts_at))[0];
          $('#haveCall').innerHTML = count ? `<strong>${count}</strong> appel${count > 1 ? 's' : ''}<span>réglé${count > 1 ? 's' : ''}, à réserver</span>` : next ? `<strong>Confirmé</strong><span>${esc(new Date(next.slot.starts_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }))} · heure de Paris</span>` : '<strong>30 € ou 70 €</strong><span>sans ou avec voyance</span>';
          $('#actCall').textContent = count ? 'Choisir mon créneau' : next ? 'Voir mon rendez-vous' : 'Réserver mon appel';
        }
      } catch { /* The other account services remain usable when the planning is unavailable. */ }
  }

  /* ── Actions ── */
  document.addEventListener('click', async (e) => {
    const buy = e.target.closest('[data-package]');
    if (buy) {
      buy.disabled = true;
      try { const { url } = await api('/checkout', { package_id: buy.dataset.package }); location.href = url; }
      catch (err) { flash(err.message, 'error'); buy.disabled = false; }
      return;
    }
    const f = e.target.closest('[data-filter]');
    if (f) {
      state.filter = f.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b === f)));
      renderJournal();
    }
  });

  $('#logout').addEventListener('click', async () => { await api('/logout', {}); await load(); showForm('login'); flash('Déconnexion effectuée. À bientôt.'); });
  $('#profileForm').addEventListener('submit', (e) => { e.preventDefault(); submitting(e.target, async (v) => {
    try { await api('/profile', { name: v.name, marketing_opt_in: v.marketing_opt_in }); await load(); flash('Préférences enregistrées.'); }
    catch (err) { flash(err.message, 'error'); }
  }); });
  $('#passwordForm').addEventListener('submit', (e) => { e.preventDefault(); submitting(e.target, async (v) => {
    try { await api('/password', v); e.target.reset(); flash('Mot de passe changé. Vos autres appareils sont déconnectés.'); }
    catch (err) { flash(err.message, 'error'); }
  }); });

  /* ── Intention à reprendre après connexion (achat, réponse à lire, chat) ── */
  function intent() { try { return JSON.parse(sessionStorage.getItem('aura-intent') || '{}'); } catch { return {}; } }
  function saveIntent(v) { try { if (Object.keys(v).length) sessionStorage.setItem('aura-intent', JSON.stringify(v)); else sessionStorage.removeItem('aura-intent'); } catch {} }

  async function explainIntent(registerAsked) {
    const i = intent(), ctx = $('#authContext');
    const pk = i.offre && state.data.packages.find((p) => p.id === i.offre);
    let text = '';
    if (i.reponse || i.reclamer) text = 'Aura vous a répondu. Connectez-vous, ou créez votre espace avec l’adresse qui a reçu l’e-mail, pour lire sa réponse.';
    else if (pk) text = `Pour ${pk.kind === 'minutes' ? `ajouter ${pk.minutes} minutes de chat (${euros(pk.price_cents)})` : `commander la ${pk.name} (${euros(pk.price_cents)})`}, connectez-vous ou créez votre espace. Le paiement s’ouvrira juste après.`;
    else if (i.suite === 'chat') text = 'Le chat avec Aura se fait depuis votre espace. Connectez-vous ou créez-le en 30 secondes.';
    else if (i.suite === 'appel') text = 'Pour réserver votre SOS Aura, 30 minutes au téléphone avec Aura, connectez-vous ou créez votre espace. Votre créneau choisi reste gardé pendant ce temps.';
    if (text) { ctx.textContent = text; ctx.hidden = false; }
    if (i.reclamer) {
      const r = await api('/claim-email?token=' + encodeURIComponent(i.reclamer)).catch(() => null);
      if (r && r.email) document.querySelectorAll('#loginForm input[name=email], #registerForm input[name=email]').forEach((el) => { el.value = r.email; });
    }
    // Un nouveau visiteur qui veut acheter arrive sur l'inscription ; une réponse à lire, sur la connexion.
    if (!registerAsked && !i.reponse && !i.reclamer && (pk || i.suite === 'chat')) showForm('register');
  }

  async function resumeIntent() {
    const i = intent(); saveIntent({});
    $('#authContext').hidden = true;
    if (i.reclamer) {
      try {
        const r = await api('/claim', { token: i.reclamer });
        if (r.claimed) { flash(r.claimed > 1 ? `${r.claimed} consultations ont été ajoutées à votre espace.` : 'Une consultation a été ajoutée à votre espace.'); await load(); }
      } catch (err) { flash(err.message, 'error'); }
    }
    if (i.offre) {
      try { const { url } = await api('/checkout', { package_id: i.offre }); location.href = url; return; }
      catch (err) { flash(err.message, 'error'); }
    }
    if (i.suite === 'chat') { location.href = '/chat'; return; }
    if (i.suite === 'appel') { location.href = '/appel'; return; }
    const target = i.reponse ? 'c-' + i.reponse : i.chat ? 'chat-' + i.chat : null;
    if (target) {
      state.filter = 'all';
      document.querySelectorAll('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === 'all')));
      renderJournal();
      const li = document.getElementById(target);
      if (li) { const det = li.querySelector('details'); if (det) det.open = true; li.classList.add('focus'); li.scrollIntoView({ block: 'center' }); }
      else if (i.reponse) flash('Cette réponse n’est pas rattachée à ce compte. Connectez-vous avec l’adresse qui a reçu l’e-mail.', 'error');
    }
  }

  /* ── Conversations de chat : chargées à l'ouverture ── */
  document.addEventListener('toggle', async (e) => {
    const det = e.target;
    if (!(det instanceof HTMLDetailsElement) || !det.open || !det.dataset.chat || det.dataset.loaded) return;
    det.dataset.loaded = '1';
    const box = det.querySelector('.transcript');
    try {
      const { messages } = await api('/chats/' + encodeURIComponent(det.dataset.chat));
      box.innerHTML = messages.length
        ? messages.map((m) => `<div class="line ${m.sender === 'laura' ? 'laura' : 'client'}"><span class="who">${m.sender === 'laura' ? 'Aura' : 'Vous'} <time>${new Date(m.created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</time></span>${esc(m.body)}</div>`).join('')
        : '<p class="detail">Aucun message dans cette conversation.</p>';
    } catch (err) { box.innerHTML = `<p class="detail">${esc(err.message)}</p>`; delete det.dataset.loaded; }
  }, true);

  $('#claimBtn').addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { const r = await api('/claim-request', {}); flash(r.message); } catch (err) { flash(err.message, 'error'); b.disabled = false; }
  });

  /* ── Démarrage ── */
  (async () => {
    const params = new URLSearchParams(location.search);
    if (params.has('inscription')) showForm('register');
    const fresh = {};
    for (const k of ['offre', 'reponse', 'reclamer', 'suite', 'chat']) if (params.get(k)) fresh[k] = params.get(k);
    // Un nouveau lien remplace l'intention précédente (pas d'ancien achat relancé par erreur).
    if (Object.keys(fresh).length) saveIntent(fresh);
    const paid = params.get('paiement');
    if (params.has('desabonne')) flash('C’est noté : vous ne recevrez plus nos e-mails de nouvelles.');
    if ([...params.keys()].length) history.replaceState(null, '', '/compte' + location.hash);
    try {
      if (paid) {
        const r = await api('/confirm', { session_id: paid }).catch(() => null);
        if (r && r.paid && r.welcome) showGift();
        if (r && r.paid) flash(r.consultation ? 'Paiement confirmé. Votre consultation vous attend ci-dessous : écrivez votre question maintenant ou plus tard, quand vous le souhaitez.' : 'Paiement confirmé. Vos minutes sont sur votre compte.');
        else if (r) flash('Votre paiement est en cours de confirmation. Votre solde se mettra à jour dans un instant.', 'error');
      }
      await load();
      if (state.data.user) await resumeIntent(); else await explainIntent(params.has('inscription'));
    } catch (err) {
      $('#loading').textContent = err.message;
    }
  })();
})();
