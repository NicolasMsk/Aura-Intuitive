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
    offline: 'Revenez un peu plus tard pour échanger avec elle.',
  };
  const CTA = { online: 'Écrire à Aura maintenant', busy: 'Préparer ma conversation', offline: 'Découvrir le chat' };
  const style = document.createElement('style');
  style.textContent = '.laura-live{display:inline-flex;align-items:center;gap:.5em}.laura-live[hidden]{display:none!important}.laura-dot{width:.6em;height:.6em;border-radius:50%;background:#8e7983;flex:none;position:relative}.laura-live[data-status=online] .laura-dot{background:#7fd69b;box-shadow:0 0 0 .22em rgba(127,214,155,.18)}.laura-live[data-status=online] .laura-dot::after{content:"";position:absolute;inset:0;border-radius:50%;border:2px solid #7fd69b;animation:laura-ping 1.8s ease-out infinite}.laura-live[data-status=busy] .laura-dot{background:#e8b86a}@keyframes laura-ping{from{transform:scale(1);opacity:.8}to{transform:scale(2.6);opacity:0}}@media (prefers-reduced-motion:reduce){.laura-live .laura-dot::after{animation:none;display:none}}';
  // Grande bannière de l’accueil ([data-laura-banner]) : visible quand Aura est en ligne (vert) ou en consultation (doré).
  style.textContent += '.hero-live{display:flex;align-items:center;gap:18px;width:min(100%,1140px);margin:6px auto 26px;padding:20px 28px;border-radius:22px;text-decoration:none;color:#f3e4d4;background:linear-gradient(135deg,#123a26,#1d5137);border:2px solid #7fd19b;box-shadow:0 18px 50px rgba(0,0,0,.45),0 0 40px rgba(127,209,155,.25);text-align:left;transition:transform .2s}'
    + '.hero-live[hidden]{display:none!important}.hero-live:hover{transform:translateY(-2px)}'
    + '.hero-live-dot{flex:none;width:20px;height:20px;border-radius:50%;background:#7fd19b;box-shadow:0 0 0 0 rgba(127,209,155,.7);animation:hero-live-pulse 1.8s infinite}'
    + '.hero-live-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}.hero-live-text strong{font:400 clamp(1.5rem,3.4vw,2.3rem)/1.15 "Playfair Display",Georgia,serif;color:#fff}'
    + '.hero-live-text small{font-size:1rem;color:rgba(232,245,236,.8)}'
    + '.hero-live-btn{flex:none;padding:14px 26px;border-radius:999px;background:#7fd19b;color:#0f2d1c;font-weight:700;font-size:1.05rem;white-space:nowrap}'
    + '.hero-live[data-status=busy]{background:linear-gradient(135deg,#3a2a14,#4a3519);border-color:#e2bc87;box-shadow:0 18px 50px rgba(0,0,0,.45)}'
    + '.hero-live[data-status=busy] .hero-live-dot{background:#e2bc87;animation:none}.hero-live[data-status=busy] .hero-live-btn{background:#e2bc87;color:#2c1721}'
    + '.hero-live[data-status=busy] .hero-live-text strong{font-size:clamp(1.25rem,2.6vw,1.7rem)}'
    + '@keyframes hero-live-pulse{70%{box-shadow:0 0 0 14px rgba(127,209,155,0)}100%{box-shadow:0 0 0 0 rgba(127,209,155,0)}}'
    + '@media(max-width:640px){.hero-live{flex-wrap:wrap;gap:12px 14px;padding:18px;margin:4px auto 20px}.hero-live-btn{width:100%;text-align:center}}'
    + '@media(prefers-reduced-motion:reduce){.hero-live-dot{animation:none}}';
  const BANNER = {
    online: ['Aura est en ligne maintenant', 'Elle vous répond tout de suite, en chat privé', 'Écrire à Aura →'],
    busy: ['Aura est en consultation', 'Elle termine un échange : préparez votre conversation, elle vous accueille dès qu’elle est libre', 'Préparer ma conversation →'],
  };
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
    document.querySelectorAll('[data-laura-banner]').forEach((el) => {
      const b = enabled && BANNER[status];
      el.hidden = !b; if (!b) return;
      el.dataset.status = status;
      const [title, sub, btn] = b;
      const q = (s) => el.querySelector(s);
      if (q('[data-laura-banner-title]')) q('[data-laura-banner-title]').textContent = title;
      if (q('[data-laura-banner-sub]')) q('[data-laura-banner-sub]').textContent = sub;
      if (q('[data-laura-banner-btn]')) q('[data-laura-banner-btn]').textContent = btn;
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
