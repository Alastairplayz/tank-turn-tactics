function sessionForm(id) {
    const section = document.getElementById(id);
    const field = name => section.querySelector('[name="' + name + '"]');
    const lines = name => field(name).value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const roundRule = id === 'setup-session' ? document.getElementById('rule-roundInterval')?.closest('.setup-field') : null;
    const originalParent = roundRule?.parentElement;
    const originalNext = roundRule?.nextElementSibling;
    return {
        show(enabled, moveRoundRule = true) {
            if (enabled && section.hidden) section.open = true;
            section.hidden = !enabled;
            if (roundRule && enabled && moveRoundRule && originalParent.contains(roundRule)) section.querySelector('.session-round-rule').append(roundRule);
            else if (roundRule && (!enabled || !moveRoundRule) && section.contains(roundRule)) originalParent.insertBefore(roundRule, originalNext);
        },
        onChange(callback) { section.addEventListener('input', callback); },
        fill(schedule) {
            field('zone').value = schedule?.zone || 'Asia/Singapore';
            field('length').value = schedule?.duration ?? 120;
            field('once').value = (schedule?.once || []).map(item => item.localStart + (item.localEnd ? ' / ' + item.localEnd : '')).join('\n');
            field('weekly').value = (schedule?.weekly || []).map(item => item.day + ' ' + item.time).join('\n');
        },
        read() {
            return { zone: field('zone').value.trim(), duration: field('length').valueAsNumber,
                once: lines('once').map(line => {
                    const [start, end, extra] = line.split('/').map(value => value.trim());
                    return { start, ...(end !== undefined ? { end: extra === undefined ? end : '' } : {}) };
                }),
                weekly: lines('weekly').map(line => ({ day: line.slice(0, 3), time: line.slice(3).trim() })) };
        }
    };
}
