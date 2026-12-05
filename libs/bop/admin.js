const { GameError, makeMap, spawnCandidates, position, terrainAt, isLand, setTerrain } = require('./map');
const { findPlayer, accrueRounds, intervalMs } = require('./lifecycle');
const { validateSettings, BOUNDARY_KEYS, unitsToSettings, INDUSTRY_VERSION } = require('./settings');
const { measure, startSessionClock } = require('./session_clock');
const { requireRule, eliminate, occupiedByOther, factoryAt, fortAt } = require('./actions');

const council = require('./council');

function adminCommand(state, input, now) {
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    requireRule(reason.length > 0 && reason.length <= 300, 'A reason of up to 300 characters is required.');
    requireRule(state.status !== 'terminated', 'This game has been terminated.', 409);
    let result;
    switch (input.action) {
        case 'terminate': {
            requireRule(input.confirm === true && ['lobby', 'active', 'paused'].includes(state.status),
                'Confirm termination of a lobby or an ongoing game.', 409);
            const old = state.status;
            Object.assign(state, { status: 'terminated', termination: { at: now, reason }, winner: null,
                nextRoundAt: null, remainingMs: null, sessionCheckAt: null, pending: {} });
            delete state.manualSession;
            if (state.council) {
                state.council.secret = {};
                council.cancelCollective(state);
            }
            result = { old, new: state.status };
            break;
        }
        case 'settings': result = changeSettings(state, unitsToSettings(state, input.settings, input.duration)); break;
        case 'forceRound': {
            requireRule(input.confirm === true && state.status === 'active' && !['manual','session'].includes(state.clockMode),
                'Confirm advancing one active timed round and restarting its deadline.');
            const oldDeadline = state.nextRoundAt;
            const accrual = accrueRounds(state,1);
            state.nextRoundAt = state.status === 'active' ? now + intervalMs(state) : null;
            result = { ...accrual, oldDeadline, newDeadline: state.nextRoundAt, public: { nextRoundAt: state.nextRoundAt } };
            break;
        }
        case 'pause':
            requireRule(state.status === 'active' && state.clockMode !== 'manual', 'Only an active clock can be paused.', 409);
            if (state.clockMode === 'session') state.sessionRemainingMs = measure(state, now).remaining;
            state.remainingMs = state.clockMode === 'session' ? null : state.nextRoundAt - now;
            state.sessionCheckAt = null;
            state.nextRoundAt = null;
            state.status = 'paused';
            result = { old: 'active', new: 'paused', public: {} };
            break;
        case 'resume':
            requireRule(state.status === 'paused', 'Only a paused game can be resumed.', 409);
            state.nextRoundAt = state.clockMode === 'manual' ? null : now + state.remainingMs;
            state.remainingMs = null;
            state.status = 'active';
            if (state.clockMode === 'session') startSessionClock(state, now, state.sessionRemainingMs);
            result = { old: 'paused', new: 'active', public: {} };
            break;
        case 'jury':
            requireRule(!state.council?.policy.enabled, 'Council awards settle through the juror ballot.', 409);
            result = adjust(state,input);
            break;
        case 'adjust': result = adjust(state,input); break;
        case 'councilPolicy': case 'councilBill': case 'councilCancel': case 'councilShipment':
            result = { ...council.administer(state,input), public:{} }; break;
        case 'correction': result = correct(state, input); break;
        case 'map':
            requireRule(state.status === 'lobby' && input.confirm === true, 'Map replacement is limited to the lobby and requires confirmation.');
            result = { old: state.map, new: makeMap(input.map), public: {} };
            requireRule(spawnCandidates(result.new).length >= state.players.length, 'The replacement map has too few eligible tiles.');
            state.map = result.new;
            delete state.mapPreset;
            break;
        default: throw new GameError('Unknown administrator action.');
    }
    const { public: announcement, ...details } = result;
    return { details: { ...details, reason }, public: announcement };
}

