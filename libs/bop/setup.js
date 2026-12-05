const { GameError, makeMap, spawnCandidates, key, position } = require('./map');
const { newPlayer, playerName, findPlayer, accrueRounds, intervalMs } = require('./lifecycle');
const { validateSettings, unitsToSettings, defaultsFor } = require('./settings');
const { requireRule, eliminate } = require('./actions');
const { stageDemonstration } = require('./demo');
const { adminCommand, changeSettings } = require('./admin');
const { validateSchedule, measure, startSessionClock, openManualWindow } = require('./session_clock');

const council = require('./council');
const daily = require('./daily_clock');
const { presetMap } = require('./presets');

function checkMap(state, map) {
    const eligible = new Set(spawnCandidates(map).map(key));
    if (eligible.size < state.players.length || state.players.some(player => player.spawn && !eligible.has(key(player.spawn)))) {
        throw new GameError('The map cannot fit the roster and its assigned spawns.', 409);
    }
}

function lobbySettings(state, input) {
    requireRule(!state.demonstration, 'The demonstration preset has fixed lobby settings.', 409);
    requireRule(state.status === 'lobby', 'Settings are locked after the lobby starts.', 409);
    requireRule(input && Object.keys(input).every(key => ['revision','settings','duration','map','mapPreset','customize','reset','clockMode','sessionSchedule','dailyConfig'].includes(key)),
        'Unknown setup fields.');
    const { map, mapPreset, customize, reset, clockMode } = input;
    if (reset !== undefined) requireRule(reset === true, 'Confirm resetting the lobby defaults.');
    const oldMode = state.mode || 'standard';
    if (customize !== undefined) requireRule(customize === true && oldMode !== 'sandbox', 'Only a standard lobby can switch to Custom.');

    const mode = customize ? 'custom' : oldMode;
    const nextClock = clockMode ?? state.clockMode ?? 'timed';
    requireRule(nextClock === 'daily' || nextClock === 'timed' || mode === 'sandbox' && nextClock === 'manual' || mode !== 'standard' && nextClock === 'session', 'Choose a clock supported by this game mode.');
    const previousDaily = state.dailyClock;
    const dailyClock = nextClock === 'daily' ? input.dailyConfig ? daily.configuration(input.dailyConfig,Date.now()) : previousDaily : undefined;
    requireRule(nextClock !== 'daily' || dailyClock, 'Configure daily campaign timing.');
    const previousSchedule = state.sessionSchedule;
    const schedule = nextClock === 'session' ? input.sessionSchedule === undefined ? previousSchedule : validateSchedule(input.sessionSchedule) : undefined;
    requireRule(nextClock !== 'session' || schedule && (mode === 'sandbox' || schedule.once.length || schedule.weekly.length),
        'Add at least one scheduled window for a Custom game.');
    const patch = unitsToSettings(state, input.settings === undefined ? {} : input.settings, input.duration);
    requireRule(mapPreset === undefined || map === undefined, 'Choose one map source.');
    const newMap = mapPreset !== undefined ? presetMap(mapPreset) : map === undefined ? state.map : makeMap(map);
    checkMap(state, newMap);
    requireRule(mode !== 'standard' || (!Object.keys(patch).length && map === undefined),
        'Switch this lobby to Custom before changing rules or map.');
    const defaults = defaultsFor(state.timingVersion, state.economyVersion);
    const next = validateSettings(patch, reset === true ? defaults : state.settings, false, state.timingVersion, state.economyVersion);
    const changes = Object.fromEntries(Object.entries(next).filter(([name,value]) => state.settings[name] !== value));
    const old = Object.fromEntries(Object.keys(changes).map(name => [name,state.settings[name]]));
    if (!Object.keys(changes).length && newMap === state.map && mode === oldMode && nextClock === (state.clockMode || 'timed')
        && JSON.stringify(schedule) === JSON.stringify(previousSchedule) && JSON.stringify(dailyClock) === JSON.stringify(previousDaily)) {
        return false;
    }
    const oldMap = newMap !== state.map ? { width: state.map.width, height: state.map.height } : undefined;
    const previousClock = state.clockMode || 'timed';
    state.settings = next;
    state.map = newMap;
    if (mapPreset !== undefined) state.mapPreset = mapPreset;
    else if (map !== undefined) delete state.mapPreset;
    state.mode = mode;
    if (clockMode !== undefined) state.clockMode = nextClock;
    if (dailyClock) state.dailyClock = dailyClock;
    else delete state.dailyClock;
    if (schedule) state.sessionSchedule = schedule;
    else delete state.sessionSchedule;
    state.settingsVersion++;
    return { details: { old, new: changes, oldMode, mode, oldMap, previousClock, previousSchedule, schedule, clockMode: state.clockMode || 'timed',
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
    requireRule(!state.demonstration, 'The demonstration preset has fixed deployments and roster.', 409);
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

function reset(state, now, skipStaging = false) {
    const allowed = state.sandboxOpening?.players;
    const matches = allowed?.length === state.players.length && allowed.every(actor =>
        state.players.some(player => player.id === actor.id && player.user === actor.user));
    requireRule(matches, 'The opening roster no longer matches this sandbox.', 409);
    const snapshot = JSON.parse(JSON.stringify(state.sandboxOpening));
    requireRule(snapshot.economyVersion === state.economyVersion, 'The opening economy does not match.', 409);
    const verifiedMap = makeMap({ ...snapshot.map, resourceSites: snapshot.map.factories });
    checkMap({ players: snapshot.players }, verifiedMap);
    const available = new Set(spawnCandidates(verifiedMap).map(key));
    requireRule(['manual','timed','session','daily'].includes(snapshot.clockMode) && snapshot.players.every(actor =>
        actor.position && available.delete(key(actor.position)) && Number.isSafeInteger(actor.hp)
        && actor.hp === snapshot.settings.startingHp && actor.range === snapshot.settings.baseRange
        && actor.ap === (snapshot.clockMode === 'daily' ? 0 : snapshot.settings.startingAp) && actor.wood === (snapshot.settings.startingWood ?? 0)
        && actor.metal === (snapshot.settings.startingMetal ?? 0)),
        'The opening snapshot has invalid deployment or reserves.',409);
    validateSettings(snapshot.settings, {}, false, state.timingVersion, state.economyVersion);
    const old = { epoch: state.epoch, round: state.roundNumber, status: state.status };
    const names = new Map(state.players.map(actor => [actor.id,actor.name]));
    state.players = snapshot.players.map(actor => ({...actor,name:names.get(actor.id)}));
    Object.assign(state, { map: snapshot.map, settings: snapshot.settings, clockMode: snapshot.clockMode,
        opening: snapshot.opening, sessionSchedule: snapshot.sessionSchedule, dailyClock:snapshot.dailyClock, pending: {}, forts: [], loot: [], status: 'active', winner: null,
        roundNumber: 0, startedAt: now, remainingMs: null, epoch: state.epoch + 1,
        settingsVersion: state.settingsVersion + 1 });
    if (snapshot.industry) state.industry = snapshot.industry;
    else delete state.industry;
    delete state.winners;
    delete state.orderReceipts;
    if (state.council || snapshot.councilPolicy) {
        const current = state.council;
        council.initialize(state,current?.policy || snapshot.councilPolicy,snapshot.councilSeed || current?.seed);
        if (current?.disabled) state.council.disabled = current.disabled;
        if (current?.rules) state.council.rules = current.rules;
    }
    council.open(state);
    delete state.termination;
    delete state.finishedAt;
    delete state.manualSession;
    state.sessionCheckAt = null;
    if (state.clockMode === 'daily') daily.initialize(state,now);
    else if (state.clockMode === 'session') startSessionClock(state, now);
    else state.nextRoundAt = state.clockMode === 'timed' ? now + intervalMs(state) : null;
    const staging = skipStaging ? undefined : stageDemonstration(state, now);
    return { old, new: { epoch: state.epoch, round: state.roundNumber, status: 'active' }, staging };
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

function isolatedSandbox(state) {
    requireRule(state.mode === 'sandbox' && state.players.every(actor=>actor.fictional && actor.user===null),
        'Use a controller-only sandbox with fictional actors for these tests.',409);
}

function testRoster(state,input,now) {
    requireRule(state.status === 'active','Start the sandbox before staging its roster.',409);
    const jurors = state.players.filter(actor=>actor.hp===0);
    const living = state.players.filter(actor=>actor.hp>0);
    function restore(actor) {
        const available = spawnCandidates(state.map).filter(tile=>state.players.every(player=>player.hp===0 || key(player.position)!==key(tile)));
        const tile = available.find(candidate=>actor.position && key(candidate)===key(actor.position)) || available[0];
        requireRule(tile,'No unoccupied spawn tile is available.');
        return adminCommand(state,{action:'restoreActor',target:actor.id,tile,reason:input.reason,values:{
            hp:state.settings.startingHp,ap:state.clockMode==='daily' ? 0 : state.settings.startingAp,
            wood:state.settings.startingWood ?? 0,metal:state.settings.startingMetal ?? 0,range:state.settings.baseRange
        }},now,true);
    }
    if (input.operation === 'toggle') {
        const actor = findPlayer(state,input.target);
        requireRule(actor && (!actor.hp || living.length>2),'Choose a fictional actor and keep two survivors.');
        if (actor.hp) eliminate(state,actor);
        else restore(actor);
        return {operation:input.operation,actorId:actor.id};
    }
    requireRule(input.operation === 'stage' && Number.isSafeInteger(input.count) && input.count>=0 && input.count<=state.players.length-2,
        'Choose an eliminated count that leaves at least two survivors.');
    const delta = input.count - jurors.length;
    if (delta>0) for (const actor of living.slice(-delta)) eliminate(state,actor);
    if (delta<0) for (const actor of jurors.slice(0,-delta)) restore(actor);
    return {operation:input.operation,eliminated:input.count};
}

function sandboxControl(state,input,now) {
    requireRule(state.mode === 'sandbox', 'Sandbox only.',404);
    requireRule(state.status !== 'terminated' || input.action === 'reset', 'Only restoring the sandbox opening is allowed after termination.', 409);
    requireRule(input.confirm === true, 'Confirm the test intervention.');
    const reason = ['advance','grantAp','quickTest','testBoundary','testRoster','testPolitics'].includes(input.action)
        ? 'Sandbox playtest' : typeof input.reason === 'string' ? input.reason.trim() : '';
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
        case 'quickTest': {
            isolatedSandbox(state);
            requireRule(state.status==='active' && state.council?.policy.enabled,'Use an active fictional sandbox with Council enabled.',409);
            const operation = input.operation;
            requireRule(['jury','proposal','law'].includes(operation),'Choose a quick test.');
            if (operation==='law') {
                details=council.sandboxPolitics(state,{operation:'apply',bill:'industry'});
                break;
            }
            const minimum = operation==='jury' ? state.council.rules?.awardRatio ?? 3 : state.council.rules?.minorJurors ?? 3;
            const eliminated = state.players.filter(actor=>actor.hp===0).length;
            testRoster(state,{operation:'stage',count:Math.max(eliminated,minimum),reason},now);
            if (operation==='proposal') details=council.sandboxPolitics(state,{operation:'stage',bill:'medical'});
            else {
                council.administer(state,{action:'councilOverride',operation:'reopen',window:'jury'});
                details={operation};
            }
            details.actorId=state.players.find(actor=>actor.hp===0)?.id;
            break;
        }
        case 'testRoster':
            isolatedSandbox(state);
            details = testRoster(state,input,now);
            break;
        case 'testPolitics':
            isolatedSandbox(state);
            requireRule(state.status==='active','Start the sandbox before testing politics.',409);
            details = council.sandboxPolitics(state,input);
            break;
        case 'testBoundary': {
            isolatedSandbox(state);
            requireRule(['next','ballot'].includes(input.operation),'Choose a test deadline.');
            const count = input.operation==='next' ? 1 : (state.council?.session?.closes ?? 0)-state.roundNumber;
            requireRule(Number.isSafeInteger(count) && count>0 && count<=12,'No future legislative deadline is available.',409);
            requireRule(['daily','manual'].includes(state.clockMode),'Use manual rounds or an opened daily clock for boundary tests.',409);
            details = state.clockMode==='daily' ? daily.advanceTest(state,count,now,accrueRounds) : accrueRounds(state,count);
            break;
        }
        case 'testFirstOpening': {
            isolatedSandbox(state);
            const existing = state.dailyClock;
            const config = existing ? {
                mode:'manual',apTime:existing.apTime,schedule:{
                    zone:existing.schedule.zone,duration:existing.schedule.duration,weekly:[],once:[]
                }
            } : {mode:'manual',apTime:'19:00',schedule:{zone:'UTC',duration:120,weekly:[],once:[]}};
            details = reset(state,now,true);
            state.clockMode = 'daily';
            state.dailyClock = daily.configuration(config,now);
            if (state.opening) state.opening.clockMode = 'daily';
            for (const actor of state.players) actor.ap = 0;
            daily.initialize(state,now);
            break;
        }
        case 'advance': {
            requireRule(state.clockMode === 'manual' && Number.isSafeInteger(input.count) && input.count >= 1 && input.count <= 500,
                'Advance 1 to 500 rounds on a manual clock.');
            details = accrueRounds(state,input.count);
            break;
        }
        case 'openSession': {
            details = { old: state.manualSession || null, new: openManualWindow(state, now, input.minutes), effectiveAt: now };
            break;
        }
        case 'clock': {
            requireRule(state.clockMode !== 'daily' && ['active','paused'].includes(state.status) && ['manual','timed','session'].includes(input.clockMode), 'Choose a clock mode in a running sandbox.');
            const old = { clockMode: state.clockMode, nextRoundAt: state.nextRoundAt, schedule: state.sessionSchedule, roundInterval: state.settings.roundInterval };
            const oldInterval = intervalMs(state);
            const remaining = state.clockMode === 'session'
                ? (state.status === 'paused' ? state.sessionRemainingMs : measure(state, now).remaining)
                : state.clockMode === 'timed' ? (state.remainingMs ?? state.nextRoundAt - now) : state.sessionRemainingMs;
            if (input.duration !== undefined) {
                state.settings = validateSettings(unitsToSettings(state,{},input.duration),state.settings,false,state.timingVersion,state.economyVersion);
                delete state.pending.roundInterval;
            }
            const elapsed = Number.isSafeInteger(remaining) ? Math.max(0, oldInterval - remaining) : 0;
            const nextRemaining = Math.max(1, intervalMs(state) - elapsed);
            state.clockMode = input.clockMode;
            state.status = 'active';
            state.remainingMs = null;
            state.sessionCheckAt = null;
            state.sessionRemainingMs = nextRemaining;
            delete state.manualSession;
            if (state.clockMode === 'session') {
                state.sessionSchedule = validateSchedule(input.sessionSchedule, now);
                delete state.pending.roundInterval;
                startSessionClock(state, now, nextRemaining);
            } else {
                delete state.sessionSchedule;
                state.nextRoundAt = state.clockMode === 'manual' ? null : now + nextRemaining;
            }
            state.settingsVersion++;
            details = { old, new: { clockMode: state.clockMode, nextRoundAt: state.nextRoundAt,
                schedule: state.sessionSchedule, roundInterval: state.settings.roundInterval }, effectiveAt: now };
            break;
        }
        case 'councilFixture': {
            requireRule(state.council?.policy.enabled && !state.demonstration && state.clockMode === 'manual'
                && [15,25].includes(state.players.length) && state.players.every(actor => actor.fictional && actor.user === null)
                && [0,2,3,5,6,8,9,12,21].includes(input.count) && input.count < state.players.length - 1,
            'Use a manual council sandbox with 15 or 25 fictional actors and enough survivors.');
            const stage = reset(state,now);
            for (const actor of state.players.slice(state.players.length - input.count)) eliminate(state,actor);
            const rounds = accrueRounds(state,2);
            details = { ...stage, fixture:input.count, rounds };
            break;
        }
        case 'councilPolicy': case 'councilBill': case 'councilCancel': case 'councilShipment': case 'councilDropFixture':
            details = council.administer(state,input); break;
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
