const { GameError, makeMap, spawnCandidates, key, position } = require('./map');
const { newPlayer, playerName, findPlayer, accrueRounds, intervalMs } = require('./lifecycle');
const { validateSettings, unitsToSettings, TIMED_DEFAULTS, DEFAULTS, TIMING_VERSION } = require('./settings');
const { requireRule, eliminate } = require('./actions');
const { adminCommand, changeSettings } = require('./admin');

function checkMap(state, map) {
    const eligible = new Set(spawnCandidates(map).map(key));
    if (eligible.size < state.players.length || state.players.some(player => player.spawn && !eligible.has(key(player.spawn)))) {
        throw new GameError('The map cannot fit the roster and its assigned spawns.', 409);
    }
}

function lobbySettings(state, input) {
    requireRule(state.status === 'lobby', 'Settings are locked after the lobby starts.', 409);
    requireRule(input && Object.keys(input).every(key => ['revision','settings','duration','map','customize','reset','clockMode'].includes(key)),
        'Unknown setup fields.');
    const { map, customize, reset, clockMode } = input;
    if (reset !== undefined) requireRule(reset === true, 'Confirm resetting the lobby defaults.');
    const oldMode = state.mode || 'standard';
    if (customize !== undefined) requireRule(customize === true && oldMode !== 'sandbox', 'Only a standard lobby can switch to Custom.');
    if (clockMode !== undefined) requireRule(oldMode === 'sandbox' && ['manual','timed'].includes(clockMode), 'Only a sandbox can select clock mode.');
    const mode = customize ? 'custom' : oldMode;
    const patch = unitsToSettings(state, input.settings === undefined ? {} : input.settings, input.duration);
    const newMap = map === undefined ? state.map : makeMap(map);
    checkMap(state, newMap);
    requireRule(mode !== 'standard' || (!Object.keys(patch).length && map === undefined),
        'Switch this lobby to Custom before changing rules or map.');
    const defaults = state.timingVersion === TIMING_VERSION ? TIMED_DEFAULTS : DEFAULTS;
    const next = validateSettings(patch, reset === true ? defaults : state.settings, false, state.timingVersion);
    const changes = Object.fromEntries(Object.entries(next).filter(([name,value]) => state.settings[name] !== value));
    const old = Object.fromEntries(Object.keys(changes).map(name => [name,state.settings[name]]));
    if (!Object.keys(changes).length && newMap === state.map && mode === oldMode && (clockMode === undefined || clockMode === state.clockMode)) {
        return false;
    }
    const oldMap = newMap !== state.map ? { width: state.map.width, height: state.map.height } : undefined;
    const previousClock = state.clockMode || 'timed';
    state.settings = next;
    state.map = newMap;
    state.mode = mode;
    if (clockMode !== undefined) state.clockMode = clockMode;
    state.settingsVersion++;
    return { details: { old, new: changes, oldMode, mode, oldMap, previousClock, clockMode: state.clockMode || 'timed',
        ...(oldMap ? { map: { width: newMap.width, height: newMap.height } } : {}) },
        public: { changes, settingsVersion: state.settingsVersion, nextBoundary: {}, mode } };
}

function addFictional(state, name) {
    requireRule(state.mode === 'sandbox' && state.status === 'lobby', 'Fictional actors are configured before starting the sandbox.', 409);
    requireRule(state.players.length < spawnCandidates(state.map).length, 'No eligible deployment tile remains.', 409);
    const actor = { ...newPlayer(null, playerName(name)), fictional: true };
    state.players.push(actor);
    return actor.id;
}

function roster(state,input) {
    requireRule(state.status === 'lobby', 'The sandbox roster is locked after start.', 409);
    if (input.action === 'addActor') return { actorId: addFictional(state,input.name) };
    const actor = findPlayer(state,input.target);
    requireRule(actor, 'Choose an actor.');
    if (input.action === 'removeActor') {
        requireRule(actor.fictional === true, 'Only a fictional actor can be removed.');
        state.players = state.players.filter(player => player !== actor);
        return { actorId: actor.id, name: actor.name };
    }
    if (input.action === 'renameActor') {
        requireRule(actor.fictional === true, 'Participants choose their own display names.');
        const old = actor.name;
        actor.name = playerName(input.name);
        return { actorId: actor.id, old, new: actor.name };
    }
    const old = actor.spawn || null;
    if (input.tile === null) delete actor.spawn;
    else {
        const tile = position(state.map,input.tile);
        requireRule(spawnCandidates(state.map).some(candidate => key(candidate) === key(tile))
            && !state.players.some(player => player !== actor && player.spawn && key(player.spawn) === key(tile)),
            'Choose an unoccupied plains or forest spawn without a factory.');
        actor.spawn = tile;
    }
    return { actorId: actor.id, old, new: actor.spawn || null };
}

