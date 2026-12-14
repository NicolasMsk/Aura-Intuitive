// Shared calendar helpers for the call planning. Days are 'YYYY-MM-DD' keys and times 'HH:MM', always in Paris time.
(() => {
  'use strict';
  const TZ = 'Europe/Paris';
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const parts = t => Object.fromEntries(fmt.formatToParts(new Date(t)).map(p => [p.type, p.value]));
  const dayKey = t => { const p = parts(t); return `${p.year}-${p.month}-${p.day}`; };
  const hm = t => { const p = parts(t); return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`; };
  const keyUtc = k => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  const addDays = (k, n) => new Date(keyUtc(k) + n * 86400000).toISOString().slice(0, 10);
  const weekStart = k => addDays(k, -((new Date(keyUtc(k)).getUTCDay() + 6) % 7));
  // The real instant of a Paris wall-clock time, summer and winter time included.
  function instant(k, time) {
    const [y, m, d] = k.split('-').map(Number); const [h, mi] = time.split(':').map(Number);
    const wall = Date.UTC(y, m - 1, d, h, mi); let t = wall;
    for (let i = 0; i < 3; i++) { const p = parts(t); t += wall - Date.UTC(+p.year, p.month - 1, +p.day, +p.hour % 24, +p.minute); }
    return new Date(t);
  }
  const label = (k, o) => new Date(keyUtc(k)).toLocaleDateString('fr-FR', { timeZone: 'UTC', ...o });
  function weekTitle(start) {
    const end = addDays(start, 6);
    const from = start.slice(0, 7) === end.slice(0, 7) ? label(start, { day: 'numeric' }) : label(start, { day: 'numeric', month: 'long', ...(start.slice(0, 4) === end.slice(0, 4) ? {} : { year: 'numeric' }) });
    return `${from} – ${label(end, { day: 'numeric', month: 'long', year: 'numeric' })}`;
  }
  window.AuraCalendar = { TZ, dayKey, hm, addDays, weekStart, instant, label, weekTitle, today: () => dayKey(Date.now()) };
})();
