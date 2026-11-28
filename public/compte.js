(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const state = { data: null, filter: 'all', letterOpen: false };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const euros = (cents) => (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: cents % 100 ? 2 : 0 });
  const longDate = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const shortDate = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });
  const duration = (sec) => { sec = Math.abs(sec); const m = Math.floor(sec / 60), s = sec % 60; return s ? `${m} min ${String(s).padStart(2, '0')}` : `${m} min`; };

  async function api(path, body) {
    const res = await fetch('/api/account' + path, body === undefined
      ? { credentials: 'same-origin' }
      : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'La connexion a échoué. Vérifiez votre réseau puis réessayez.');
    return json;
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
    try { await api('/login', v); await load(); } catch (err) { authError(err.message); }
  }); });
  $('#registerForm').addEventListener('submit', (e) => { e.preventDefault(); submitting(e.target, async (v) => {
    try { await api('/register', v); await load(); flash('Votre espace est créé. Un e-mail de bienvenue vient de partir.'); }
    catch (err) { authError(err.message); }
  }); });
  $('#forgotForm').addEventListener('submit', (e) => { e.preventDefault(); submitting(e.target, async (v) => {
    try { const r = await api('/forgot', v); showForm('login'); flash(r.message); } catch (err) { authError(err.message); }
  }); });

  /* ── La lettre : l'étape la plus utile pour la personne, selon son historique ── */
  function offer(id) { return state.data.packages.find((p) => p.id === id); }
  function renderLetter() {
    const d = state.data, el = $('#letter');
    const cons = d.consultations;
    const toWrite = cons.find((c) => c.status === 'paid');
    const waiting = cons.find((c) => c.status === 'submitted');
    const answered = cons.filter((c) => c.status === 'answered' && c.response).sort((a, b) => (b.answered_at || '').localeCompare(a.answered_at || ''))[0];
    const again = offer('oneshot_ressenti_fidelite') || offer('oneshot_ressenti');
    const againPrice = again ? (again.id.endsWith('fidelite') ? `${euros(again.price_cents)} au lieu de <s>10 €</s>` : euros(again.price_cents)) : '';

    if (toWrite) {
      el.innerHTML = `<p class="letter-kicker">Il manque une étape</p><h2>Votre question vous attend</h2>
        <p class="letter-body">Votre ${esc(toWrite.service)} est réglée. Écrivez votre question : Laura vous répondra par e-mail, et sa réponse sera gardée ici.</p>
        <div class="letter-actions"><a class="btn btn-gold" href="${esc(toWrite.form_url)}">Écrire ma question</a></div>`;
    } else if (waiting) {
      el.innerHTML = `<p class="letter-kicker">Envoyée le ${longDate(waiting.submitted_at || waiting.created_at)}</p><h2>Laura prépare votre réponse</h2>
        ${waiting.message ? `<blockquote>${esc(waiting.message)}</blockquote>` : ''}
        <p class="letter-body">Vous la recevrez par e-mail. Elle apparaîtra aussi ici, dans votre journal.</p>
        ${d.user.balance_seconds > 0 ? '<div class="letter-actions"><a class="btn btn-quiet" href="/chat">En attendant, lui écrire en direct</a></div>' : ''}`;
    } else if (answered) {
      el.innerHTML = `<p class="letter-kicker">Sa dernière guidance, le ${longDate(answered.answered_at || answered.created_at)}</p><h2>${esc(answered.service)}</h2>
        <blockquote id="letterQuote" class="${state.letterOpen ? 'open' : ''}">${esc(answered.response)}</blockquote><p class="sign">Laura</p>
        <div class="letter-actions">
          ${again ? `<button class="btn btn-gold" type="button" data-package="${esc(again.id)}">Poser une nouvelle question</button><span class="price-note">${againPrice}</span>` : ''}
          <button class="link" type="button" id="toggleLetter">${state.letterOpen ? 'Réduire' : 'Lire en entier'}</button>
        </div>`;
    } else if (d.user.balance_seconds > 0) {
      el.innerHTML = `<p class="letter-kicker">Votre temps est disponible</p><h2>Il vous reste ${duration(d.user.balance_seconds)} avec Laura</h2>
        <p class="letter-body">Ouvrez le chat quand vous le souhaitez. Le compteur ne tourne que pendant l’échange.</p>
        <div class="letter-actions"><a class="btn btn-gold" href="/chat">Ouvrir le chat</a></div>`;
    } else {
      const first = offer('oneshot_ouinon');
      el.innerHTML = `<p class="letter-kicker">Bienvenue ${esc(d.user.name)}</p><h2>Par où commencer ?</h2>
        <p class="letter-body">Une question précise qui vous occupe ? La Réponse Oui / Non est la façon la plus simple de découvrir le ressenti de Laura. Pour un vrai échange, écrivez-lui en direct dans le chat.</p>
        <div class="letter-actions">
          ${first ? `<button class="btn btn-gold" type="button" data-package="${esc(first.id)}">Poser ma question pour ${euros(first.price_cents)}</button>` : ''}
          <a class="btn btn-quiet" href="/chat">Découvrir le chat</a>
        </div>`;
    }
    const t = $('#toggleLetter');
    if (t) t.addEventListener('click', () => { state.letterOpen = !state.letterOpen; renderLetter(); });
  }

  /* ── Offres ── */
  function renderOffers() {
    const p = state.data.packages;
    $('#minuteOffers').innerHTML = p.filter((x) => x.kind === 'minutes').map((x) => `
      <li><button type="button" data-package="${esc(x.id)}"><span class="name">Ajouter ${x.minutes} minutes</span><span class="price">${euros(x.price_cents)}</span></button></li>`).join('');
    const loyal = p.find((x) => x.id === 'oneshot_ressenti_fidelite');
    $('#oneShotOffers').innerHTML = p.filter((x) => x.kind === 'one_shot' && !(loyal && x.id === 'oneshot_ressenti')).map((x) => {
      const featured = x.id === 'oneshot_ressenti_fidelite';
      return `<li class="${featured ? 'featured' : ''}"><button type="button" data-package="${esc(x.id)}">
        <span class="name">${esc(featured ? 'Consultation Ressenti' : x.name)}</span>
        <span class="price">${featured ? '<s>10 €</s>' : ''}${euros(x.price_cents)}</span>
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
      ...d.consultations.map((c) => ({ type: 'consultation', at: c.created_at, html: `
        <time datetime="${esc(c.created_at)}">${shortDate(c.created_at)}</time>
        <div><div class="what">${esc(c.service)}<span class="status ${esc(c.status)}">${statusLabel[c.status] || esc(c.status)}</span></div></div>
        <div class="value">${euros(Math.round(Number(c.amount) * 100))}</div>
        ${c.form_url ? `<div class="act"><a href="${esc(c.form_url)}">Écrire ma question</a></div>` : ''}
        ${c.message || c.response ? `<details${c.response ? '' : ' open'}><summary>${c.response ? 'Relire la question et la réponse' : 'Ma question'}</summary>
          ${c.message ? `<div class="quote plain">${esc(c.message)}</div>` : ''}${c.response ? `<div class="quote">${esc(c.response)}</div>` : ''}</details>` : ''}` })),
      ...d.chat_sessions.map((s) => ({ type: 'chat', at: s.created_at, html: `
        <time datetime="${esc(s.created_at)}">${shortDate(s.created_at)}</time>
        <div><div class="what">Chat avec Laura</div><div class="detail">${s.state === 'active' ? 'En cours' : s.used_seconds ? 'Échange terminé' : 'Pas encore commencé'}</div></div>
        <div class="value minus">${duration(s.used_seconds)}</div>
        <div class="act"><a href="/chat">Revoir la conversation</a></div>` })),
      // Dans « Tout », l'achat d'une consultation est déjà représenté par la consultation elle-même.
      ...d.transactions.filter((t) => t.kind === 'purchase' && (state.filter === 'payment' || !String(t.package_id).startsWith('oneshot'))).map((t) => ({ type: 'payment', at: t.created_at, html: `
        <time datetime="${esc(t.created_at)}">${shortDate(t.created_at)}</time>
        <div><div class="what">${esc(names[t.package_id] || 'Achat')}</div><div class="detail">Paiement par carte${t.seconds_delta ? `, ${duration(t.seconds_delta)} ajoutées` : ''}</div></div>
        <div class="value plus">${euros(t.amount_cents)}</div>` })),
    ].filter((i) => state.filter === 'all' || i.type === state.filter).sort((a, b) => b.at.localeCompare(a.at));

    const empties = {
      all: 'Votre journal est vide pour l’instant. Chaque consultation, chat et paiement y sera noté.',
      consultation: 'Aucune consultation par e-mail pour l’instant.',
      chat: 'Aucun chat pour l’instant. Ouvrez le chat pour écrire à Laura en direct.',
      payment: 'Aucun paiement pour l’instant.',
    };
    $('#entries').innerHTML = items.length
      ? items.map((i) => `<li class="entry">${i.html}</li>`).join('')
      : `<li class="empty">${empties[state.filter]}</li>`;
  }

  function render() {
    const d = state.data;
    $('#loading').hidden = true;
    if (!d.user) { $('#dashboard').hidden = true; $('#auth').hidden = false; return; }
    $('#auth').hidden = true; $('#dashboard').hidden = false;
    $('#greeting').textContent = `${new Date().getHours() >= 18 ? 'Bonsoir' : 'Bonjour'} ${d.user.name}`;
    $('#memberSince').textContent = `Votre espace depuis le ${new Date(d.user.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`;
    const min = Math.floor(d.user.balance_seconds / 60), sec = d.user.balance_seconds % 60;
    $('#balanceMin').textContent = String(min);
    $('#balanceRest').textContent = `${sec ? `min ${String(sec).padStart(2, '0')} s` : (min === 1 ? 'minute' : 'minutes')} disponibles`;
    $('#startChat').textContent = d.user.balance_seconds > 0 ? 'Ouvrir le chat' : 'Voir le chat';
    const pf = $('#profileForm');
    pf.name.value = d.user.name; pf.email.value = d.user.email; pf.marketing_opt_in.checked = !!d.user.marketing_opt_in;
    renderLetter(); renderOffers(); renderJournal();
  }

  async function load() { state.data = await api('/me'); render(); }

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

  /* ── Démarrage ── */
  (async () => {
    const params = new URLSearchParams(location.search);
    if (params.has('inscription')) showForm('register');
    const paid = params.get('paiement');
    if (params.has('desabonne')) flash('C’est noté : vous ne recevrez plus nos e-mails de nouvelles.');
    if ([...params.keys()].length) history.replaceState(null, '', '/compte');
    try {
      if (paid) {
        const r = await api('/confirm', { session_id: paid }).catch(() => null);
        if (r && r.paid) flash('Paiement confirmé. Vos minutes sont sur votre compte.');
        else if (r) flash('Votre paiement est en cours de confirmation. Votre solde se mettra à jour dans un instant.', 'error');
      }
      await load();
    } catch (err) {
      $('#loading').textContent = err.message;
    }
  })();
})();
