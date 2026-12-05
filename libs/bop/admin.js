const { GameError, makeMap, spawnCandidates, position, terrainAt, isLand, setTerrain, sameTile, TERRAIN } = require('./map');
const { findPlayer, accrueRounds, intervalMs, record } = require('./lifecycle');
const { validateSettings, BOUNDARY_KEYS, unitsToSettings, INDUSTRY_VERSION } = require('./settings');
const { measure, startSessionClock, validateSchedule } = require('./session_clock');
const { requireRule, eliminate, occupiedByOther, factoryAt, fortAt, lootAt } = require('./actions');

const council = require('./council');
const daily = require('./daily_clock');

function adminCommand(state, input, now, privileged = false) {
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
                for (const key of ['jury','session','active','drop','upcoming']) delete state.council[key];
            }
            result = { old, new: state.status };
            break;
        }
        case 'settings':
            result = changeSettings(state,unitsToSettings(state,input.settings,input.duration),privileged,input.immediate === true,now);
            break;
        case 'campaignTiming':
            requireRule(input.confirm === true,'Confirm this campaign timing change.');
            result = { ...daily.command(state,input,now,accrueRounds,record),public:{} };
            break;
        case 'clock':
            requireRule(state.clockMode !== 'daily','Use Campaign timing for this game.',409);
            requireRule(privileged,'Administrator clock override required.',403);
            result = overrideClock(state,input,now);
            break;
        case 'restoreActor':
            requireRule(privileged,'Administrator actor restoration required.',403);
            result = restoreActor(state,input);
            break;
        case 'councilInitialize':
            requireRule(privileged && !state.council && ['lobby','active','paused'].includes(state.status),
                'Council cannot be initialized for this game.',409);
            requireRule(input.confirmRound === state.roundNumber, 'Review the round that Council activation will follow.',409);
            council.initialize(state,council.policy({},true));
            if (state.status !== 'lobby') {
                state.council.activateAt = state.roundNumber + 1;
                state.council.nextRegular = state.roundNumber + 3;
            }
            result = { old:false,new:true,activateAt:state.council.activateAt,public:{activateAt:state.council.activateAt} };
            break;
        case 'forceRound': {
            requireRule(input.confirm === true && state.clockMode !== 'daily' && state.status === 'active' && (privileged || !['manual','session'].includes(state.clockMode)),
                'Confirm advancing one active timed round and restarting its deadline.');
            const oldDeadline = state.nextRoundAt;
            const accrual = accrueRounds(state,1);
            if (!['manual','session'].includes(state.clockMode)) state.nextRoundAt = state.status === 'active' ? now + intervalMs(state) : null;
            result = { ...accrual, oldDeadline, newDeadline: state.nextRoundAt, public: { nextRoundAt: state.nextRoundAt } };
            break;
        }
        case 'pause':
            requireRule(state.status === 'active' && (privileged || state.clockMode !== 'manual'), 'Only an active clock can be paused.', 409);
            if (state.clockMode === 'session') state.sessionRemainingMs = measure(state, now).remaining;
            state.remainingMs = Number.isSafeInteger(state.nextRoundAt) && state.clockMode !== 'session' ? state.nextRoundAt - now : null;
            state.sessionCheckAt = null;
            state.nextRoundAt = null;
            state.status = 'paused';
            result = { old: 'active', new: 'paused', public: {} };
            break;
        case 'resume':
            requireRule(state.status === 'paused', 'Only a paused game can be resumed.', 409);
            state.nextRoundAt = state.clockMode === 'manual' ? null : now + (state.remainingMs ?? intervalMs(state));
            state.remainingMs = null;
            state.status = 'active';
            if (state.clockMode === 'daily') daily.resume(state,now);
            if (state.clockMode === 'session') startSessionClock(state, now, state.sessionRemainingMs);
            result = { old: 'paused', new: 'active', public: {} };
            break;
        case 'jury':
            requireRule(!state.council?.policy.enabled, 'Council awards settle through the juror ballot.', 409);
            result = adjust(state,input);
            break;
        case 'adjust': result = adjust(state,input); break;
        case 'councilRules': case 'councilOverride':
            requireRule(privileged,'Administrator Council override required.',403);
            result = { ...council.administer(state,input),public:{} }; break;
        case 'councilPolicy': case 'councilBill': case 'councilCancel': case 'councilShipment':
            result = { ...council.administer(state,input), public:{} }; break;
        case 'correction': result = correct(state,input,privileged); break;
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
    return { details: { ...details, reason }, public: announcement ?? (privileged ? {} : undefined) };
}

