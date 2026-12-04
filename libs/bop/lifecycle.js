const { randomBytes } = require('crypto');
const { GameError, makeMap, sampleSpawns, spawnCandidates } = require('./map');
const { validateSettings } = require('./settings');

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

function newState({ map, settings = {}, creator, name, observer, minuteMode }) {
    const state = {
        revision: 0, captureOpening: true, status: 'lobby', startedAt: null, nextRoundAt: null, remainingMs: null,
        roundNumber: 0, settingsVersion: 1, pending: {}, settings: validateSettings(settings),
        minuteMode: Boolean(minuteMode), map: makeMap(map), players: [], observers: observer ? [creator] : [],
        forts: [], loot: [], winner: null, audit: []
    };
    if (!observer) join(state, creator, name);
    return state;
}

function findPlayer(state, user) {
    return state.players.find(player => player.id === user);
}

function participant(state, user) {
    return state.players.find(player => player.user === user);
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
    return state.settings.roundInterval * (state.minuteMode ? 60000 : 3600000);
}

function start(state, now) {
    if (state.status !== 'lobby') throw new GameError('This game has already started.', 409);
    if (state.players.length < 2) throw new GameError('At least two participants are needed to start.', 409);
    const positions = sampleSpawns(state.map, state.players.length);
    state.players.forEach((player, i) => {
        Object.assign(player, {
            position: positions[i], hp: state.settings.startingHp, ap: state.settings.startingAp,
            range: state.settings.baseRange
        });
    });
    if (state.captureOpening) {
        state.opening = {
            terrainRows: [...state.map.terrainRows],
            factories: state.map.factories.map(({ x, y, resource, operational, owner }) => ({ x, y, resource, operational, owner })),
            players: state.players.map(({ id, position }) => ({ id, position: { ...position } })),
            settings: { ...state.settings }
        };
        delete state.captureOpening;
    }
    state.status = 'active';
    state.startedAt = now;
    state.nextRoundAt = now + intervalMs(state);
    return state.players.map(({ id, position }) => ({ id, position }));
}

function record(state, now, actor, action, details, announcement) {
    const entry = { version: state.revision + 1, round: state.roundNumber, timestamp: now, actor, action, details };
    if (announcement) entry.public = announcement;
    state.audit.push(entry);
    let total = 0;
    let first = state.audit.length;
    while (first > 0 && state.audit.length - first < AUDIT_LIMIT) {
        total += Buffer.byteLength(JSON.stringify(state.audit[first - 1]));
        if (total > AUDIT_BYTES) break;
        first--;
    }
    if (first > 0) state.audit.splice(0, first);
}

function settleRounds(state, now) {
    if (state.status !== 'active' || state.nextRoundAt > now) return false;

    const firstBoundary = state.nextRoundAt;
    const previousRound = state.roundNumber;
    const effective = { ...state.pending };
    // Income and production apply to the first due round. The interval changes
    // the time from that boundary to the following one.
    Object.assign(state.settings, effective);
    state.pending = {};
    const interval = intervalMs(state);
    const count = 1 + Math.floor((now - firstBoundary) / interval);
    state.roundNumber += count;
    state.nextRoundAt += count * interval;
    state.players.forEach(player => {
        if (player.hp > 0) player.ap += count * state.settings.apIncome;
    });
    state.map.factories.forEach(factory => {
        if (factory.operational && factory.owner) {
            factory.stored = Math.min(state.settings.storageCap, factory.stored + count * state.settings.production);
        }
    });
    record(state, now, null, 'rounds', {
        from: previousRound + 1, to: state.roundNumber, firstBoundary, nextBoundary: state.nextRoundAt,
        apIncome: state.settings.apIncome, production: state.settings.production,
        storageCap: state.settings.storageCap, effective
    });
    return true;
}

function finishIfNeeded(state) {
    const remaining = state.players.filter(player => player.hp > 0);
    if (remaining.length > 1) return;
    state.status = 'finished';
    state.winner = remaining[0]?.id || null;
    state.nextRoundAt = null;
    state.remainingMs = null;
}

module.exports = { playerName, newState, findPlayer, participant, join, start, record, settleRounds, finishIfNeeded, intervalMs };
