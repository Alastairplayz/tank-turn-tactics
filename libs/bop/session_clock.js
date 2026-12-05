const { GameError } = require('./map');
const day = 86400000;
const minute = 60000;
const MAX_CATCHUP = 366 * day;
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const formatters = new Map();

function requireClock(value, message) { if (!value) throw new GameError(message); }

function formatter(zone) {
    // Bound this cache even if many distinct valid zones are submitted.
    if (!formatters.has(zone)) {
        try {
            if (formatters.size >= 32) formatters.delete(formatters.keys().next().value);
            formatters.set(zone, new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23',
                year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
        } catch { throw new GameError('Choose a valid IANA timezone.'); }
    }
    return formatters.get(zone);
}

function localParts(at, zone) {
    return Object.fromEntries(formatter(zone).formatToParts(at).filter(part => part.type !== 'literal').map(part => [part.type, +part.value]));
}

function asUtc(p) { return Date.UTC(p.year, p.month - 1, p.day, p.hour || 0, p.minute || 0); }
function dateKey(at) { return new Date(at).toISOString().slice(0, 10); }

function resolveLocal(value, zone, daily = false) {
    const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(value);
    requireClock(match, 'Use a local date and time such as 2026-12-05T19:00.');
    const [year, month, date, hour, min] = match.slice(1).map(Number);
    const point = asUtc({ year, month, day: date, hour, minute: min });
    requireClock(year >= 2000 && year <= 2100 && Number.isFinite(point)
        && new Date(point).toISOString().slice(0, 16) === value, 'Invalid local calendar date or time.');
    const offsets = new Set([-36, -12, 0, 12, 36].map(hours => {
        const sample = point + hours * 60 * minute;
        return asUtc(localParts(sample, zone)) - sample;
    }));
    const matches = [...offsets].map(offset => point - offset).filter(time => asUtc(localParts(time, zone)) === point);
    if (daily) {
        if (matches.length) return Math.min(...matches);
        // A skipped wall time is credited at the first valid minute that day.
        let first;
        for (const offset of offsets) {
            const sample = point - offset;
            for (let time = sample - 180 * minute; time <= sample + 180 * minute; time += minute) {
                const civil = asUtc(localParts(time, zone));
                if (dateKey(civil) === dateKey(point) && civil >= point && (!first || civil < first.civil || civil === first.civil && time < first.time)) {
                    first = {time,civil};
                }
            }
        }
        return first?.time;
    }
    requireClock(matches.length === 1, 'Local time ' + value + ' is ambiguous or does not exist in ' + zone + '.');
    return matches[0];
}

function validateSchedule(input, now = Date.now()) {
    requireClock(input && Object.keys(input).every(key => ['zone', 'duration', 'once', 'weekly'].includes(key))
        && typeof input.zone === 'string' && input.zone.length <= 80
        && Number.isSafeInteger(input.duration) && input.duration >= 1 && input.duration <= 10080
        && Array.isArray(input.once) && input.once.length <= 32 && Array.isArray(input.weekly) && input.weekly.length <= 14,
    'Enter a timezone, a session length in minutes (1–10,080), and up to 32 dated or 14 weekly windows.');
    formatter(input.zone);
    const once = input.once.map(value => {
        requireClock(value && Object.keys(value).every(key => ['start', 'end'].includes(key))
            && typeof value.start === 'string' && (value.end === undefined || typeof value.end === 'string'), 'Invalid dated session.');
        const start = resolveLocal(value.start, input.zone);
        const end = value.end === undefined ? start + input.duration * minute : resolveLocal(value.end, input.zone);
        requireClock(end > start && end - start <= 7 * day, 'A dated session must end after it starts, within seven days.');
        return { start, end, localStart: value.start, localEnd: value.end };
    });
    const weekly = input.weekly.map(value => {
        requireClock(value && Object.keys(value).every(key => ['day', 'time'].includes(key)) && weekdays.includes(value.day)
            && typeof value.time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time), 'Use a weekday and a 24-hour start time.');
        return { day: value.day, time: value.time };
    });
    requireClock(new Set(weekly.map(value => value.day + value.time)).size === weekly.length, 'Session windows overlap.');
    once.sort((a, b) => a.start - b.start);
    const schedule = { zone: input.zone, duration: input.duration, once, weekly };
    const today = localParts(now, input.zone);
    const nowDay = asUtc({ ...today, hour: 0, minute: 0 });
    const from = nowDay - 10 * day;
    const to = nowDay + 372 * day;
    const resolved = materializeWeekly(schedule, from, to, true);
    const evaluate = [...once, ...resolved];
    // Calendar-day input is padded so all UTC starts in the stored coverage are included.
    schedule.resolvedWeekly = { from: from + 2 * day, to: to - 2 * day,
        windows: resolved.filter(window => window.start >= from + 2 * day && window.start < to - 2 * day) };
    // Check dated sessions outside the recurring validation horizon against nearby weekly windows.
    for (const window of once) if (window.start < nowDay - 7 * day || window.end > nowDay + 370 * day) {
        evaluate.push(...materializeWeekly(schedule, window.start - 8 * day, window.end + day, true));
    }
    const distinct = [...new Map(evaluate.map((window, index) => [
        window.localStart ? 'dated:' + index : window.start + ':' + window.end, window
    ])).values()];
    distinct.sort((a, b) => a.start - b.start);
    for (let i = 1; i < distinct.length; i++) requireClock(distinct[i].start >= distinct[i - 1].end, 'Session windows overlap.');
    return schedule;
}

