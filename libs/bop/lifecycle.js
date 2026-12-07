const { randomBytes, randomInt } = require('crypto');
const { GameError, makeMap, sampleSpawns, spawnCandidates, key } = require('./map');
const { validateSettings, defaultsFor, TIMING_VERSION } = require('./settings');

const { INDUSTRY_VERSION, factoryPayouts, effectiveSettings } = require('../../public/js/game-engine/bop-rules');
const { deliver } = require('./notifications');
const { startSessionClock, settleSession, hasOpening } = require('./session_clock');

const council = require('./council');
const daily = require('./daily_clock');

const AUDIT_LIMIT = 200;
const AUDIT_BYTES = 1024 * 1024;

function playerName(value, fallback = '') {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name && !fallback) throw new GameError('Enter a name.');
    if (name.length > 80) throw new GameError('Names may be up to 80 characters.');
    return name || fallback.slice(0, 80);
}

function newPlayer(user, name) {
    return { id: randomBytes(12).toString('hex'), user, name, color: '#90b9ac', position: null, hp: 0, ap: 0, range: 0, wood: 0, metal: 0 };
}

function newState({ map, settings = {}, creator, name, observer, minuteMode, mode, clockMode = 'timed', sessionSchedule, dailyClock, economyVersion, controllerOnly = false }) {
    const timing = mode ? TIMING_VERSION : undefined;
    const state = {
        ...(economyVersion === INDUSTRY_VERSION ? { economyVersion } : {}),
        revision: 0, captureOpening: true, status: 'lobby', startedAt: null, nextRoundAt: null, remainingMs: null,
        roundNumber: 0, settingsVersion: 1, pending: {}, settings: validateSettings(settings, defaultsFor(timing, economyVersion), false, timing, economyVersion),
        ...(mode ? { mode, timingVersion: TIMING_VERSION, clockMode, ...(sessionSchedule ? { sessionSchedule } : {}) } : {}),
        ...(dailyClock ? { dailyClock } : {}),
        minuteMode: Boolean(minuteMode), map: makeMap(map), players: [], observers: observer ? [creator] : [],
        forts: [], loot: [], winner: null, audit: []
    };
    if (!observer && !controllerOnly) join(state, creator, name);
    return state;
}

function findPlayer(state, user) {
    return state.players.find(player => player.id === user);
}

function participant(state, user) {
    return user ? state.players.find(player => player.user === user) : undefined;
}

function join(state, user, name) {
    if (participant(state, user)) return false;
    if (state.observers.includes(user)) throw new GameError('An observer cannot join as a participant.', 403);
    if (state.status !== 'lobby') throw new GameError('This game has already started.', 409);
    if (state.players.length >= spawnCandidates(state.map).length) {
        throw new GameError('The map has too few eligible spawn tiles.', 409);
    }
    state.players.push(newPlayer(user, name));
    return true;
}

function intervalMs(state) {
    return state.settings.roundInterval * (state.timingVersion === TIMING_VERSION || state.minuteMode ? 60000 : 3600000);
}

