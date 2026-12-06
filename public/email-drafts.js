/* Private, editable Grok drafts. Polling changes the draft panel, never a human edit. */
window.EmailDrafts = (() => {
    const edits = new Map();
    const states = new Map();
    const sending = new Set();
    const requests = new Set();
    const prefix = 'aura-email-edit:';
    let activeIds = [];
    let busy = false;
    let enabled = true;
    let globalError = '';
    let nextPoll = 0;
    const eligible = c => c.status === 'submitted' && ['Réponse Oui / Non', 'Consultation Ressenti'].includes(c.service);
    const el = (name, id) => document.getElementById(name + '-' + id);

    function remember(id, body, dirty = true) {
        const edit = { body, dirty };
        edits.set(id, edit);
        try { sessionStorage.setItem(prefix + id, JSON.stringify(edit)); } catch {}
    }
    function restore(id) {
        if (!edits.has(id)) {
            try {
                const saved = JSON.parse(sessionStorage.getItem(prefix + id));
                if (saved && typeof saved.body === 'string') edits.set(id, saved);
            } catch {}
        }
        return edits.get(id);
    }
    function resize(textarea) {
        if (!textarea) return;
        textarea.style.height = 'auto';
        textarea.style.height = Math.max(180, textarea.scrollHeight) + 'px';
    }
    function section(c) {
        if (!eligible(c)) return '';
        return `<div class="email-draft-panel">
            <p id="draft-status-${c.id}" role="status" aria-live="polite">Préparation d’une proposition de réponse…</p>
            <div class="email-draft-buttons">
                <button type="button" class="btn-tiny" id="draft-retry-${c.id}" onclick="EmailDrafts.regenerate('${c.id}')">Proposer une autre réponse</button>
                <button type="button" class="btn-tiny" id="draft-use-${c.id}" hidden onclick="EmailDrafts.use('${c.id}')">Mettre cette proposition dans ma réponse</button>
            </div>
            <p>Cette proposition est privée. Vous pouvez la modifier avant de l’envoyer.</p>
            <details id="draft-preview-${c.id}" hidden><summary>Voir la proposition de l’assistante</summary><div class="consult-prev-response" id="draft-body-${c.id}"></div></details>
        </div>`;
    }
    function paint(id) {
        const state = states.get(id);
        const textarea = el('resp', id);
        const status = el('draft-status', id);
        if (!status || !textarea) return;
        const edit = restore(id);
        const stale = state?.status === 'generating' && Date.now() - Date.parse(state.startedAt) >= 300000;
        const generating = (state?.status === 'generating' && !stale) || requests.has(id);
        let label = globalError || (enabled ? 'La proposition de réponse est en attente de préparation.' : 'L’aide à la rédaction est désactivée. Vous pouvez écrire votre réponse ci-dessous.');
        if (state?.status === 'ready') label = 'Votre proposition est prête. Relisez et ajustez le texte ci-dessous avant de l’envoyer.';
        if (generating) label = 'L’assistante prépare une proposition… Vous pouvez aussi écrire votre réponse ci-dessous.';
        if (state?.status === 'error' || stale) label = state.error || 'La préparation a été interrompue. Cliquez sur « Préparer une réponse » pour réessayer.';
        status.textContent = label;
        const retry = el('draft-retry', id);
        retry.disabled = generating || sending.has(id) || !enabled;
        retry.textContent = generating ? 'Préparation en cours…' : state?.status === 'ready' ? 'Proposer une autre réponse' : 'Préparer une réponse';
        if (state?.status === 'ready' && !edit?.dirty && !sending.has(id) && textarea.value !== state.body) {
            textarea.value = state.body;
            remember(id, state.body, false);
            resize(textarea);
        }
        const preview = el('draft-preview', id);
        preview.hidden = !state?.body;
        el('draft-body', id).textContent = state?.body || '';
        el('draft-use', id).hidden = !state?.body || textarea.value === state.body;
        el('draft-use', id).disabled = sending.has(id);
    }
    function mount(consultations) {
        activeIds = consultations.filter(eligible).map(c => c.id);
        // Restore manual responses for every pending offer, even those without AI support.
        for (const c of consultations.filter(c => c.status === 'submitted')) {
            const textarea = el('resp', c.id);
            if (!textarea) continue;
            const edit = restore(c.id);
            if (edit) textarea.value = edit.body;
            textarea.disabled = sending.has(c.id);
            const send = el('send-response', c.id);
            if (send) { send.disabled = sending.has(c.id); send.textContent = sending.has(c.id) ? 'Envoi en cours…' : 'Envoyer ma réponse'; }
            resize(textarea);
            paint(c.id);
        }
        void poll();
    }
    async function poll(force = false) {
        if (busy || !activeIds.length || document.hidden || (!force && Date.now() < nextPoll)) return;
        busy = true;
        nextPoll = Date.now() + 10000;
        try {
            const response = await fetch('/api/admin/email-ai/drafts');
            if (response.status === 401) { clear(); return; }
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Brouillons indisponibles.');
            enabled = data.enabled;
            globalError = data.error || '';
            for (const id of activeIds) {
                if (Object.prototype.hasOwnProperty.call(data.drafts, id)) states.set(id, data.drafts[id]);
                paint(id);
            }
        } catch (e) {
            globalError = e.message || 'Connexion aux brouillons impossible.';
            activeIds.forEach(paint);
        } finally { busy = false; }
    }
    async function regenerate(id) {
        if (requests.has(id) || sending.has(id)) return;
        requests.add(id); paint(id);
        try {
            const res = await fetch('/api/admin/email-ai/drafts/' + id, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ revision: states.get(id)?.revision || 0 })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Génération impossible.');
            states.set(id, data.draft);
        } catch (e) { alert(e.message); }
        finally { requests.delete(id); paint(id); }
    }
    function use(id) {
        const state = states.get(id);
        const textarea = el('resp', id);
        if (!state?.body || !textarea || sending.has(id)) return;
        if (restore(id)?.dirty && textarea.value && !confirm('Remplacer votre texte modifié par la proposition de l’assistante ? Vos modifications seront remplacées. Aucun email ne sera envoyé.')) return;
        textarea.value = state.body;
        remember(id, state.body, false);
        resize(textarea); paint(id);
    }
    function forget(id) {
        edits.delete(id); states.delete(id);
        activeIds = activeIds.filter(x => x !== id);
        try { sessionStorage.removeItem(prefix + id); } catch {}
    }
    function clear() {
        edits.clear(); states.clear(); activeIds = [];
        try { Object.keys(sessionStorage).filter(k => k.startsWith(prefix)).forEach(k => sessionStorage.removeItem(k)); } catch {}
    }
    document.addEventListener('input', event => {
        if (event.target.id?.startsWith('resp-')) {
            const id = event.target.id.slice(5);
            remember(id, event.target.value);
            const use = el('draft-use', id);
            if (use) use.hidden = !states.get(id)?.body || event.target.value === states.get(id).body;
        }
    });
    setInterval(() => { void poll(); }, 10000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void poll(true); });
    return { section, mount, regenerate, use, forget, clear,
        beginSend(id) { if (sending.has(id)) return false; sending.add(id); const t = el('resp', id); if (t) t.disabled = true; paint(id); return true; },
        endSend(id) { sending.delete(id); const t = el('resp', id); if (t) t.disabled = false; paint(id); }
    };
})();