function changeSettings(state, patch, sandbox = false) {
    requireRule(state.status !== 'finished', 'A finished game cannot be rebalanced.', 409);
    const active = state.status !== 'lobby';
    requireRule(!active || state.clockMode !== 'session' || !Object.hasOwn(patch, 'roundInterval'),
        'The session round interval is locked after start.', 409);
    const current = { ...state.settings, ...state.pending };
    const validated = validateSettings(patch, current, active && !sandbox, state.timingVersion, state.economyVersion);
    requireRule(state.players.every(player => player.hp <= validated.maxHp && player.range <= validated.maxRange),
        'Existing actors exceed the proposed cap. Correct reserves before reducing it.');
    requireRule(state.map.factories.every(factory => factory.stored <= validated.storageCap),
        'Existing factory stock exceeds the proposed storage cap.');
    const old = {};
    const next = {};
    const scheduled = {};
    for (const key of Object.keys(patch)) {
        old[key] = current[key];
        if (old[key] === validated[key]) continue;
        next[key] = validated[key];
        if (active && BOUNDARY_KEYS.has(key)) {
            if (validated[key] === state.settings[key]) delete state.pending[key];
            else state.pending[key] = validated[key];
            scheduled[key] = validated[key];
        } else {
            state.settings[key] = validated[key];
        }
    }
    requireRule(Object.keys(next).length > 0, 'No setting changed.');
    state.settingsVersion++;
    return { old, new: next, public: { changes: next, nextBoundary: scheduled, settingsVersion: state.settingsVersion } };
}

function adjust(state, input) {
    requireRule(['active', 'paused'].includes(state.status), 'Adjustments require a game in progress.', 409);
    const target = findPlayer(state, input.target);
    requireRule(target?.hp > 0, 'Choose a living participant.');
    const jury = input.action === 'jury';
    const resource = jury ? 'ap' : input.resource;
    requireRule(['ap', 'hp', 'wood', 'metal', 'range'].includes(resource), 'Unknown reserve.');
    const amount = input.amount;
    requireRule(Number.isSafeInteger(amount) && Math.abs(amount) <= 1000000 && amount !== 0 && (!jury || amount > 0), 'Enter a valid whole-number change.');
    const old = target[resource];
    const next = old + amount;
    requireRule(Number.isSafeInteger(next) && next >= 0 && (resource !== 'hp' || next <= state.settings.maxHp)
        && (resource !== 'range' || next >= 1 && next <= state.settings.maxRange),
        'The adjustment would exceed the allowed reserve.');
    target[resource] = next;
    if (resource === 'hp' && next === 0) eliminate(state, target);
    return { target: target.id, resource, old, new: next, public: jury ? { target: target.id, amount } : undefined };
}

function correct(state, input) {
    requireRule(['active', 'paused'].includes(state.status) && input.confirm === true,
        'Corrections require explicit confirmation and a game in progress.');
    const tile = position(state.map, input.tile);
    const terrain = terrainAt(state.map, tile);
    let old;
    let next;
    switch (input.kind) {
        case 'position': {
            const target = findPlayer(state, input.target);
            requireRule(target?.hp > 0 && !occupiedByOther(state, target, tile), 'Choose a living participant and an open tile.');
            old = target.position;
            next = tile;
            target.position = tile;
            break;
        }
        case 'fort': {
            const fort = fortAt(state, tile);
            requireRule(typeof input.present === 'boolean' && (!input.present || isLand(terrain)), 'Fortifications require land.');
            old = Boolean(fort);
            next = input.present;
            if (fort && !next) state.forts.splice(state.forts.indexOf(fort), 1);
            if (!fort && next) state.forts.push({ ...tile, durability: 1 });
            break;
        }
        case 'bridge':
            requireRule(['B', 'R'].includes(terrain) && typeof input.present === 'boolean', 'Choose a river or bridge tile.');
            old = terrain;
            next = input.present ? 'B' : 'R';
            setTerrain(state.map, tile, next);
            break;
        case 'factory': {
            const factory = factoryAt(state, tile);
            const { operational, owner, stored = 0 } = input;
            requireRule(state.economyVersion !== INDUSTRY_VERSION || stored === 0, 'This economy does not use factory stock.');
            requireRule(factory && typeof operational === 'boolean' && (owner === null || findPlayer(state, owner)?.hp > 0)
                && Number.isInteger(stored) && stored >= 0 && stored <= state.settings.storageCap
                && (operational || (owner === null && stored === 0)), 'Enter a valid factory status, living owner and stock.');
            old = { operational: factory.operational, owner: factory.owner, stored: factory.stored };
            next = { operational, owner, stored };
            Object.assign(factory, next);
            break;
        }
        default: throw new GameError('Unknown correction type.');
    }
    return { kind: input.kind, tile, target: input.kind === 'position' ? input.target : undefined,
        old, new: next, public: input.publish === true ? {} : undefined };
}

module.exports = { adminCommand, changeSettings };
