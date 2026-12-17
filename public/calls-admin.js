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
      return `<li id="booking-${esc(b.id)}"><strong>${esc(date(slot.starts_at))}</strong><p>${esc(b.customer?.name || 'Cliente')} · 30 minutes${b.amount_cents === 3000 ? ' · <strong>SOS Aura Copine, sans voyance (30 €)</strong>' : b.amount_cents === 7000 ? ' · <strong>SOS Aura Voyante (70 €)</strong>' : ''}<br><a href="tel:${esc(b.phone)}">${esc(b.phone)}</a></p><div class="call-actions"><a class="call-button" href="tel:${esc(b.phone)}">Appeler</a><button type="button" class="call-button secondary" data-done="${esc(b.id)}" ${Date.parse(slot.starts_at) > Date.now() ? 'disabled' : ''}>Appel effectué</button><button type="button" class="call-link" data-cancel="${esc(b.id)}">Annuler ce rendez-vous</button></div></li>`;
    }).join('') || '<li>Aucun appel à assurer pour le moment.</li>';
    renderCalendar();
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

  // Calendar: one 30-minute cell per time, Paris time. Open, booked, or closed.
  const C = window.AuraCalendar;
  const TIMES = []; for (let h = 8; h < 24; h++) for (const m of ['00', '30']) TIMES.push(`${String(h).padStart(2, '0')}:${m}`);
  const MAX_WEEK = C.addDays(C.weekStart(C.today()), 7 * 52);
  let week = C.weekStart(C.today()), pickDay = C.today(), paint = null, paintEndedAt = 0;
  const saving = new Map();
  function cell(key) {
    const [d, t] = key.split(' ');
    const slot = state.slots.find(s => C.dayKey(s.starts_at) === d && C.hm(s.starts_at) === t);
    const booking = slot && state.bookings.find(b => b.slot_id === slot.id && b.status !== 'cancelled');
    const start = C.instant(d, t).getTime();
    return { key, d, t, start, slot, booking, open: !!slot?.available && !booking, locked: start < Date.now() + 65 * 60000 };
  }
  function cellHtml(c) {
    const pending = saving.get(c.key);
    const shownOpen = pending ? pending === 'open' : c.open;
    const cls = ['cal-cell', c.booking ? 'is-booked' : shownOpen ? 'is-open' : '', c.locked && !c.booking ? 'is-locked' : '', pending ? 'is-saving' : '', c.d === pickDay ? 'is-picked' : ''].filter(Boolean).join(' ');
    const when = `${C.label(c.d, { weekday: 'long', day: 'numeric', month: 'long' })} à ${c.t}`;
    if (c.booking) { const name = c.booking.customer?.name || ''; return `<button type="button" class="${cls}" data-booking="${esc(c.booking.id)}" aria-label="${esc(when)} : réservé${name ? ' par ' + esc(name) : ''}"><span>${esc(name.split(' ')[0] || 'Réservé')}</span></button>`; }
    return `<button type="button" class="${cls}" data-cell="${c.key}" ${c.locked ? 'disabled' : ''} aria-pressed="${c.open}" aria-label="${esc(when)} : ${c.open ? 'ouvert' : 'fermé'}"><span>${shownOpen ? 'Libre' : ''}</span></button>`;
  }
  function renderCalendar() {
    const days = [...Array(7)].map((_, i) => C.addDays(week, i));
    if (!days.includes(pickDay)) pickDay = days.find(d => d >= C.today()) || days[0];
    const count = d => TIMES.filter(t => cell(`${d} ${t}`).open).length;
    const head = days.map(d => { const n = count(d); return `<button type="button" class="cal-day-head${d === pickDay ? ' is-picked' : ''}${d < C.today() ? ' is-past' : ''}${d === C.today() ? ' is-today' : ''}" data-day="${d}"><small>${esc(C.label(d, { weekday: 'short' }))}</small><b>${esc(C.label(d, { day: 'numeric' }))}</b><small>${esc(C.label(d, { month: 'short' }))}</small><i data-n="${n || ''}">${n ? n + ' ouvert' + (n > 1 ? 's' : '') : '&nbsp;'}</i></button>`; }).join('');
    const rows = TIMES.map(t => `<div class="cal-row${t.endsWith(':00') ? ' is-hour' : ''}"><span class="cal-time">${t}</span>${days.map(d => cellHtml(cell(`${d} ${t}`))).join('')}</div>`).join('');
    const old = $('callsCalendar').querySelector('.cal-body'); const top = old ? old.scrollTop : null;
    $('callsCalendar').innerHTML = `<div class="cal-head"><button type="button" class="cal-nav" data-week="-7" ${week <= C.weekStart(C.today()) ? 'disabled' : ''} aria-label="Semaine précédente">‹</button><strong>${esc(C.weekTitle(week))}</strong><button type="button" class="cal-nav" data-week="7" ${week >= MAX_WEEK ? 'disabled' : ''} aria-label="Semaine suivante">›</button></div><div class="cal-body"><div class="cal-days"><span class="cal-corner"></span>${head}</div>${rows}</div>`;
    if (top !== null) $('callsCalendar').querySelector('.cal-body').scrollTop = top;
  }
  async function applyCells(mode, keys) {
    const cells = [...keys].map(cell).filter(c => !c.locked && !c.booking && (mode === 'open' ? !c.open : c.open)).sort((a, b) => a.start - b.start);
    if (busy || !cells.length) { renderCalendar(); return; }
    for (const c of cells) saving.set(c.key, mode);
    renderCalendar();
    await action(async () => {
      try {
        if (mode === 'close') { for (const c of cells) await api('/slots/' + c.slot.id, { available: false }); return; }
        const runs = [];
        for (const c of cells) { const run = runs[runs.length - 1]; if (run && c.start - run.last === 1800000 && run.count < 16) { run.count++; run.last = c.start; } else runs.push({ start: c.start, last: c.start, count: 1 }); }
        for (const r of runs) await api('/slots', { starts_at: new Date(r.start).toISOString(), count: r.count });
      } finally { saving.clear(); }
    });
    saving.clear(); renderCalendar();
  }
  const cal = $('callsCalendar');
  cal.addEventListener('pointerdown', e => {
    const b = e.target.closest('button[data-cell]');
    if (!b || b.disabled || e.pointerType !== 'mouse' || e.button !== 0 || busy) return;
    e.preventDefault();
    paint = { mode: b.getAttribute('aria-pressed') === 'true' ? 'close' : 'open', keys: new Set([b.dataset.cell]) };
    b.classList.add('is-painting');
  });
  cal.addEventListener('pointerover', e => {
    if (!paint) return; const b = e.target.closest('button[data-cell]');
    if (!b || b.disabled || paint.keys.has(b.dataset.cell)) return;
    if ((b.getAttribute('aria-pressed') === 'true') !== (paint.mode === 'close')) return;
    paint.keys.add(b.dataset.cell); b.classList.add('is-painting');
  });
  window.addEventListener('pointerup', () => {
    if (!paint) return; const p = paint; paint = null; paintEndedAt = Date.now();
    void applyCells(p.mode, p.keys);
  });
  cal.addEventListener('click', e => {
    const nav = e.target.closest('button[data-week]');
    if (nav) { week = C.addDays(week, Number(nav.dataset.week)); pickDay = null; renderCalendar(); return; }
    const day = e.target.closest('button[data-day]');
    if (day) { pickDay = day.dataset.day; renderCalendar(); return; }
    const booked = e.target.closest('button[data-booking]');
    if (booked) { document.getElementById('booking-' + booked.dataset.booking)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
    const b = e.target.closest('button[data-cell]');
    if (!b || b.disabled || busy || Date.now() - paintEndedAt < 400) return;
    void applyCells(b.getAttribute('aria-pressed') === 'true' ? 'close' : 'open', [b.dataset.cell]);
  });
  $('callsServiceToggle').onclick = e => { if (!state) return; void action(async () => { await api('/settings', { enabled: !state.enabled }); notice(state.enabled ? 'Les nouvelles réservations sont fermées. Vos rendez-vous confirmés restent prévus.' : 'Les clientes peuvent maintenant régler et réserver leur appel.'); }, e.currentTarget); };
  $('callsAdminRefresh').onclick = () => { error(''); void load(); };
  $('callsRetryMail').onclick = e => { void action(async () => { await api('/retry-emails', {}); notice('Les e-mails seront à nouveau tentés.'); }, e.currentTarget); };
  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-done],button[data-cancel]'); if (!b) return;
    if (b.dataset.done) void action(() => api('/bookings/' + b.dataset.done, { status: 'completed' }), b);
    else if (confirm('Annuler ce rendez-vous ? Son créneau sera fermé et la cliente pourra choisir une autre date sans repayer.')) void action(() => api('/bookings/' + b.dataset.cancel, { status: 'cancelled' }), b);
  });
  void load();
  setInterval(() => { if (!document.hidden && !busy) void load(); }, 60000);
})();
