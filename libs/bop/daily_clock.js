const { GameError } = require('./map');
const { validateSchedule, resolveLocal, windows, localParts, asUtc, dateKey } = require('./session_clock');

const VERSION = 1;
const DAY = 86400000;
const MINUTE = 60000;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function requireClock(condition, message, status = 400) {
    if (!condition) throw new GameError(message, status);
}

const dateAt = (time, zone) => dateKey(asUtc(localParts(time, zone)));
const after = (value, now) => Number.isSafeInteger(value) && value > now ? value : Infinity;

function publicSchedule(schedule) {
    const { zone, duration, weekly, once } = schedule;
    return { zone, duration, weekly, once: once.map(({localStart,localEnd}) => ({localStart,localEnd})) };
}

function configuration(input, now) {
    requireClock(input && ['always','manual','scheduled'].includes(input.mode) && timePattern.test(input.apTime)
        && typeof input.apTime === 'string', 'Choose an availability mode and a daily AP time.');
    const schedule = validateSchedule(input.schedule, now);
    if (input.mode === 'scheduled') {
        requireClock(schedule.weekly.length || schedule.once.some(window => window.end > now),
            'Scheduled gameplay needs a current or future opening.');
    }
    return { version:VERSION, mode:input.mode, apTime:input.apTime, schedule };
}

function validateLedger(clock, startedAt) {
    requireClock(clock?.version === VERSION && ['always','manual','scheduled'].includes(clock.mode)
        && typeof clock.apTime === 'string' && timePattern.test(clock.apTime)
        && Array.isArray(clock.schedule?.once) && Array.isArray(clock.schedule?.weekly)
        && typeof clock.schedule.zone === 'string','Unsupported daily timing configuration.');
    const lastDateValid = typeof clock.lastDate === 'string' && /^\d{4}-\d\d-\d\d$/.test(clock.lastDate)
        && Number.isFinite(Date.parse(clock.lastDate));
    if (clock.firstAt !== undefined) {
        requireClock(Number.isSafeInteger(clock.firstAt) && clock.firstAt >= startedAt && lastDateValid
            && (!clock.next || (Number.isSafeInteger(clock.next.at) && clock.next.at > clock.firstAt
                && clock.next.date > clock.lastDate)), 'Invalid daily credit ledger.');
    } else requireClock(clock.lastDate === undefined && !clock.next,'Invalid daily credit ledger.');
    if (clock.override) requireClock(typeof clock.override.open === 'boolean'
        && (clock.override.until === null || Number.isSafeInteger(clock.override.until)), 'Invalid timing override.');
}

function scheduleWindows(clock, from, to) {
    return windows({ sessionSchedule:clock.schedule }, from, to);
}

function nextWindow(clock, from) {
    return scheduleWindows(clock, from, from + 8 * DAY)[0]
        || clock.schedule.once.find(window => window.end > from);
}

function gate(clock, now) {
    const override = clock.override;
    if (override && (override.until === null || override.until > now)) {
        const following = override.until === null ? null : gate({ ...clock, override:undefined }, override.until);
        return { open:override.open, override, checkAt:override.until,
            opensAt:!override.open && following?.open ? override.until : following?.opensAt ?? null,
            closesAt:override.open && following && !following.open ? override.until : following?.closesAt ?? null };
    }
    if (clock.mode !== 'scheduled') return { open:clock.mode === 'always' };
    const window = nextWindow(clock, now);
    if (!window) return {open:false};
    if (window.start > now) return {open:false, opensAt:window.start, checkAt:window.start};
    // Adjacent windows have no closure between them.
    let end = window.end;
    const upcoming = scheduleWindows(clock, now, now + 15 * DAY);
    const gap = upcoming.find(item => {
        if (item.start > end) return true;
        end = Math.max(end,item.end);
        return false;
    });
    return {open:true, closesAt:end, opensAt:gap?.start, checkAt:end};
}

function nextCredit(clock, now, skipThrough) {
    const zone = clock.schedule.zone;
    const localDate = dateAt(now, zone);
    const first = Math.max(Date.parse(localDate), skipThrough ? Date.parse(skipThrough) + DAY : -Infinity);
    for (let i=0; i<4; i++) {
        const date = dateKey(first + i * DAY);
        const at = resolveLocal(date + 'T' + clock.apTime, zone, true);
        if (at > now) return {at,date};
    }
    throw new GameError('Daily distribution time cannot be resolved.');
}

function status(state, now = Date.now()) {
    if (state.clockMode !== 'daily' || !state.dailyClock) return;
    const clock = state.dailyClock;
    requireClock(clock.version === VERSION,'Unsupported daily timing version.',409);
    const active = state.status === 'active';
    const current = active ? gate(clock, now) : {open:false};
    return {
        mode:clock.mode, zone:clock.schedule.zone, apTime:clock.apTime, schedule:publicSchedule(clock.schedule),
        openedAt:clock.firstAt ?? null, lastCreditDate:clock.lastDate ?? null,
        nextCreditAt:active ? clock.next?.at ?? state.sessionCheckAt ?? null : null,
        open:current.open, opensAt:current.opensAt ?? null, closesAt:current.closesAt ?? null,
        override:current.override ?? null, paused:state.status === 'paused', checkAt:active ? state.sessionCheckAt : null
    };
}

