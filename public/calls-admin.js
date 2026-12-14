(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const date = iso => new Date(iso).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'full', timeStyle: 'short' });
  let state, busy = false, loading = false;
  function error(text) { $('callsAdminError').textContent = text; $('callsAdminError').hidden = !text; }
  function notice(text) { $('callsAdminNotice').textContent = text; $('callsAdminNotice').hidden = !text; }
  async function api(path = '', body) {
    const response = await fetch('/api/calls/admin' + path, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
    const data = await response.json();
    if (!response.ok) throw new Error(response.status === 401 ? 'Connectez-vous depuis Administration, puis revenez sur ce planning.' : data.error || 'Le planning ne répond pas. Réessayez.');
    return data;
  }
  function render() {
    $('callsServiceState').textContent = state.enabled ? 'ouvertes' : 'fermées';
    $('callsServiceToggle').textContent = state.enabled ? 'Fermer les réservations' : 'Ouvrir les réservations';
    $('callsServiceToggle').disabled = false;
    const upcoming = state.bookings.filter(b => b.status === 'booked' && state.slots.some(s => s.id === b.slot_id));
    $('callsAdminStats').textContent = `${upcoming.length} appel(s) à assurer · ${state.awaiting_booking} appel(s) réglé(s) en attente de créneau`;
    $('callsBookings').innerHTML = upcoming.sort((a,b) => state.slots.find(s => s.id === a.slot_id).starts_at.localeCompare(state.slots.find(s => s.id === b.slot_id).starts_at)).map(b => {
      const slot = state.slots.find(s => s.id === b.slot_id);
      return `<li><strong>${esc(date(slot.starts_at))}</strong><p>${esc(b.customer?.name || 'Cliente')} · 30 minutes<br><a href="tel:${esc(b.phone)}">${esc(b.phone)}</a></p><div class="call-actions"><a class="call-button" href="tel:${esc(b.phone)}">Appeler</a><button type="button" class="call-button secondary" data-done="${esc(b.id)}" ${Date.parse(slot.starts_at) > Date.now() ? 'disabled' : ''}>Appel effectué</button><button type="button" class="call-link" data-cancel="${esc(b.id)}">Annuler ce rendez-vous</button></div></li>`;
    }).join('') || '<li>Aucun appel à assurer pour le moment.</li>';
    $('callsSlots').innerHTML = state.slots.filter(s => Date.parse(s.ends_at) > Date.now()).map(s => {
      const booked = state.bookings.some(b => b.slot_id === s.id && b.status !== 'cancelled');
      return `<li><strong>${esc(date(s.starts_at))}</strong> · ${booked ? 'Réservé' : s.available ? 'Disponible' : 'Fermé'}${booked ? '' : `<div class="call-actions"><button class="call-button secondary" type="button" data-slot="${esc(s.id)}" data-available="${!s.available}">${s.available ? 'Fermer ce créneau' : 'Rouvrir ce créneau'}</button></div>`}</li>`;
    }).join('') || '<li>Votre planning est vide. Ajoutez vos premiers créneaux ci-dessus.</li>';
    $('callsMailPanel').hidden = !state.failed_emails;
  }
  async function load() {
    if (loading) return; loading = true;
    try { state = await api(); render(); }
    catch (e) { error(e.message); }
    finally { loading = false; }
  }
  async function action(fn, button) {
    if (busy) return; busy = true; error(''); notice('');
    if (button) button.disabled = true;
    try { await fn(); await load(); }
    catch (e) { error(e.message); }
    finally { busy = false; if (button?.isConnected) button.disabled = false; }
  }
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  $('callsDeviceTimezone').textContent = `Saisie dans le fuseau de votre appareil : ${tz}. Les rendez-vous sont ensuite affichés à l’heure de Paris.`;
  const tomorrow = new Date(Date.now() + 86400000); tomorrow.setHours(9,0,0,0);
  const pad = n => String(n).padStart(2,'0');
  $('callsStart').value = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth()+1)}-${pad(tomorrow.getDate())}T09:00`;
  $('callsSlotForm').onsubmit = e => {
    e.preventDefault(); const button = e.target.querySelector('button');
    void action(async () => { const start = new Date($('callsStart').value); if (!Number.isFinite(start.getTime())) throw new Error('Choisissez une date valide.'); await api('/slots', { starts_at: start.toISOString(), count: Number($('callsCount').value) }); notice('Vos créneaux sont ajoutés au planning.'); }, button);
  };
  $('callsServiceToggle').onclick = e => { if (!state) return; void action(async () => { await api('/settings', { enabled: !state.enabled }); notice(state.enabled ? 'Les nouvelles réservations sont fermées. Vos rendez-vous confirmés restent prévus.' : 'Les clientes peuvent maintenant régler et réserver leur appel.'); }, e.currentTarget); };
  $('callsAdminRefresh').onclick = () => { error(''); void load(); };
  $('callsRetryMail').onclick = e => { void action(async () => { await api('/retry-emails', {}); notice('Les e-mails seront à nouveau tentés.'); }, e.currentTarget); };
  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-slot],button[data-done],button[data-cancel]'); if (!b) return;
    if (b.dataset.slot) void action(() => api('/slots/' + b.dataset.slot, { available: b.dataset.available === 'true' }), b);
    else if (b.dataset.done) void action(() => api('/bookings/' + b.dataset.done, { status: 'completed' }), b);
    else if (confirm('Annuler ce rendez-vous ? Son créneau sera fermé et la cliente pourra choisir une autre date sans repayer.')) void action(() => api('/bookings/' + b.dataset.cancel, { status: 'cancelled' }), b);
  });
  void load();
  setInterval(() => { if (!document.hidden && !busy) void load(); }, 60000);
})();
