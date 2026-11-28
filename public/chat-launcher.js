(() => {
  const style = document.createElement('style');
  style.textContent = '.aura-launcher{position:fixed;bottom:max(22px,env(safe-area-inset-bottom));right:22px;z-index:1000;display:flex;align-items:center;gap:12px;border:1px solid #bc7b8e;border-radius:40px;background:#67283f;color:#fff0e9;padding:13px 21px;box-shadow:0 8px 30px #0005;cursor:pointer;font:500 15px/1.35 system-ui;text-align:left}.aura-launcher:hover{background:#7c3450}.aura-launcher:focus-visible{outline:3px solid #e2bc87;outline-offset:4px}.aura-launcher>span:first-child{display:grid;place-items:center;width:36px;height:36px;border:1px solid #e2bc8760;border-radius:50%;font:20px Georgia;color:#e2bc87}.aura-launcher small{display:block;font-size:12px;color:#e6c4d1;margin-top:2px}.aura-launcher[hidden]{display:none}.aura-chat-dialog{padding:0;border:1px solid #71475c;border-radius:22px;background:#20141c;color:#f5e9e5;width:min(1060px,calc(100vw - 48px));max-width:none;height:min(850px,calc(100dvh - 48px));max-height:none;overflow:hidden;box-shadow:0 30px 120px #0009}.aura-chat-dialog::backdrop{background:#10080dd1;backdrop-filter:blur(8px)}.aura-dialog-bar{height:48px;display:flex;justify-content:space-between;align-items:center;padding:0 12px 0 22px;background:#1b1118;border-bottom:1px solid #49303d;font:13px system-ui;color:#c0aab4}.aura-dialog-close{width:38px;height:38px;display:grid;place-items:center;border:0;border-radius:50%;background:transparent;color:#f5e9e5;font:25px system-ui;cursor:pointer}.aura-dialog-close:hover{background:#ffffff10}.aura-chat-frame{display:block;border:0;width:100%;height:calc(100% - 48px);background:#20141c}@media(max-width:760px){.aura-launcher{right:14px;bottom:max(14px,env(safe-area-inset-bottom));padding:11px 16px}.aura-chat-dialog{margin:0;width:100%;height:100dvh;border:0;border-radius:0}.aura-dialog-bar{padding-left:16px}}';
  document.head.append(style);
  const launcher = document.createElement('button'); launcher.type = 'button'; launcher.className = 'aura-launcher'; launcher.hidden = true;
  launcher.innerHTML = '<span aria-hidden="true">✧</span><span><span class="aura-launcher-title">Laura est en ligne</span><small>Chat en direct · dès 0,60 € / min</small></span>';
  launcher.setAttribute('aria-haspopup', 'dialog'); document.body.append(launcher);
  let dialog, frame, closeButton, active = false, closing = false, previousOverflow = '';
  function finishClose() { if (!dialog?.open) return; dialog.close(); document.body.style.overflow = previousOverflow; closing = false; closeButton.disabled = false; closeButton.textContent = '×'; launcher.focus(); }
  function requestClose() {
    if (closing) return;
    if (active) { closing = true; closeButton.disabled = true; closeButton.textContent = '…'; frame.contentWindow.postMessage({ type: 'aura-chat-pause-and-close' }, location.origin); }
    else finishClose();
  }
  launcher.onclick = () => {
    if (!dialog) {
      dialog = document.createElement('dialog'); dialog.className = 'aura-chat-dialog'; dialog.setAttribute('aria-label', 'Chat privé avec Laura');
      const bar = document.createElement('div'); bar.className = 'aura-dialog-bar';
      const title = document.createElement('span'); title.textContent = '✦ Aura Intuitive · Votre espace privé';
      closeButton = document.createElement('button'); closeButton.type = 'button'; closeButton.className = 'aura-dialog-close'; closeButton.textContent = '×'; closeButton.setAttribute('aria-label', 'Fermer le chat et mettre en pause'); closeButton.onclick = requestClose;
      bar.append(title, closeButton);
      frame = document.createElement('iframe'); frame.className = 'aura-chat-frame'; frame.src = '/chat?embed=1'; frame.title = 'Votre conversation avec Laura';
      dialog.append(bar, frame); document.body.append(dialog);
      dialog.addEventListener('cancel', e => { e.preventDefault(); requestClose(); });
      dialog.addEventListener('click', e => { if (e.target === dialog) { const r = dialog.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) requestClose(); } });
    }
    previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; dialog.showModal(); closeButton.focus();
  };
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== frame?.contentWindow) return;
    const data = event.data;
    if (data?.type === 'aura-chat-active') active = data.active === true;
    if (data?.type === 'aura-chat-request-close') requestClose();
    if (data?.type === 'aura-chat-closed') { active = false; finishClose(); }
    if (data?.type === 'aura-chat-close-failed') { closing = false; closeButton.disabled = false; closeButton.textContent = '×'; }
    if (data?.type === 'aura-chat-checkout') { try { const url = new URL(data.url); if (url.protocol === 'https:' && url.hostname === 'checkout.stripe.com') location.assign(url.href); } catch {} }
  });
  async function refresh() { try { const response = await fetch('/api/chat/status', { cache: 'no-store', signal: AbortSignal.timeout(8000) }); const status = await response.json(); const st = status.status || (status.available ? 'online' : 'offline'); launcher.hidden = !response.ok || !status.enabled || st === 'offline'; launcher.querySelector('.aura-launcher-title').textContent = st === 'busy' ? 'Laura est en consultation' : 'Laura est en ligne'; launcher.querySelector('small').textContent = st === 'busy' ? 'Préparez votre conversation · dès 0,60 € / min' : 'Chat en direct · dès 0,60 € / min'; } catch { launcher.hidden = true; } }
  refresh(); setInterval(refresh, 15000);
})();