function changeSettings(state, patch, override = false, immediate = false, now = Date.now()) {
    requireRule(state.status !== 'finished', 'A finished game cannot be rebalanced.', 409);
    const active = state.status !== 'lobby';
    if (active && state.clockMode === 'daily' && patch.roundInterval === state.settings.roundInterval) delete patch.roundInterval;
    requireRule(!active || state.clockMode !== 'daily' || !Object.hasOwn(patch,'roundInterval'), 'Edit the daily AP time in Campaign timing.',409);
    requireRule(!active || state.clockMode !== 'session' || override && immediate || !Object.hasOwn(patch, 'roundInterval'),
        'The session round interval is locked after start.', 409);
    const current = { ...state.settings, ...state.pending };
    const validated = validateSettings(patch, current, active && !override, state.timingVersion, state.economyVersion);
    requireRule(state.players.every(player => player.hp <= validated.maxHp && player.range <= validated.maxRange),
        'Existing actors exceed the proposed cap. Correct reserves before reducing it.');
    requireRule(state.map.factories.every(factory => factory.stored <= validated.storageCap),
        'Existing factory stock exceeds the proposed storage cap.');
    const old = {};
    const next = {};
    const scheduled = {};
    for (const key of Object.keys(patch)) {
        old[key] = immediate ? state.settings[key] : current[key];
        if (old[key] === validated[key]) continue;
        next[key] = validated[key];
        if (active && BOUNDARY_KEYS.has(key) && !immediate) {
            if (validated[key] === state.settings[key]) delete state.pending[key];
            else state.pending[key] = validated[key];
            scheduled[key] = validated[key];
        } else {
            state.settings[key] = validated[key];
            delete state.pending[key];
        }
    }
    requireRule(Object.keys(next).length > 0, 'No setting changed.');
    if (active && immediate && next.roundInterval !== undefined) {
        if (state.status === 'paused') {
            if (state.clockMode === 'session') state.sessionRemainingMs = intervalMs(state);
            else state.remainingMs = intervalMs(state);
        } else if (state.clockMode === 'session') startSessionClock(state,now);
        else if (state.clockMode !== 'manual') state.nextRoundAt = now + intervalMs(state);
    }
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

function correct(state, input, privileged) {
    requireRule(['active', 'paused'].includes(state.status) && input.confirm === true,
        'Corrections require explicit confirmation and a game in progress.');
    const tile = position(state.map, input.tile);
    const terrain = terrainAt(state.map, tile);
    let old;
    let next;
    switch (input.kind) {
        case 'terrain': {
            const type = input.terrain;
            requireRule(privileged && typeof type === 'string' && Object.hasOwn(TERRAIN,type)
                && (isLand(type) || !factoryAt(state,tile) && !fortAt(state,tile)
                    && ![state.council?.drop,state.council?.upcoming].some(drop=>drop && sameTile(drop.tile,tile))),'Choose valid terrain that preserves structures.');
            old = terrain;
            next = type;
            setTerrain(state.map,tile,type);
            break;
        }
        case 'factorySite': {
            const factory = factoryAt(state,tile);
            requireRule(privileged && ['add','remove','move'].includes(input.operation),'Choose a factory site operation.');
            old = factory && { ...factory };
            if (input.operation === 'add') {
                requireRule(!factory && isLand(terrain) && ['wood','metal'].includes(input.resource),'Choose unused land and a resource.');
                next = { ...tile,resource:input.resource,operational:true,owner:null,stored:0 };
                state.map.factories.push(next);
            } else {
                requireRule(factory,'Select the existing factory site.');
                if (input.operation === 'remove') state.map.factories.splice(state.map.factories.indexOf(factory),1);
                else {
                    const to = position(state.map,input.destination);
                    requireRule(!factoryAt(state,to) && isLand(terrainAt(state.map,to)),'Choose unused land for the destination.');
                    Object.assign(factory,to);
                    next = { ...factory };
                }
                clearIndustrySite(state,tile);
            }
            break;
        }
        case 'loot': {
            const cache = lootAt(state,tile);
            const { wood,metal } = input;
            requireRule(privileged && [wood,metal].every(value=>Number.isSafeInteger(value) && value>=0),
                'Enter nonnegative whole loot amounts.');
            old = cache && { ...cache };
            if (cache) state.loot.splice(state.loot.indexOf(cache),1);
            if (wood || metal) {
                next = { ...tile,wood,metal };
                state.loot.push(next);
            }
            break;
        }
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

function clearIndustrySite(state,tile) {
    if (!state.industry) return;
    const key = tile.x+','+tile.y;
    delete state.industry.paid[key];
    for (const claims of Object.values(state.industry.claims)) delete claims[key];
}

function restoreActor(state,input) {
    requireRule(['active','paused'].includes(state.status),'Restore actors only while a game is in progress.',409);
    const actor = findPlayer(state,input.target);
    const tile = position(state.map,input.tile);
    requireRule(actor && actor.hp===0 && !occupiedByOther(state,actor,tile) && isLand(terrainAt(state.map,tile)),
        'Choose an eliminated actor and empty land.');
    const values = input.values;
    requireRule(values && Object.keys(values).length===5
        && ['hp','ap','wood','metal','range'].every(field=>Number.isSafeInteger(values[field]) && values[field]>=0)
        && values.hp>0 && values.hp<=state.settings.maxHp && values.range>0 && values.range<=state.settings.maxRange,
    'Enter complete reserves within the active limits.');
    const old = { hp:actor.hp,ap:actor.ap,wood:actor.wood,metal:actor.metal,range:actor.range,position:actor.position };
    Object.assign(actor,values,{position:tile});
    council.invalidateElectorate(state,actor.id);
    return { target:actor.id,old,new:{...values,position:tile},public:{} };
}

function overrideClock(state,input,now) {
    requireRule(['active','paused'].includes(state.status) && ['manual','timed','session'].includes(input.clockMode),
        'Choose a clock for an ongoing game.',409);
    const old = { mode:state.clockMode,deadline:state.nextRoundAt,schedule:state.sessionSchedule };
    state.clockMode = input.clockMode;
    delete state.manualSession;
    delete state.sessionSchedule;
    state.nextRoundAt = null;
    state.sessionCheckAt = null;
    state.remainingMs = null;
    if (input.clockMode === 'session') {
        requireRule(state.timingVersion===2 || state.minuteMode,
            'Historical hourly games require a clock migration before switching to session timing.');
        state.sessionSchedule = validateSchedule(input.schedule,now);
        requireRule(state.sessionSchedule.weekly.length || state.sessionSchedule.once.some(item=>item.end>now),'Schedule a future or open session.');
        state.sessionRemainingMs = intervalMs(state);
        if (state.status === 'active') startSessionClock(state,now);
    } else if (input.clockMode === 'timed') {
        const deadline = input.deadline ?? now+intervalMs(state);
        requireRule(Number.isSafeInteger(deadline) && deadline>now && deadline-now<=43200*60000,'Choose a future deadline within 30 days.');
        if (state.status === 'active') state.nextRoundAt = deadline;
        else state.remainingMs = deadline-now;
    }
    return { old,new:{mode:state.clockMode,deadline:state.nextRoundAt,schedule:state.sessionSchedule},public:{} };
}

module.exports = { adminCommand, changeSettings };
