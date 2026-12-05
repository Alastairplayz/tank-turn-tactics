function showCampaignClock(element, clock, now) {
    if (!element || !clock) return;
    const datetime = new Intl.DateTimeFormat(undefined,{timeZone:clock.zone, dateStyle:'medium', timeStyle:'short'});
    const format = value => datetime.format(value);
    const availability = clock.paused ? 'Campaign paused' : clock.open ? 'Military orders open' : 'Military orders closed';
    const distribution = clock.nextCreditAt === null ? (clock.openedAt === null && !clock.paused ? 'Initial AP at first opening' : 'No distribution scheduled')
        : (clock.openedAt === null ? 'First opening and AP ' : 'Next AP ') + format(clock.nextCreditAt);
    const parts = [
        clock.zone + ' · Daily AP at ' + clock.apTime,
        clock.opensAt && 'Next opening ' + format(clock.opensAt),
        clock.mode === 'scheduled' && !clock.paused && !clock.open && !clock.override && !clock.opensAt && 'No upcoming opening. Review the schedule.',
        clock.closesAt && 'Next closing ' + format(clock.closesAt),
        clock.override && ('Manual ' + (clock.override.open ? 'open' : 'closed') + ' override'
            + (clock.override.until ? ' until ' + format(clock.override.until) : ' until cleared'))
    ].filter(Boolean);
    function write(target, text) {
        if (target.textContent !== text) target.textContent = text;
    }
    if (now !== undefined) {
        write(element.querySelector('[data-clock-now]'),format(now));
        write(element.querySelector('[data-clock-gate]'),availability);
        write(element.querySelector('[data-clock-next]'),distribution);
        write(element.querySelector('[data-clock-schedule]'),parts.join(' · '));
    } else write(element,[availability,distribution,...parts].join(' | '));
}

for (const panel of document.querySelectorAll('[data-timing-endpoint]')) {
    const endpoint = panel.dataset.timingEndpoint;
    const form = panel.querySelector('form');
    const summary = panel.querySelector('[data-timing-summary]');
    const feedback = panel.querySelector('[data-timing-feedback]');
    const schedule = sessionForm('campaign-session');
    let revision;
    let dirty = false;
    let busy = false;
    let inFlight = false;

    function accept(data) {
        showCampaignClock(summary,data.clock);
        for (const button of form.querySelectorAll('[value="open"],[value="close"],[value="duration"]')) {
            button.disabled = data.status !== 'active';
        }
        if (dirty) return;
        revision = data.revision;
        form.elements.mode.value = data.clock.mode;
        form.elements.apTime.value = data.clock.apTime;
        form.elements.campaignZone.value = data.clock.zone;
        schedule.fill(data.clock.schedule);
        schedule.show(data.clock.mode === 'scheduled');
    }

    async function refresh() {
        if (busy || inFlight || !panel.open) return;
        inFlight = true;
        try {
            const response = await fetch(endpoint,{signal:AbortSignal.timeout(8000),cache:'no-store'});
            if (!response.ok) throw new Error(await response.text());
            accept(await response.json());
        } catch (error) { feedback.textContent = error.message; }
        finally { inFlight = false; }
    }

    form.addEventListener('input',() => {
        dirty = true;
        schedule.show(form.elements.mode.value === 'scheduled');
    });
    panel.addEventListener('toggle',refresh);
    setInterval(refresh,3000);
    form.onsubmit = async event => {
        event.preventDefault();
        if (busy || revision === undefined) return;
        const operation = event.submitter.value;
        const input = {operation,revision,reason:form.elements.reason.value.trim(),confirm:form.elements.confirm.checked};
        if (operation === 'duration') input.minutes = form.elements.minutes.valueAsNumber;
        if (operation === 'configure') input.config = {
            mode:form.elements.mode.value, apTime:form.elements.apTime.value, schedule:{...schedule.read(),zone:form.elements.campaignZone.value.trim()}
        };
        busy = true;
        try {
            const response = await sessionRequest(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
            if (response.status === 409) {
                const latest = await fetch(endpoint,{cache:'no-store'});
                if (latest.ok) {
                    const data = await latest.json();
                    revision = data.revision;
                    accept(data);
                }
                throw new Error((await response.text()) + ' Review the clock status before confirming again.');
            }
            if (!response.ok) throw new Error(await response.text());
            form.elements.confirm.checked = false;
            form.elements.reason.value = '';
            dirty = false;
            accept(await response.json());
            feedback.textContent = 'Campaign timing saved.';
            window.dispatchEvent(new Event('bop-council-refresh'));
        } catch (error) { feedback.textContent = error.message; }
        finally { busy = false; }
    };
}