function materializeWeekly(schedule, from, to, strict = false) {
    if (!schedule.weekly.length) return [];
    const begin = Math.floor(from / day) * day;
    const end = Math.ceil(to / day) * day;
    const result = [];
    for (let date = begin; date <= end; date += day) {
        const weekday = weekdays[new Date(date).getUTCDay()];
        for (const session of schedule.weekly) if (session.day === weekday) {
            try {
                const start = resolveLocal(dateKey(date) + 'T' + session.time, schedule.zone);
                result.push({ start, end: start + schedule.duration * minute });
            } catch (error) {
                if (strict) throw error;
                // A future timezone rule may have changed since validation. Never accrue through an invalid boundary.
            }
        }
    }
    return result;
}

function windows(state, from, to) {
    const schedule = state.sessionSchedule;
    if (!schedule) return [];
    const coverage = schedule.resolvedWeekly;
    const earliest = from - 8 * day;
    const latest = to + 2 * day;
    const cached = coverage?.windows || [];
    const implied = !coverage || earliest < coverage.from || latest >= coverage.to
        ? materializeWeekly(schedule, earliest, latest).filter(window => !coverage || window.start < coverage.from || window.start >= coverage.to)
        : [];
    return [...schedule.once, ...cached, ...implied, ...(state.manualSession ? [state.manualSession] : [])]
        .filter(window => window.end > from && window.start <= to).sort((a, b) => a.start - b.start);
}

function hasOpening(schedule, now) {
    return Boolean(schedule && (windows({sessionSchedule:schedule},now,now+8*day).length
        || schedule.once.some(window=>window.end>now)));
}

function roundInterval(state) { return state.settings.roundInterval * minute; }

function measure(state, now) {
    const from = state.sessionCursor ?? now;
    const end = Math.max(from, Math.min(now, from + MAX_CATCHUP));
    let remaining = state.sessionRemainingMs ?? roundInterval(state);
    let rounds = 0;
    for (const window of windows(state, from, end)) {
        const elapsed = Math.max(0, Math.min(window.end, end) - Math.max(window.start, from));
        if (elapsed < remaining) { remaining -= elapsed; continue; }
        const net = elapsed - remaining;
        const interval = roundInterval(state);
        const credits = 1 + Math.floor(net / interval);
        if (state.council?.policy.enabled && rounds + credits >= 128) {
            const cursor = Math.max(window.start, from) + remaining + (127 - rounds) * interval;
            return { at:cursor, remaining:interval, rounds:128, incomplete:cursor < now };
        }
        rounds += 1 + Math.floor(net / roundInterval(state));
        remaining = roundInterval(state) - net % roundInterval(state);
    }
    return { at: end, remaining, rounds, incomplete: end < now };
}

function view(state, now = Date.now()) {
    if (state.clockMode !== 'session') return;
    const openWindow = windows(state, now, now).find(window => window.start <= now);
    const nextWindow = windows(state, now, now + 9 * day).find(window => window.start > now)
        || state.sessionSchedule?.once.find(window => window.start > now);
    const active = state.status === 'active';
    const progress = active ? measure(state, now) : { remaining: state.sessionRemainingMs ?? roundInterval(state) };
    const open = active && Boolean(openWindow) && !progress.incomplete;
    const next = open && now + progress.remaining <= openWindow.end ? now + progress.remaining : null;
    return { open, remainingMs: progress.remaining, closesAt: open ? openWindow.end : null,
        opensAt: active ? nextWindow?.start ?? null : null, nextRoundAt: next,
        checkAt: progress.incomplete ? progress.at : open ? next || openWindow.end : nextWindow?.start ?? null };
}

function reschedule(state, now) {
    const status = view(state, now);
    state.nextRoundAt = status?.nextRoundAt ?? null;
    state.sessionCheckAt = status?.checkAt ?? null;
}

function startSessionClock(state, now, remaining = roundInterval(state)) {
    state.sessionCursor = now;
    state.sessionRemainingMs = remaining;
    reschedule(state, now);
}

function settleSession(state, now, accrue, record) {
    if (state.status !== 'active' || (state.sessionCheckAt ?? Infinity) > now) return false;
    const progress = measure(state, now);
    if (progress.rounds) {
        const details = accrue(state, progress.rounds);
        record(state, now, null, 'rounds', details);
    }
    state.sessionCursor = progress.at;
    state.sessionRemainingMs = progress.remaining;
    if (state.status === 'active') reschedule(state, now);
    else { state.nextRoundAt = null; state.sessionCheckAt = null; }
    return true;
}

function openManualWindow(state, now, duration) {
    requireClock(state.mode === 'sandbox' && state.clockMode === 'session' && state.status === 'active',
        'Manual sessions require an active sandbox session clock.');
    requireClock(Number.isSafeInteger(duration) && duration > 0 && duration <= 10080, 'Enter a positive session length in minutes.');
    const end = now + duration * minute;
    requireClock(!windows(state, now, end).some(window => window.start < end), 'The manual session overlaps an existing window.');
    state.manualSession = { start: now, end };
    reschedule(state, now);
    return state.manualSession;
}

module.exports = { validateSchedule, resolveLocal, view, measure, startSessionClock, reschedule, settleSession, openManualWindow, windows, hasOpening, localParts, asUtc, dateKey };