function start(state, now) {
    if (state.status !== 'lobby') throw new GameError('This game has already started.', 409);
    if (state.players.length < 2) throw new GameError('At least two participants are needed to start.', 409);
    if (state.clockMode==='session' && state.mode!=='sandbox' && !hasOpening(state.sessionSchedule,now)
        || state.clockMode==='daily' && state.dailyClock.mode==='scheduled' && !hasOpening(state.dailyClock.schedule,now)) {
        throw new GameError('The schedule has no current or future opening. Edit timing before starting.',409);
    }
    const positions = state.mode === 'sandbox' ? sandboxPositions(state) : sampleSpawns(state.map, state.players.length);
    state.players.forEach((player, i) => {
        Object.assign(player, {
            position: positions[i], hp: state.settings.startingHp, ap: state.clockMode === 'daily' ? 0 : state.settings.startingAp,
            range: state.settings.baseRange, wood: state.settings.startingWood ?? 0, metal: state.settings.startingMetal ?? 0
        });
    });
    if (state.economyVersion === INDUSTRY_VERSION) state.industry = { round: 0, claims: {}, paid: {} };
    if (state.captureOpening) {
        state.opening = {
            terrainRows: [...state.map.terrainRows],
            factories: state.map.factories.map(({ x, y, resource, operational, owner }) => ({ x, y, resource, operational, owner })),
            players: state.players.map(({ id, position }) => ({ id, position: { ...position } })),
            settings: { ...state.settings },
            ...(state.economyVersion ? { economyVersion: state.economyVersion } : {}),
            ...(state.timingVersion ? { timingVersion: state.timingVersion, clockMode: state.clockMode } : {})
        };
        delete state.captureOpening;
    }
    if (state.hotjoin?.enabled) state.initialRoster = state.players.map(player=>player.id);
    state.status = 'active';
    state.startedAt = now;
    council.open(state);
    if (state.clockMode === 'daily') daily.initialize(state,now);
    else if (state.clockMode === 'session') startSessionClock(state, now);
    else state.nextRoundAt = state.clockMode === 'manual' ? null : now + intervalMs(state);
    if (state.mode === 'sandbox') {
        state.epoch = 1;
        state.sandboxOpening = JSON.parse(JSON.stringify({
            map: state.map, players: state.players, settings: state.settings, economyVersion: state.economyVersion, industry: state.industry, clockMode: state.clockMode, sessionSchedule: state.sessionSchedule, dailyClock:state.dailyClock, opening: state.opening, councilPolicy: state.council?.policy, councilSeed: state.council?.seed
        }));
    }
    if (state.clockMode === 'daily') daily.settle(state,now,accrueRounds,record);
    return state.players.map(({ id, position }) => ({ id, position }));
}

function record(state, now, actor, action, details, announcement) {
    const entry = { version: state.revision + 1, round: state.roundNumber, timestamp: now, actor, action, details };
    if (announcement) entry.public = announcement;
    state.audit.push(entry);
    deliver(state, entry);
    let total = 0;
    let first = state.audit.length;
    while (first > 0 && state.audit.length - first < AUDIT_LIMIT) {
        total += Buffer.byteLength(JSON.stringify(state.audit[first - 1]));
        if (total > AUDIT_BYTES) break;
        first--;
    }
    if (first > 0) state.audit.splice(0, first);
}

function sandboxPositions(state) {
    const candidates = new Map(spawnCandidates(state.map).map(tile => [key(tile), tile]));
    for (const actor of state.players) if (actor.spawn) {
        if (!candidates.delete(key(actor.spawn))) throw new GameError('A manual spawn is occupied or ineligible.', 409);
    }
    if (candidates.size < state.players.filter(actor => !actor.spawn).length) {
        throw new GameError('The map has too few eligible spawn tiles.', 409);
    }
    const pool = [...candidates.values()];
    return state.players.map(actor => {
        if (actor.spawn) return actor.spawn;
        const index = randomInt(pool.length);
        const tile = pool[index];
        pool[index] = pool.at(-1);
        pool.pop();
        return tile;
    });
}

function accrueRounds(state, count, creditDate) {
    if (!state.council?.policy.enabled) return accrueBase(state, count, undefined, creditDate);
    if (state.status !== 'active' || !Number.isSafeInteger(count) || count < 1
        || !Number.isSafeInteger(state.roundNumber + count)) throw new GameError('Advance a positive number of rounds in an active game.');
    const from = state.roundNumber + 1;
    const industryIncome = Object.create(null);
    const effective = { ...state.pending };
    let apIncome = 0;
    const events = [];
    for (let index = 0; index < count && state.status === 'active'; index++) {
        state.roundNumber++;
        council.boundary(state);
        events.push(...state.council.results.filter(event=>event.round===state.roundNumber));
        if (state.status !== 'active') break;
        state.roundNumber--;
        const details = accrueBase(state, 1, state.council.active, creditDate);
        apIncome = details.apIncome;
        for (const actor of state.players.filter(player => player.hp > 0)) {
            council.stat(state, actor, { survival:1 });
        }
        for (const [actor, amounts] of Object.entries(details.industryIncome || {})) {
            const totals = industryIncome[actor] ||= { wood:0, metal:0 };
            totals.wood += amounts.wood;
            totals.metal += amounts.metal;
        }
    }
    return { from, to:state.roundNumber, apIncome, effective, industryIncome,
        council:events };
}

