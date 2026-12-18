/* Statut d’Aura en direct (en ligne · en consultation · hors ligne) pour tous les éléments .laura-live.
   <span class="laura-live" hidden><span class="laura-dot"></span><span class="laura-live-text"></span></span>
   Les éléments [data-laura-cta] reçoivent un libellé adapté au statut. */
(() => {
  const TEXT = {
    online: 'Aura est en ligne',
    busy: 'Aura est en consultation',
    offline: 'Aura est hors ligne',
  };
  const SUB = {
    online: 'Elle peut vous répondre tout de suite.',
    busy: 'Elle termine un échange. Préparez votre conversation : elle vous accueille dès qu’elle est libre.',
    offline: 'Revenez un peu plus tard, ou réservez un appel SOS Aura.',
  };
  const CTA = { online: 'Écrire à Aura maintenant', busy: 'Préparer ma conversation', offline: 'Découvrir le chat' };
  const style = document.createElement('style');
  style.textContent = '.laura-live{display:inline-flex;align-items:center;gap:.5em}.laura-live[hidden]{display:none!important}.laura-dot{width:.6em;height:.6em;border-radius:50%;background:#8e7983;flex:none;position:relative}.laura-live[data-status=online] .laura-dot{background:#7fd69b;box-shadow:0 0 0 .22em rgba(127,214,155,.18)}.laura-live[data-status=online] .laura-dot::after{content:"";position:absolute;inset:0;border-radius:50%;border:2px solid #7fd69b;animation:laura-ping 1.8s ease-out infinite}.laura-live[data-status=busy] .laura-dot{background:#e8b86a}@keyframes laura-ping{from{transform:scale(1);opacity:.8}to{transform:scale(2.6);opacity:0}}@media (prefers-reduced-motion:reduce){.laura-live .laura-dot::after{animation:none;display:none}}';
  document.head.append(style);

  function apply(data) {
    const enabled = !!(data && data.enabled);
    const status = enabled ? (data.status || (data.available ? 'online' : 'offline')) : 'offline';
    document.documentElement.dataset.laura = enabled ? status : 'closed';
    document.querySelectorAll('.laura-live').forEach((el) => {
      el.hidden = !enabled;
      el.dataset.status = status;
      const t = el.querySelector('.laura-live-text');
      if (t) t.textContent = TEXT[status];
      const sub = el.querySelector('.laura-live-sub');
      if (sub) sub.textContent = SUB[status];
    });
    document.querySelectorAll('[data-laura-cta]').forEach((el) => { if (enabled) el.textContent = CTA[status]; });
  }

  async function refresh() {
    try {
      const res = await fetch('/api/chat/status', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      apply(res.ok ? await res.json() : null);
    } catch { /* on garde le dernier état affiché */ }
  }
  refresh();
  setInterval(refresh, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
