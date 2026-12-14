(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const date = iso => new Date(iso).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const hour = iso => new Date(iso).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
  const zonedHour = iso => new Date(iso).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  const dayKey = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' });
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
  const params = new URLSearchParams(location.search);
  if (params.get('paiement')) store('aura-call-payment', params.get('paiement'));
  if (params.has('annule')) notice('Le paiement n’a pas été confirmé. Vous pouvez reprendre quand vous le souhaitez.');

  function renderTimes() {
    const slots = (offer?.slots || []).filter(s => dayKey(s.starts_at) === $('callDay').value);
    $('callTimes').innerHTML = '<legend>Votre horaire · 30 minutes</legend>' + slots.map(s => `<label class="call-time"><input type="radio" name="slot" value="${esc(s.id)}" required><span>${esc(slots.filter(x => hour(x.starts_at) === hour(s.starts_at)).length > 1 ? zonedHour(s.starts_at) : hour(s.starts_at))}</span></label>`).join('');
    updateConsent();
  }
  function updateConsent() {
    const selected = $('callBooking').querySelector('input[name=slot]:checked');
    const slot = offer?.slots.find(s => s.id === selected?.value);
    const early = !!slot;
    $('callEarlyLabel').hidden = !early;
    $('callEarly').required = early;
    if (!early) $('callEarly').checked = false;
  }
  function render() {
    $('callLoading').hidden = true;
    const loggedIn = !!mine;
    const credits = mine?.available || [];
    const hasAppointment = (mine?.bookings || []).some(b => b.status === 'booked');
    $('callAuth').hidden = loggedIn;
    $('callPayment').hidden = !loggedIn || !!credits.length || (hasAppointment && !anotherCall);
    $('callBooking').hidden = !loggedIn || !credits.length;
    for (const [id, active] of [['stepAccount', !loggedIn], ['stepPayment', loggedIn && !credits.length && (!hasAppointment || anotherCall)], ['stepBooking', loggedIn && (!!credits.length || hasAppointment) && !anotherCall]]) $(id).classList.toggle('current', active);
    $('callAvailability').textContent = !offer.enabled ? 'Les prochains rendez-vous sont en préparation. Le paiement est fermé pour le moment.' : !offer.slots.length ? 'Tous les créneaux sont actuellement pris. Revenez découvrir les prochaines disponibilités.' : `Prochaine disponibilité : ${date(offer.slots[0].starts_at)}, à ${hour(offer.slots[0].starts_at)} (heure de Paris).`;
    $('callPublicAvailability').textContent = $('callAvailability').textContent;
    $('callPay').disabled = busy || confirmationPending || !offer.enabled || !offer.slots.length || !$('callTerms').checked;
    $('callCredit').textContent = credits.length > 1 ? `${credits.length} appels de 30 minutes sont réglés. Réservez-les un à un, sans nouveau paiement.` : 'Votre appel de 30 minutes est réglé. Aucun paiement supplémentaire ne vous sera demandé.';
    const slots = offer.enabled ? offer.slots : [];
    $('callNoSlots').hidden = !!slots.length;
    $('callSlotFields').hidden = !slots.length;
    $('callDay').disabled = !slots.length; $('callPhone').disabled = !slots.length; $('callMasked').disabled = !slots.length;
    const days = [...new Set(slots.map(s => dayKey(s.starts_at)))];
    const previousDay = $('callDay').value;
    $('callDay').innerHTML = days.map(day => `<option value="${esc(day)}">${esc(date(slots.find(s => dayKey(s.starts_at) === day).starts_at))}</option>`).join('');
    if (days.includes(previousDay)) $('callDay').value = previousDay;
    renderTimes();
    const bookings = mine?.bookings || [];
    $('callAppointments').hidden = !bookings.length;
    $('callAnother').hidden = !hasAppointment || !!credits.length || anotherCall;
    $('callAppointmentsList').innerHTML = bookings.map(b => `<article class="call-appointment"><span class="call-badge ${b.status === 'cancelled' ? 'cancelled' : ''}">${{booked:'Rendez-vous confirmé',completed:'Appel effectué',cancelled:'Rendez-vous annulé'}[b.status] || ''}</span><strong>${b.slot ? esc(date(b.slot.starts_at)) : 'Date indisponible'}</strong>${b.slot ? `<span>${esc(hour(b.slot.starts_at))} – ${esc(hour(b.slot.ends_at))} · heure de Paris</span>` : ''}<p>${b.status === 'booked' ? 'Aura vous appellera en numéro masqué au ' + esc(b.phone) + '.' : b.status === 'cancelled' ? 'Consultez ci-dessus vos appels disponibles et les nouveaux créneaux.' : 'Merci pour ce moment avec Aura.'}</p></article>`).join('');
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
          notice(confirmed.refunded ? 'Cet appel a été remboursé. Aucun rendez-vous ne sera réservé avec ce paiement.' : mine.available.length ? 'Votre paiement est confirmé. Choisissez maintenant votre créneau ci-dessous, puis confirmez le rendez-vous.' : 'Ce paiement a déjà été enregistré. Retrouvez l’état de votre appel ci-dessous.');
        } else {
          notice('Votre paiement est en cours de confirmation. Ne payez pas une seconde fois : nous actualisons votre appel.');
          clearTimeout(retryTimer);
          if (retries++ < 12) retryTimer = setTimeout(() => { void load(); }, 5000);
          else notice('Votre paiement est toujours en cours de confirmation. Ne payez pas une seconde fois. Vous pourrez revenir ici ou utiliser « Actualiser les disponibilités » pour vérifier son état.');
        }
      }
      render(); error('');
    } catch (e) { error(e.message); $('callLoading').hidden = true; }
    finally { loading = false; $('callRefresh').disabled = false; }
  }
  $('callDay').onchange = renderTimes;
  $('callTimes').onchange = updateConsent;
  $('callTerms').onchange = () => { $('callPay').disabled = busy || confirmationPending || !offer?.enabled || !offer?.slots.length || !$('callTerms').checked; };
  $('callAnother').onclick = () => { anotherCall = true; render(); $('callPayment').scrollIntoView({ block: 'center', behavior: 'smooth' }); };
  $('callRefresh').onclick = () => { void load(); };
  $('callPay').onclick = async () => {
    if (!$('callTerms').checked) { error('Acceptez les conditions de vente avant de régler votre appel.'); return; }
    if (busy) return; busy = true; $('callPay').disabled = true; error('');
    try {
      let request = stored('aura-call-checkout-request');
      if (!request) { request = crypto.randomUUID(); store('aura-call-checkout-request', request); }
      const result = await api('/checkout', { request_id: request, accept_terms: true });
      if (!result.url || !result.url.startsWith('https://checkout.stripe.com/')) throw new Error('Le paiement ne peut pas être ouvert. Réessayez.');
      location.assign(result.url);
    } catch (e) { error(e.message); busy = false; $('callPay').disabled = false; }
  };
  $('callBooking').onsubmit = async e => {
    e.preventDefault(); if (busy) return;
    const slot = $('callBooking').querySelector('input[name=slot]:checked');
    if (!slot || !mine?.available.length) { error('Choisissez votre horaire avant de confirmer.'); return; }
    busy = true; error(''); $('callBook').disabled = true; $('callBook').textContent = 'Confirmation…';
    try {
      await api('/book', { purchase_id: mine.available[0].id, slot_id: slot.value, phone: $('callPhone').value, accept_masked: $('callMasked').checked, early_execution: $('callEarly').checked });
      anotherCall = false;
      notice('Votre rendez-vous est confirmé. Vous retrouverez ses détails ci-dessous et recevrez un e-mail. Aura vous appellera en numéro masqué.');
      await load(); $('callAppointments').scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (e) { await load(); error(e.message); }
    finally { busy = false; $('callBook').disabled = false; $('callBook').textContent = 'Confirmer mon rendez-vous'; }
  };
  void load();
})();