function reset(state, now) {
    const allowed = state.sandboxOpening?.players;
    const matches = allowed?.length === state.players.length && allowed.every(actor =>
        state.players.some(player => player.id === actor.id && player.user === actor.user));
    requireRule(matches, 'The opening roster no longer matches this sandbox.', 409);
    const snapshot = JSON.parse(JSON.stringify(state.sandboxOpening));
    const verifiedMap = makeMap({ ...snapshot.map, resourceSites: snapshot.map.factories });
    checkMap({ players: snapshot.players }, verifiedMap);
    const available = new Set(spawnCandidates(verifiedMap).map(key));
    requireRule(['manual','timed'].includes(snapshot.clockMode) && snapshot.players.every(actor =>
        actor.position && available.delete(key(actor.position)) && Number.isSafeInteger(actor.hp)
        && actor.hp === snapshot.settings.startingHp && actor.range === snapshot.settings.baseRange
        && actor.ap === snapshot.settings.startingAp && actor.wood === 0 && actor.metal === 0),
        'The opening snapshot has invalid deployment or reserves.',409);
    validateSettings(snapshot.settings, {}, false, state.timingVersion);
    const old = { epoch: state.epoch, round: state.roundNumber, status: state.status };
    const names = new Map(state.players.map(actor => [actor.id,actor.name]));
    state.players = snapshot.players.map(actor => ({...actor,name:names.get(actor.id)}));
    Object.assign(state, { map: snapshot.map, settings: snapshot.settings, clockMode: snapshot.clockMode,
        opening: snapshot.opening, pending: {}, forts: [], loot: [], status: 'active', winner: null,
        roundNumber: 0, startedAt: now, remainingMs: null, epoch: state.epoch + 1,
        settingsVersion: state.settingsVersion + 1 });
    state.nextRoundAt = state.clockMode === 'timed' ? now + intervalMs(state) : null;
    return { old, new: { epoch: state.epoch, round: 0, status: 'active' } };
}

function setReserves(state,input) {
    requireRule(['active','paused'].includes(state.status), 'Start the sandbox before editing reserves.',409);
    const actor = findPlayer(state,input.target);
    requireRule(actor?.hp > 0, 'Choose a living actor. Reset to opening to restore eliminated actors.');
    const allowed = ['hp','ap','wood','metal','range'];
    const values = input.values;
    requireRule(values && typeof values === 'object' && !Array.isArray(values) && Object.keys(values).length > 0, 'Enter reserve values.');
    const old = {};
    for (const [name,value] of Object.entries(values)) {
        requireRule(allowed.includes(name) && Number.isSafeInteger(value) && value >= 0
            && (name !== 'hp' || value <= state.settings.maxHp)
            && (name !== 'range' || value >= 1 && value <= state.settings.maxRange), 'Invalid reserve value for ' + name + '.');
        old[name] = actor[name];
    }
    requireRule(values.hp !== 0 || input.eliminate === true, 'Explicitly confirm elimination when setting HP to zero.');
    Object.assign(actor,values);
    if (actor.hp === 0) eliminate(state,actor);
    return { actorId: actor.id, old, new: { ...values } };
}

function sandboxControl(state,input,now) {
    requireRule(state.mode === 'sandbox', 'Sandbox only.',404);
    requireRule(input.confirm === true, 'Confirm the test intervention.');
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    requireRule(reason.length && reason.length <= 300, 'Enter a reason of up to 300 characters.');
    let details;
    switch(input.action) {
        case 'addActor': case 'removeActor': case 'renameActor': case 'spawn': details = roster(state,input); break;
        case 'reserves': details = setReserves(state,input); break;
        case 'grantAp': {
            const actor = findPlayer(state, input.target);
            requireRule(actor?.hp > 0, 'Choose a living actor.');
            requireRule(Number.isSafeInteger(input.amount) && input.amount > 0, 'Enter a positive whole AP grant.');
            details = { ...setReserves(state, { target: input.target, values: { ap: actor.ap + input.amount } }), amount: input.amount };
            break;
        }
        case 'reset': details = reset(state,now); break;
        case 'advance': {
            requireRule(state.clockMode === 'manual' && Number.isSafeInteger(input.count) && input.count >= 1 && input.count <= 500,
                'Advance 1 to 500 rounds on a manual clock.');
            details = accrueRounds(state,input.count);
            break;
        }
        case 'clock': {
            requireRule(['active','paused'].includes(state.status) && ['manual','timed'].includes(input.clockMode), 'Choose a clock mode in a running sandbox.');
            const old = { clockMode: state.clockMode, nextRoundAt: state.nextRoundAt };
            if (input.duration !== undefined) {
                state.settings = validateSettings(unitsToSettings(state,{},input.duration),state.settings,false,state.timingVersion);
                delete state.pending.roundInterval;
            }
            state.clockMode = input.clockMode;
            state.status = 'active';
            state.remainingMs = null;
            state.nextRoundAt = state.clockMode === 'manual' ? null : now + intervalMs(state);
            state.settingsVersion++;
            details = { old, new: { clockMode: state.clockMode, nextRoundAt: state.nextRoundAt } };
            break;
        }
        case 'settings': details = changeSettings(state, unitsToSettings(state,input.settings,input.duration), true); break;
        case 'pause': case 'resume': case 'correction': {
            const result = adminCommand(state,input,now);
            return { details: { ...result.details, test: true }, public: result.public };
        }
        default: throw new GameError('Unknown sandbox intervention.');
    }
    const { public: announcement, ...rest } = details;
    return { details: { ...rest, reason, test: true }, public: announcement || (['reset','advance','clock'].includes(input.action) ? {} : undefined) };
}

module.exports = { lobbySettings, addFictional, sandboxControl };