function reschedule(state, now) {
    const clock = state.dailyClock;
    const current = gate(clock, now);
    const check = Math.min(after(current.checkAt,now), clock.next?.at ?? Infinity);
    state.nextRoundAt = clock.next?.at ?? null;
    state.sessionCheckAt = Number.isFinite(check) ? check : null;
}

function initialize(state, now) {
    state.dailyClock.cursor = now;
    state.nextRoundAt = null;
    state.sessionCheckAt = gate(state.dailyClock, now).open ? now : null;
    if (state.sessionCheckAt === null) reschedule(state, now);
}

function settle(state, now, accrue, record) {
    if (state.status !== 'active' || (state.sessionCheckAt ?? Infinity) > now) return false;
    const clock = state.dailyClock;
    requireClock(clock?.version === VERSION,'Unsupported daily timing version.',409);
    if (clock.firstAt === undefined) {
        const begin = clock.cursor;
        const atStart = gate(clock, begin);
        const first = atStart.open ? begin : atStart.opensAt;
        if (Number.isSafeInteger(first) && first <= now && gate(clock, first).open) {
            clock.firstAt = first;
            clock.lastDate = dateAt(first,clock.schedule.zone);
            clock.next = nextCredit(clock,first,clock.lastDate);
            record(state, first, null, 'rounds', { ...accrue(state,1,clock.lastDate), firstOpening:true });
        }
    }
    for (let count=0; count<128 && state.status === 'active' && clock.next?.at <= now; count++) {
        const { at, date } = clock.next;
        const details = accrue(state,1,date);
        clock.lastDate = date;
        clock.next = state.status === 'active' ? nextCredit(clock,at,date) : undefined;
        record(state, at, null, 'rounds', details);
    }
    clock.cursor = now;
    if (Number.isSafeInteger(clock.override?.until) && clock.override.until <= now) delete clock.override;
    if (state.status === 'active') reschedule(state, now);
    else state.nextRoundAt = state.sessionCheckAt = null;
    return true;
}

function advanceTest(state, count, now, accrue) {
    const clock = state.dailyClock;
    requireClock(state.mode === 'sandbox' && state.players.every(actor=>actor.fictional && actor.user===null)
        && state.status === 'active' && clock?.next && Number.isSafeInteger(count) && count>=1 && count<=12,
    'Use an opened fictional daily sandbox and advance 1 to 12 boundaries.',409);
    const from = state.roundNumber + 1;
    const rounds = [];
    for (let index=0; index<count && state.status==='active'; index++) {
        const {at,date} = clock.next;
        const details = accrue(state,1);
        rounds.push(details);
        clock.lastDate = date;
        clock.next = state.status==='active' ? nextCredit(clock,at,date) : undefined;
    }
    if (state.status==='active') reschedule(state,now);
    else state.nextRoundAt = state.sessionCheckAt = null;
    return {from,to:state.roundNumber,processedDates:rounds.length,council:rounds.flatMap(round=>round.council || [])};
}

function command(state, input, now, accrue, record) {
    requireClock(state.clockMode === 'daily' && ['lobby','active','paused'].includes(state.status),
        'This campaign does not use daily timing or is already complete.',409);
    const old = status(state,now);
    let clock = state.dailyClock;
    switch (input.operation) {
        case 'configure': {
            const config = configuration(input.config,now);
            const changed = config.apTime !== clock.apTime || config.schedule.zone !== clock.schedule.zone;
            clock = state.dailyClock = { ...clock,...config };
            if (changed && clock.firstAt !== undefined) {
                clock.next = nextCredit(clock,now,clock.lastDate);
            }
            break;
        }
        case 'open': case 'close':
            requireClock(state.status === 'active','Start or resume the campaign before controlling gameplay.',409);
            clock.override = { open:input.operation === 'open', until:null };
            break;
        case 'duration':
            requireClock(state.status === 'active','Start or resume the campaign before controlling gameplay.',409);
            requireClock(Number.isSafeInteger(input.minutes) && input.minutes >= 1 && input.minutes <= 10080,
                'Enter an opening duration of 1 to 10,080 minutes.');
            clock.override = { open:true, until:Math.max(now, clock.override?.open ? clock.override.until ?? now : now) + input.minutes * MINUTE };
            break;
        case 'automatic':
            delete clock.override;
            break;
        default: throw new GameError('Choose a campaign timing action.');
    }
    if (state.status === 'active') {
        clock.cursor = now;
        if (clock.firstAt === undefined && gate(clock,now).open) {
            state.sessionCheckAt = now;
            settle(state,now,accrue,record);
        } else reschedule(state,now);
    }
    return { old, new:status(state,now) };
}

function resume(state, now) {
    const clock = state.dailyClock;
    requireClock(clock?.version === VERSION,'Unsupported daily timing version.',409);
    if (clock.firstAt === undefined) {
        initialize(state,now);
        return;
    }
    // Full suspension skips elapsed boundaries. Preserve an edited future date.
    if (clock.next?.at <= now) clock.next = nextCredit(clock,now,clock.lastDate);
    clock.cursor = now;
    reschedule(state,now);
}

module.exports = { VERSION, configuration, validateLedger, advanceTest, status, gate, dateAt, initialize, settle, resume, command };
