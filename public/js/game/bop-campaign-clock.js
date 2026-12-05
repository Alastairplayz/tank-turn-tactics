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

    const simple = form.querySelector('[data-simple-weekly]');
    const days = [...form.querySelectorAll('[data-weekday]')];
    const weeklyTime = form.querySelector('[data-weekly-time]');
    const weeklyHelp = form.querySelector('[data-weekly-help]');
    function showSchedule() {
        const scheduled=form.elements.mode.value==='scheduled';
        simple.hidden=!scheduled;
        schedule.show(scheduled);
    }
    function fillWeekly() {
        const windows=schedule.read().weekly;
        const times=new Set(windows.map(window=>window.time));
        for (const day of days) day.checked=times.size<=1 && windows.some(window=>window.day===day.dataset.weekday);
        if (times.size===1) weeklyTime.value=[...times][0];
        weeklyHelp.textContent=times.size<=1 ? 'Dated windows are managed under Session timing.'
            : 'Advanced weekly windows stay in place until you explicitly replace them.';
    }
    form.querySelector('[data-use-weekly]').onclick=()=>{
        const selected=days.filter(day=>day.checked);
        if (!weeklyTime.value || !selected.length) { weeklyHelp.textContent='Choose a start and at least one day.'; return; }
        const existing=schedule.read().weekly;
        if (new Set(existing.map(window=>window.time)).size>1
            && !confirm('Replace all advanced weekly windows with the selected days? Dated windows will remain.')) return;
        form.elements.weekly.value=selected.map(day=>day.dataset.weekday+' '+weeklyTime.value).join('\n');
        dirty=true;
        weeklyHelp.textContent='Weekly selection is ready. Save schedule to apply it.';
    };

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
        fillWeekly();
        showSchedule();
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
        showSchedule();
    });
    panel.addEventListener('toggle',refresh);
    setInterval(refresh,3000);
    form.onsubmit = async event => {
        event.preventDefault();
        if (busy || revision === undefined) return;
        const operation = event.submitter.value;
        const input = {operation,revision};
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
            dirty = false;
            accept(await response.json());
            feedback.textContent = 'Campaign timing saved.';
            window.dispatchEvent(new Event('bop-council-refresh'));
        } catch (error) { feedback.textContent = error.message; }
        finally { busy = false; }
    };
}
