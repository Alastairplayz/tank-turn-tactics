for (const panel of document.querySelectorAll('[data-council-control]')) {
    const form = panel.querySelector('form');
    const status = panel.querySelector('[role=status]');
    for (const [id,bill] of Object.entries(bopRules.councilBills)) form.elements.bill.add(new Option(bill.name,id));
    window.addEventListener('bop-council-revision', event => { panel.dataset.revision = event.detail; });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const command = event.submitter.value;
        const payload = { action:command, confirm:true, reason:form.elements.reason.value.trim(), revision:Number(panel.dataset.revision) };
        if (command === 'councilPolicy') {
            payload.policy = Object.fromEntries(['enabled','jury','legislation','events','collective','stats'].filter(key => form.elements[key])
                .map(key => [key,form.elements[key].checked]));
        } else if (command.endsWith('Bill')) {
            Object.assign(payload,{ action:'councilBill', bill:form.elements.bill.value, disabled:command === 'disableBill' });
        } else if (command === 'councilCancel') payload.target = form.elements.target.value;
        else if (command === 'councilFixture') payload.count = Number(form.elements.eliminations.value);
        else if (command === 'councilDropFixture') {
            payload.tile = { x:form.elements.x.valueAsNumber, y:form.elements.y.valueAsNumber };
            payload.reward = form.elements.reward.valueAsNumber;
        }
        event.submitter.disabled = true;
        try {
            const response = await sessionRequest(panel.dataset.url, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(payload) });
            if (!response.ok) throw new Error(await response.text());
            status.textContent = 'Council controls saved.';
            if (panel.dataset.url.endsWith('/sandbox/control')) window.dispatchEvent(new Event('bop-council-refresh'));
            else window.location.reload();
        } catch (error) { status.textContent = error.message; }
        finally { event.submitter.disabled = false; }
    });
}
