(() => {
    const e = id => document.getElementById(id);
    const file = e('recovery-file');
    const summary = e('recovery-summary');
    const feedback = e('recovery-status');
    const confirmed = e('recovery-confirm');
    let preview, backup, busy;

    function reset() {
        preview = backup = null;
        confirmed.checked = false;
        summary.hidden = true;
    }

    async function request(confirm) {
        if (busy) return;
        if (confirm && (!preview || !confirmed.checked)) {
            feedback.textContent = 'Confirm the listed account mapping first.';
            return;
        }
        busy = true;
        file.disabled = true;
        try {
            if (!confirm) {
                reset();
                if (!file.files[0] || file.files[0].size > 23 * 1024 * 1024) throw new Error('Choose a JSON backup below 23 MiB.');
                backup = JSON.parse(await file.files[0].text());
            }
            const response = await sessionRequest('/backup/recover', { method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ backup,confirm,sourceRevision:preview?.revision,reason:e('recovery-reason').value }) });
            if (!response.ok) throw new Error(await response.text());
            const result = await response.json();
            if (confirm) return location.assign(result.url);
            preview = result;
            e('recovery-details').textContent = result.name + ' · Revision ' + result.revision + ' · ' + result.status
                + ' → ' + result.recoverAs + ' · ' + result.factories + ' factories · ' + result.plans + ' plans';
            const rows = ['Owner account · ' + result.owner,
                ...result.participants.map(actor => actor.name + ' · ' + (actor.account || 'Fictional actor')),
                ...result.observers.map(id => 'Observer account · ' + id)].map(label => {
                const row = document.createElement('li');
                row.textContent = label;
                return row;
            });
            e('recovery-accounts').replaceChildren(...rows);
            feedback.textContent = '';
            summary.hidden = false;
        } catch (error) { feedback.textContent = error.message; }
        finally { busy = false; file.disabled = false; }
    }
    file.onchange = reset;
    e('recovery-preview').onclick = () => request(false);
    e('recovery-submit').onclick = () => request(true);
})();