function accrueBase(state, count, law, creditDate) {
    if (state.status !== 'active' || !Number.isSafeInteger(count) || count < 1) throw new GameError('Advance a positive number of rounds in an active game.');
    const effective = { ...state.pending };
    const base = { ...state.settings, ...effective };
    const settings = effectiveSettings(base, law);
    const round = state.roundNumber + count;
    const gain = count * settings.apIncome;
    const credit = player => creditDate && player.entered && daily.dateAt(player.entered.at,state.dailyClock.schedule.zone) === creditDate
        ? 0 : gain;
    if (!Number.isSafeInteger(round) || !Number.isSafeInteger(gain)
        || state.players.some(player => player.hp > 0 && !Number.isSafeInteger(player.ap + credit(player)))) {
        throw new GameError('Round accrual would exceed the supported integer range.');
    }
    const living = state.players.filter(player => player.hp > 0);
    const revised = state.economyVersion === INDUSTRY_VERSION;
    const payouts = revised ? factoryPayouts(state.map.factories, new Set(living.map(player => player.id)), settings.production, count) : null;
    if (payouts && living.some(player => Object.entries(payouts.income[player.id] || {}).some(([resource, amount]) =>
        !Number.isSafeInteger(amount) || !Number.isSafeInteger(player[resource] + amount)))) {
        throw new GameError('Factory income would exceed the supported integer range.');
    }
    state.settings = base;
    state.pending = {};
    const from = state.roundNumber + 1;
    state.roundNumber = round;
    for (const player of living) {
        player.ap += credit(player);
        for (const [resource, amount] of Object.entries(payouts?.income[player.id] ?? {})) player[resource] += amount;
    }
    if (payouts) state.industry = { round, claims: {}, paid: payouts.paid };
    else for (const factory of state.map.factories) if (factory.operational && factory.owner) {
        factory.stored = Math.min(settings.storageCap, factory.stored + count * settings.production);
    }
    return { from, to: round, apIncome: settings.apIncome, production: settings.production, storageCap: settings.storageCap, effective, ...(payouts ? { industryIncome: payouts.income } : {}) };
}

function settleRounds(state, now) {
    if (state.clockMode === 'daily') return daily.settle(state,now,accrueRounds,record);
    if (state.clockMode === 'session') return settleSession(state, now, accrueRounds, record);
    if (state.status !== 'active' || state.clockMode === 'manual' || !Number.isSafeInteger(state.nextRoundAt) || state.nextRoundAt > now) return false;
    const firstBoundary = state.nextRoundAt;
    const interval = (state.pending?.roundInterval ?? state.settings.roundInterval)
        * (state.timingVersion === TIMING_VERSION || state.minuteMode ? 60000 : 3600000);
    const elapsed = 1 + Math.floor((now - firstBoundary) / interval);
    const count = state.council?.policy.enabled ? Math.min(elapsed, 128) : elapsed;
    const details = accrueRounds(state, count);
    state.nextRoundAt = state.status === 'active' ? firstBoundary + count * interval : null;
    record(state, now, null, 'rounds', { ...details, firstBoundary, nextBoundary: state.nextRoundAt });
    return true;
}

function finishIfNeeded(state) {
    const remaining = state.players.filter(player => player.hp > 0);
    if (remaining.length > 1) return;
    council.cancelCollective(state);
    state.status = 'finished';
    state.winner = remaining[0]?.id || null;
    state.nextRoundAt = null;
    state.remainingMs = null;
    state.sessionCheckAt = null;
}

module.exports = { playerName, newPlayer, newState, findPlayer, participant, join, start, record, settleRounds, accrueRounds, finishIfNeeded, intervalMs };
