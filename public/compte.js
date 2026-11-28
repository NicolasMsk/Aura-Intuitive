(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const state = { data: null, tab: 'consultations' };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const euros = (cents) => (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
  const date = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  const dateTime = (iso) => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const duration = (sec) => { const m = Math.floor(Math.abs(sec) / 60), s = Math.abs(sec) % 60; return s ? `${m} min ${String(s).padStart(2, '0')} s` : `${m} min`; };

  async function api(path, body) {
    const res = await fetch('/api/account' + path, body === undefined
      ? { credentials: 'same-origin' }
      : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Une erreur est survenue. Réessayez.');
    return json;
  }

  function flash(message, type = 'ok') {
    const el = $('#flash');
    el.textContent = message; el.className = `alert alert-${type}`; el.hidden = false;
    clearTimeout(flash.t); flash.t = setTimeout(() => { el.hidden = true; }, 7000);
  }

  async function submitting(form, fn) {
    const btn = form.querySelector('button[type=submit]');
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Un instant…';
    try { await fn(Object.fromEntries(new FormData(form))); }
    finally { btn.disabled = false; btn.textContent = label; }
  }

  /* ── Authentification ── */
  function showAuthForm(which) {
    $('#loginForm').hidden = which !== 'login';
    $('#registerForm').hidden = which !== 'register';
    $('#forgotForm').hidden = which !== 'forgot';
    $('#tabLogin').setAttribute('aria-selected', String(which === 'login'));
    $('#tabRegister').setAttribute('aria-selected', String(which === 'register'));
    $('#authError').hidden = true;
    const first = document.querySelector(`#${which}Form input`); if (first) first.focus();
  }
  const authError = (msg) => { const el = $('#authError'); el.textContent = msg; el.hidden = false; };

  $('#tabLogin').addEventListener('click', () => showAuthForm('login'));
  $('#tabRegister').addEventListener('click', () => showAuthForm('register'));
  $('#showForgot').addEventListener('click', () => showAuthForm('forgot'));
  $('#backToLogin').addEventListener('click', () => showAuthForm('login'));

  $('#loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(e.target, async (v) => {
      try { await api('/login', v); await load(); } catch (err) { authError(err.message); }
    });
  });
  $('#registerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(e.target, async (v) => {
      try { await api('/register', v); await load(); flash('Bienvenue ! Votre compte est créé.'); } catch (err) { authError(err.message); }
    });
  });
  $('#forgotForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(e.target, async (v) => {
      try { const r = await api('/forgot', v); showAuthForm('login'); flash(r.message); } catch (err) { authError(err.message); }
    });
  });

  /* ── Tableau de bord ── */
  function renderOffers(packages) {
    const minutes = packages.filter((p) => p.kind === 'minutes');
    const oneShot = packages.filter((p) => p.kind === 'one_shot');
    $('#minuteOffers').innerHTML = minutes.map((p, i) => `
      <button type="button" class="offer${i === 1 ? ' popular' : ''}" data-package="${esc(p.id)}">
        <strong>${p.minutes} min</strong><span class="price">${euros(p.price_cents)}</span><span class="desc">${esc(p.description)}</span>
      </button>`).join('');
    $('#oneShotOffers').innerHTML = oneShot.map((p) => `
      <button type="button" class="offer" data-package="${esc(p.id)}">
        <strong>${esc(p.name)}</strong><span class="price">${euros(p.price_cents)}</span><span class="desc">${esc(p.description)}</span>
      </button>`).join('');
  }

  const statusBadge = { paid: ['À compléter', 'paid'], submitted: ['En cours', 'submitted'], answered: ['Répondu', 'answered'] };
  function renderHistory() {
    const d = state.data; const el = $('#history');
    let html = '';
    if (state.tab === 'consultations') {
      html = d.consultations.map((c) => {
        const [label, cls] = statusBadge[c.status] || [c.status, 'paid'];
        return `<div class="item">
          <div><div class="title">${esc(c.service)}<span class="badge badge-${cls}">${label}</span></div><div class="meta">${date(c.created_at)}</div></div>
          <div class="amount">${euros(Math.round(c.amount * 100))}</div>
          ${c.form_url ? `<div class="meta" style="grid-column:1/-1"><a href="${esc(c.form_url)}">Poser ma question →</a></div>` : ''}
          ${c.message ? `<details><summary>Ma question</summary><p>${esc(c.message)}</p></details>` : ''}
          ${c.response ? `<details open><summary>Réponse de Laura</summary><p>${esc(c.response)}</p></details>` : ''}
        </div>`;
      }).join('');
      if (!html) html = '<p class="empty">Aucune consultation pour l’instant. Commandez une Réponse Oui / Non ou une Consultation Ressenti ci-dessus.</p>';
    } else if (state.tab === 'sessions') {
      html = d.chat_sessions.map((s) => `<div class="item">
          <div><div class="title">Chat avec Laura</div><div class="meta">${dateTime(s.created_at)} · ${s.state === 'active' ? 'en cours' : 'terminé'}</div></div>
          <div class="amount minus">${duration(s.used_seconds)}</div>
        </div>`).join('');
      if (!html) html = '<p class="empty">Aucune séance de chat. Vos échanges avec Laura apparaîtront ici.</p>';
    } else {
      const names = Object.fromEntries(d.packages.map((p) => [p.id, p.kind === 'minutes' ? `${p.minutes} minutes de chat` : p.name]));
      html = d.transactions.map((t) => t.kind === 'purchase'
        ? `<div class="item"><div><div class="title">${esc(names[t.package_id] || 'Achat')}</div><div class="meta">${dateTime(t.created_at)}${t.seconds_delta ? ` · +${duration(t.seconds_delta)}` : ''}</div></div><div class="amount plus">${euros(t.amount_cents)}</div></div>`
        : `<div class="item"><div><div class="title">${t.kind === 'chat_usage' ? 'Temps de chat utilisé' : 'Ajustement'}</div><div class="meta">${dateTime(t.updated_at || t.created_at)}</div></div><div class="amount minus">${t.seconds_delta < 0 ? '−' : '+'}${duration(t.seconds_delta)}</div></div>`).join('');
      if (!html) html = '<p class="empty">Aucun paiement pour l’instant.</p>';
    }
    el.innerHTML = html;
  }

  function render() {
    const d = state.data;
    $('#loading').hidden = true;
    if (!d.user) { $('#dashboard').hidden = true; $('#auth').hidden = false; return; }
    $('#auth').hidden = true; $('#dashboard').hidden = false;
    $('#hello').textContent = `Bonjour ${d.user.name}`;
    const min = Math.floor(d.user.balance_seconds / 60), sec = d.user.balance_seconds % 60;
    $('#balance').innerHTML = `${min}${sec ? `<small>min ${String(sec).padStart(2, '0')} s</small>` : ' <small>min</small>'}`;
    $('#memberSince').textContent = `Membre depuis le ${date(d.user.created_at)}`;
    $('#profileForm').name.value = d.user.name;
    $('#profileForm').email.value = d.user.email;
    renderOffers(d.packages);
    renderHistory();
  }

  async function load() {
    state.data = await api('/me');
    render();
  }

  document.addEventListener('click', async (e) => {
    const offer = e.target.closest('[data-package]');
    if (offer) {
      offer.disabled = true;
      try { const { url } = await api('/checkout', { package_id: offer.dataset.package }); location.href = url; }
      catch (err) { flash(err.message, 'error'); offer.disabled = false; }
      return;
    }
    const tab = e.target.closest('[data-tab]');
    if (tab) {
      state.tab = tab.dataset.tab;
      document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b === tab)));
      renderHistory();
    }
  });

  $('#logout').addEventListener('click', async () => { await api('/logout', {}); await load(); showAuthForm('login'); });

  $('#profileForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(e.target, async (v) => {
      try { await api('/profile', { name: v.name }); await load(); flash('Profil enregistré.'); } catch (err) { flash(err.message, 'error'); }
    });
  });
  $('#passwordForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitting(e.target, async (v) => {
      try { await api('/password', v); e.target.reset(); flash('Mot de passe modifié.'); } catch (err) { flash(err.message, 'error'); }
    });
  });

  /* ── Démarrage : retour de paiement éventuel ── */
  (async () => {
    const params = new URLSearchParams(location.search);
    const paid = params.get('paiement');
    if (params.get('inscription') !== null) showAuthForm('register');
    try {
      if (paid) {
        history.replaceState(null, '', '/compte');
        const r = await api('/confirm', { session_id: paid }).catch(() => null);
        if (r && r.paid) flash('Paiement confirmé : vos minutes sont créditées.');
        else if (r) flash('Paiement en cours de confirmation. Votre solde sera mis à jour dans un instant.', 'error');
      }
      await load();
    } catch (err) {
      $('#loading').textContent = err.message;
    }
  })();
})();
