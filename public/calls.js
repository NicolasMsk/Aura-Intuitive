(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const TZ = 'Europe/Paris';
  const date = iso => new Date(iso).toLocaleDateString('fr-FR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const hour = iso => new Date(iso).toLocaleTimeString('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  // Same rules as the server (normalizeCallPhone), so a wrong number is caught before paying.
  const normalizePhone = value => {
    let p = String(value || '').replace(/[\s().-]/g, '');
    if (p.startsWith('00')) p = '+' + p.slice(2);
    if (/^0[1-9]\d{8}$/.test(p)) p = '+33' + p.slice(1);
    if (/^\+330[1-9]\d{8}$/.test(p)) p = '+33' + p.slice(4);
    if (p.startsWith('+33') && !/^\+33[1-9]\d{8}$/.test(p)) return null;
    return /^\+[1-9]\d{7,14}$/.test(p) ? p : null;
  };
  // SOS Aura: same call and planning, two formulas. Prices are confirmed by the server at payment.
  const OFFERS = {
    ecoute: { cents: 3000, name: 'SOS Aura Copine', what: 'Aura vous écoute, vous conseille et vous parle comme une amie, sans voyance' },
    voyance: { cents: 7000, name: 'SOS Aura Voyante', what: 'Aura met ses dons à votre service : tirage de cartes, ressentis et prédictions pour éclairer votre chemin' },
  };
  const offerOf = cents => cents === 3000 ? 'ecoute' : cents === 7000 ? 'voyance' : null;
  let offer, mine, busy = false, loading = false, confirmationPending = false, retryTimer, retries = 0, anotherCall = false;
  async function api(path, body) {
    const r = await fetch('/api/calls' + path, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
    const data = await r.json();
    if (!r.ok) throw Object.assign(new Error(data.error || 'Connexion interrompue. Réessayez.'), { status: r.status });
    return data;
  }
  function notice(text) { $('callNotice').textContent = text; $('callNotice').hidden = !text; }
  function error(text) { $('callError').textContent = text; $('callError').hidden = !text; }
  const stored = key => { try { return sessionStorage.getItem(key); } catch { return null; } };
  const store = (key, value) => { try { if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key); } catch {} };
  const storedJson = key => { try { return JSON.parse(stored(key) || 'null'); } catch { return null; } };
  const params = new URLSearchParams(location.search);
  if (params.get('paiement')) store('aura-call-payment', params.get('paiement'));
  if (OFFERS[params.get('formule')]) store('aura-call-offer', params.get('formule'));
  if (params.has('annule')) notice('Le paiement n’a pas été confirmé. Votre créneau n’est pas réservé : vous pouvez reprendre quand vous le souhaitez.');

  const slots = () => (offer?.enabled ? offer.slots : []) || [];
  const chosenSlot = () => slots().find(s => s.id === stored('aura-call-slot')) || null;
  const credits = () => mine?.available || [];
  const hasAppointment = () => (mine?.bookings || []).some(b => b.status === 'booked');
  const mode = () => !mine ? 'auth' : credits().length ? 'book' : 'pay';
  const sellable = () => (offer?.offers?.length ? offer.offers.map(o => o.id) : ['voyance']).filter(id => OFFERS[id]);
  function chosenOffer() {
    if (mode() === 'book') return offerOf(credits()[0].amount_cents) || 'voyance';
    const wanted = stored('aura-call-offer');
    return sellable().includes(wanted) ? wanted : sellable().includes('voyance') ? 'voyance' : sellable()[0];
  }
  function renderOffer() {
    const id = chosenOffer(), o = OFFERS[id];
    $('callOffers').hidden = mode() === 'book' || sellable().length < 2;
    for (const input of $('callOffers').querySelectorAll('input[name=offer]')) { input.checked = input.value === id; input.closest('label').hidden = !sellable().includes(input.value); }
    $('callSummaryName').textContent = o.name.toUpperCase();
    $('callSummaryPrice').innerHTML = (o.cents / 100) + ' <span>€</span>';
    $('callSummaryWhat').textContent = o.what;
  }

  // Planning shown as a week calendar: each day lists its free times. On a phone, one day at a time.
  const C = window.AuraCalendar;
  let week = null, pickDay = null;
  function renderCalendar() {
    const list = slots(); const chosen = chosenSlot();
    const byDay = new Map();
    for (const s of list) { const k = C.dayKey(s.starts_at); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(s); }
    const minWeek = C.weekStart(C.today());
    const maxWeek = list.length ? C.weekStart(C.dayKey(list[list.length - 1].starts_at)) : minWeek;
    if (!week) week = C.weekStart(chosen ? C.dayKey(chosen.starts_at) : list.length ? C.dayKey(list[0].starts_at) : C.today());
    if (week < minWeek) week = minWeek;
    if (week > maxWeek) week = maxWeek;
    const days = [...Array(7)].map((_, i) => C.addDays(week, i));
    if (!days.includes(pickDay) || !byDay.has(pickDay)) pickDay = (chosen && days.includes(C.dayKey(chosen.starts_at)) && C.dayKey(chosen.starts_at)) || days.find(x => byDay.has(x)) || days[0];
    const free = days.some(x => byDay.has(x));
    const cols = days.map(x => {
      const items = byDay.get(x) || [];
      const n = items.length;
      return `<div class="cal-col${x === pickDay ? ' is-picked' : ''}${n ? '' : ' is-empty'}"><button type="button" class="cal-day-head${x === pickDay ? ' is-picked' : ''}${n ? '' : ' is-past'}" data-day="${x}" ${n ? '' : 'disabled'} aria-label="${esc(C.label(x, { weekday: 'long', day: 'numeric', month: 'long' }))} : ${n ? n + ' horaire' + (n > 1 ? 's' : '') + ' libre' + (n > 1 ? 's' : '') : 'complet ou fermé'}"><small>${esc(C.label(x, { weekday: 'short' }))}</small><b>${esc(C.label(x, { day: 'numeric' }))}</b><small>${esc(C.label(x, { month: 'short' }))}</small><i data-n="${n || ''}">${n ? n + ' libre' + (n > 1 ? 's' : '') : '&nbsp;'}</i></button><div class="cal-slots">${items.map(s => `<label class="call-time"><input type="radio" name="slot" value="${esc(s.id)}" ${chosen?.id === s.id ? 'checked' : ''}><span>${esc(C.hm(s.starts_at))}</span></label>`).join('') || '<span class="cal-none">—</span>'}</div></div>`;
    }).join('');
    $('callCalendarInner').innerHTML = `<div class="cal-head"><button type="button" class="cal-nav" data-week="-7" ${week <= minWeek ? 'disabled' : ''} aria-label="Semaine précédente">‹</button><strong>${esc(C.weekTitle(week))}</strong><button type="button" class="cal-nav" data-week="7" ${week >= maxWeek ? 'disabled' : ''} aria-label="Semaine suivante">›</button></div>`
      + (free ? `<div class="cal-week">${cols}</div>` : '<p class="cal-empty-week">Aucun horaire libre cette semaine. Regardez la semaine suivante.</p>');
    renderChoice();
  }
  function renderChoice() {
    const chosen = chosenSlot(); const m = mode();
    $('callChosen').hidden = !chosen;
    $('callChosen').innerHTML = chosen ? `<span>Votre créneau</span><strong>${esc(date(chosen.starts_at))}</strong>de ${esc(hour(chosen.starts_at))} à ${esc(hour(chosen.ends_at))}, heure de Paris` : '';
    $('callAuthBlock').hidden = !chosen || m !== 'auth';
    $('callDetails').hidden = !chosen || m === 'auth';
    $('callTermsLabel').hidden = m !== 'pay';
    $('callPayNote').hidden = m !== 'pay';
    renderOffer();
    $('callBook').textContent = m === 'pay' ? `Payer ${OFFERS[chosenOffer()].cents / 100} € et réserver ce créneau` : 'Confirmer mon rendez-vous';
    const steps = { stepSlot: !chosen || m === 'book', stepAccount: !!chosen && m === 'auth', stepPayment: !!chosen && m === 'pay' };
    for (const [id, on] of Object.entries(steps)) $(id).classList.toggle('current', on);
  }
  function render() {
    $('callLoading').hidden = true;
    const m = mode(); const list = slots();
    const showForm = m === 'book' || !hasAppointment() || anotherCall;
    $('callBooking').hidden = !showForm;
    $('callKicker').textContent = m === 'book' ? 'VOTRE APPEL EST RÉGLÉ' : '01 · LE PLANNING D’AURA';
    $('callFormTitle').textContent = m === 'book' ? 'Choisissez votre créneau.' : 'Choisissez votre moment.';
    $('callCredit').hidden = m !== 'book';
    $('callCredit').textContent = credits().length > 1 ? `${credits().length} appels de 30 minutes sont réglés. Réservez-les un à un, sans nouveau paiement.` : credits().length ? `Votre appel de 30 minutes « ${OFFERS[chosenOffer()].name} » est réglé. Aucun paiement supplémentaire ne vous sera demandé.` : '';
    $('callNoSlots').hidden = !!list.length;
    $('callSlotFields').hidden = !list.length;
    $('callNoSlotsText').textContent = m === 'book' ? 'Il n’y a plus de créneau libre pour le moment. Votre appel réglé reste sur votre compte : revenez choisir une date, sans repayer.'
      : !offer.enabled ? 'Les prochains rendez-vous sont en préparation. Revenez très bientôt découvrir le planning d’Aura.'
      : 'Tous les créneaux sont pris pour le moment. Revenez bientôt découvrir les prochaines disponibilités.';
    if (list.length) renderCalendar(); else renderChoice();
    const bookings = mine?.bookings || [];
    $('callAppointments').hidden = !bookings.length;
    $('callAnother').hidden = !hasAppointment() || !!credits().length || anotherCall;
    $('callAppointmentsList').innerHTML = bookings.map(b => `<article class="call-appointment"><span class="call-badge ${b.status === 'cancelled' ? 'cancelled' : ''}">${{booked:'Rendez-vous confirmé',completed:'Appel effectué',cancelled:'Rendez-vous annulé'}[b.status] || ''}</span>${OFFERS[offerOf(b.amount_cents)] ? `<span class="call-formula">${esc(OFFERS[offerOf(b.amount_cents)].name)}</span>` : ''}<strong>${b.slot ? esc(date(b.slot.starts_at)) : 'Date indisponible'}</strong>${b.slot ? `<span>${esc(hour(b.slot.starts_at))} – ${esc(hour(b.slot.ends_at))} · heure de Paris</span>` : ''}<p>${b.status === 'booked' ? 'Aura vous appellera en numéro masqué au ' + esc(b.phone) + '.' : b.status === 'cancelled' ? 'Vos appels réglés restent disponibles : choisissez un nouveau créneau ci-dessus.' : 'Merci pour ce moment avec Aura.'}</p></article>`).join('');
  }
  async function book(purchaseId, choice) {
    return api('/book', { purchase_id: purchaseId, slot_id: choice.slot, phone: choice.phone, accept_masked: choice.masked, early_execution: choice.early });
  }
  async function load() {
    if (loading) return; loading = true;
    $('callRefresh').disabled = true;
    try {
      const results = await Promise.allSettled([api('/offer'), api('/me')]);
      if (results[0].status === 'rejected') throw results[0].reason;
      offer = results[0].value;
      if (results[1].status === 'fulfilled') mine = results[1].value;
      else if (results[1].reason.status === 401) mine = null;
      else throw results[1].reason;
      const payment = stored('aura-call-payment');
      if (payment && mine) {
        const confirmed = await api('/confirm', { session_id: payment });
        confirmationPending = !confirmed.paid;
        if (confirmed.paid) {
          store('aura-call-payment', null); store('aura-call-checkout-request', null);
          history.replaceState(null, '', '/appel');
          mine = await api('/me');
          const pending = storedJson('aura-call-pending');
          if (confirmed.refunded) notice('Cet appel a été remboursé. Aucun rendez-vous ne sera réservé avec ce paiement.');
          else if (pending && credits().length) {
            store('aura-call-pending', null);
            try {
              await book(credits()[0].id, pending);
              store('aura-call-slot', null);
              notice('Votre paiement est confirmé et votre rendez-vous est réservé. Vous recevrez un e-mail de confirmation. Aura vous appellera en numéro masqué.');
              mine = await api('/me');
              offer = await api('/offer');
            } catch {
              $('callPhone').value = pending.phone || '';
              store('aura-call-slot', null);
              offer = await api('/offer');
              notice('Votre paiement est bien reçu, mais ce créneau vient d’être pris par quelqu’un d’autre. Choisissez-en un autre ci-dessous : vous n’avez rien à repayer.');
            }
          } else notice(credits().length ? 'Votre paiement est confirmé. Choisissez maintenant votre créneau ci-dessous.' : 'Ce paiement a déjà été enregistré. Retrouvez votre rendez-vous ci-dessous.');
        } else {
          notice('Votre paiement est en cours de confirmation. Ne payez pas une seconde fois : nous actualisons votre appel.');
          clearTimeout(retryTimer);
          if (retries++ < 12) retryTimer = setTimeout(() => { void load(); }, 5000);
          else notice('Votre paiement est toujours en cours de confirmation. Ne payez pas une seconde fois. Revenez ici ou utilisez « Actualiser le planning » pour vérifier son état.');
        }
      }
      if (stored('aura-call-slot') && !chosenSlot() && offer.enabled) {
        store('aura-call-slot', null);
        if (!$('callNotice').textContent) notice('Le créneau que vous aviez choisi vient d’être réservé. Choisissez-en un autre dans le planning.');
      }
      render(); error('');
      if (params.has('suite') || (mine && chosenSlot() && mode() === 'pay')) $('callBooking').scrollIntoView({ block: 'start', behavior: 'smooth' });
    } catch (e) { error(e.message); $('callLoading').hidden = true; }
    finally { loading = false; $('callRefresh').disabled = false; }
  }
  $('callCalendar').onclick = e => {
    const nav = e.target.closest('button[data-week]');
    if (nav) { week = C.addDays(week, Number(nav.dataset.week)); pickDay = null; renderCalendar(); return; }
    const day = e.target.closest('button[data-day]');
    if (day) { pickDay = day.dataset.day; renderCalendar(); }
  };
  $('callCalendar').onchange = e => { if (e.target.name !== 'slot') return; store('aura-call-slot', e.target.value); error(''); renderCalendar(); $('callChosen').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  $('callOffers').onchange = e => { if (e.target.name !== 'offer') return; store('aura-call-offer', e.target.value); store('aura-call-checkout-request', null); error(''); renderChoice(); };
  $('callAnother').onclick = () => { anotherCall = true; render(); $('callBooking').scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  $('callRefresh').onclick = () => { void load(); };
  $('callBooking').onsubmit = async e => {
    e.preventDefault(); if (busy) return;
    const chosen = chosenSlot(); const m = mode();
    if (!chosen) { error('Choisissez un jour et un horaire dans le planning.'); return; }
    const phone = normalizePhone($('callPhone').value);
    if (!phone) { error('Indiquez un numéro de téléphone valide (avec l’indicatif du pays hors France).'); $('callPhone').focus(); return; }
    if (!$('callMasked').checked) { error('Confirmez que vous pourrez recevoir un appel en numéro masqué.'); return; }
    if (!$('callEarly').checked) { error('Confirmez votre demande d’appel à la date choisie.'); return; }
    const choice = { slot: chosen.id, phone, masked: true, early: true };
    busy = true; error(''); $('callBook').disabled = true;
    if (m === 'pay') {
      if (!$('callTerms').checked) { error('Acceptez les conditions de vente avant de régler votre appel.'); busy = false; $('callBook').disabled = false; return; }
      $('callBook').textContent = 'Ouverture du paiement…';
      try {
        let request = stored('aura-call-checkout-request');
        if (!request) { request = crypto.randomUUID(); store('aura-call-checkout-request', request); }
        store('aura-call-pending', JSON.stringify(choice));
        const result = await api('/checkout', { request_id: request, accept_terms: true, slot_id: chosen.id, offer: chosenOffer() });
        if (!result.url || !result.url.startsWith('https://checkout.stripe.com/')) throw new Error('Le paiement ne peut pas être ouvert. Réessayez.');
        location.assign(result.url);
        return;
      } catch (err) {
        store('aura-call-pending', null);
        if (err.status === 409) { offer = await api('/offer').catch(() => offer); render(); }
        error(err.message); busy = false; $('callBook').disabled = false; renderChoice();
        return;
      }
    }
    $('callBook').textContent = 'Confirmation…';
    try {
      await book(credits()[0].id, choice);
      anotherCall = false; store('aura-call-slot', null);
      notice('Votre rendez-vous est confirmé. Vous retrouverez ses détails ci-dessous et recevrez un e-mail. Aura vous appellera en numéro masqué.');
      await load(); $('callAppointments').scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (err) { await load(); error(err.message); }
    finally { busy = false; $('callBook').disabled = false; renderChoice(); }
  };
  void load();
})();
