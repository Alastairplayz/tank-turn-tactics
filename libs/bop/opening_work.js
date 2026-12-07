const { createHmac, randomBytes, randomUUID } = require('crypto');
const daily = require('./daily_clock');
const sessions = require('./session_clock');
const { GameError, adjacent, position, sameTile, spawnCandidates, key, terrainAt } = require('./map');
const { effectiveSettings } = require('../../public/js/game-engine/bop-rules');
const { newPlayer, participant, playerName, record, settleRounds } = require('./lifecycle');
const { requireRule, move } = require('./actions');
const { deliver } = require('./notifications');
const council = require('./council');
const User = require('../../models/UserModel');
const { status } = require('../account_policy');

const MAX_STEPS = 128;
const DAY = 86400000;
const localOpeningSecret = randomBytes(32);
const REQUEST = /^[a-f0-9-]{36}$/i;
const clockSupported = state => ['daily','session'].includes(state.clockMode);
const supported = state => clockSupported(state) && state.mode !== 'sandbox' && !state.demonstration && !state.recovery;
const gate = (state, at) => state.status === 'active' && (state.clockMode === 'daily'
    ? daily.gate(state.dailyClock, at).open : state.clockMode === 'session'
        && sessions.windows(state, at, at).length > 0);
const living = actor => actor?.user && actor.hp > 0 && actor.position;
const privateChange = state => { state.openingSequence = (state.openingSequence ?? 0) + 1; };
function entryChange(state) {
    state.hotjoin.version = (state.hotjoin.version ?? 0) + 1;
    privateChange(state);
}

function firstOpening(state, after, now) {
    if (state.clockMode === 'daily') {
        const current = daily.gate(state.dailyClock, after);
        // A dated opening farther out than the current window's lookahead can
        // still be found from the closure. A finite override can end inside a
        // scheduled open window without creating a new opening.
        const next = current.open && current.closesAt > after ? daily.gate(state.dailyClock,current.closesAt) : null;
        const start = current.opensAt ?? next?.opensAt;
        if (Number.isSafeInteger(start) && start > after && start <= now
            && daily.gate(state.dailyClock, start).open && !daily.gate(state.dailyClock, start - 1).open) return start;
    } else if (state.clockMode === 'session') {
        // Look up the earliest window on either side of the anchor. Merge touching windows.
        const horizon = Math.min(now, after + 9 * DAY);
        const windows = sessions.windows(state, after, horizon);
        if (now > horizon && !windows.length) {
            windows.push(...(state.sessionSchedule?.once || []).filter(window => window.start > after && window.start <= now));
        }
        let end = after;
        for (const window of windows) {
            if (window.start > end) return window.start;
            end = Math.max(end, window.end);
        }
        if (end === after) return undefined;
        if (now > horizon && end >= horizon) return firstOpening(state, Math.min(end - 1, now), now);
        const later = (state.sessionSchedule?.once || []).find(window => window.start > end && window.start <= now);
        return later?.start;
    }
}

function atCurrentOpening(state, at, now) {
    return gate(state, now) && firstOpening(state, at, now) === undefined;
}

function checkFields(input, fields) {
    requireRule(input && typeof input === 'object' && !Array.isArray(input)
        && Object.keys(input).every(key => fields.includes(key)), 'Unsupported request fields.');
}

function premoveView(state, actor, now) {
    const item = state.premoves?.[actor?.id];
    return { eligible: Boolean(living(actor) && clockSupported(state) && state.status === 'active' && !gate(state, now)),
        version: item?.version ?? 0, order: item?.order ?? null };
}

function premove(state, actor, input, now, cancel) {
    requireRule(living(actor) && clockSupported(state) && state.status === 'active' && !gate(state, now),
        'Queued moves are available to living participants while gameplay is closed.',409);
    checkFields(input, cancel ? ['version','requestId'] : ['version','requestId','path']);
    requireRule(Number.isSafeInteger(input.version) && input.version >= 0
        && typeof input.requestId === 'string' && REQUEST.test(input.requestId), 'Supply a valid queue version and request ID.');
    const item = state.premoves?.[actor.id];
    if (item?.requestId === input.requestId) return false;
    requireRule((item?.version ?? 0) === input.version, 'Your queued move changed. Refresh before trying again.',409);
    const next = { version: input.version + 1, requestId: input.requestId };
    if (cancel) {
        requireRule(item?.order, 'There is no queued move to cancel.',409);
    } else {
        requireRule(Array.isArray(input.path) && input.path.length && input.path.length <= MAX_STEPS,
            'Queue between 1 and ' + MAX_STEPS + ' movement steps.');
        let last = actor.position;
        const bridges = new Set();
        const path = input.path.map(raw => {
            checkFields(raw, ['x','y','buildBridge']);
            requireRule(raw.buildBridge === undefined || typeof raw.buildBridge === 'boolean', 'Invalid bridge option.');
            const tile = position(state.map, raw);
            requireRule(adjacent(last, tile), 'Each movement step must be orthogonally adjacent.');
            last = tile;
            if (!raw.buildBridge) return tile;
            const location = key(tile);
            requireRule(terrainAt(state.map,tile) === 'R' && !bridges.has(location),
                'A bridge can only be built when entering a river tile.');
            bridges.add(location);
            return { ...tile, buildBridge:true };
        });
        next.order = { id:randomUUID(), from:{x:actor.position.x,y:actor.position.y}, path, at:now, after:now };
    }
    (state.premoves ||= {})[actor.id] = next;
    privateChange(state);
    return true;
}

function initialRoster(state) {
    const ids = state.initialRoster ?? state.opening?.players?.map(player => player.id)
        ?? state.audit.find(event => event.action === 'start' && Array.isArray(event.details?.positions))?.details.positions.map(player => player.id);
    const existing = new Set(state.players.map(player => player.id));
    return ids?.length >= 2 && new Set(ids).size === ids.length && ids.every(id => existing.has(id)) ? ids : null;
}

function entryEligible(state, user) {
    return !participant(state,user) && !state.observers.includes(user) && !state.admission?.blocked?.includes(user);
}

async function enabledAccounts(ids) {
    if (!ids.length) return new Set();
    const accounts = await User.find({ _id:{ $in:ids } }).select('accountStatus suspendedUntil').lean();
    return new Set(accounts.filter(account => status(account) === 'enabled').map(account => String(account._id)));
}

function ownLateStatus(state, user) {
    if (participant(state,user)) return 'deployed';
    if (!supported(state) || !['active','paused'].includes(state.status)) return 'closed';
    if (!entryEligible(state,user)) return 'denied';
    const entry = state.hotjoin?.entries?.find(item => item.user === user);
    if (entry?.status === 'denied') return 'denied';
    if (!state.hotjoin?.enabled || state.status === 'paused') return entry ? 'suspended' : 'closed';
    return entry?.status ?? 'available';
}

async function requestLate(state, user, name, now) {
    requireRule(state.status === 'active' && supported(state) && state.hotjoin?.enabled, 'Late entry is closed.',409);
    requireRule(entryEligible(state,user) && (await enabledAccounts([user])).has(user), 'Late entry is unavailable for this account.',403);
    const entries = state.hotjoin.entries ||= [];
    const entry = entries.find(item => item.user === user);
    if (entry) {
        requireRule(entry.status !== 'denied', 'This late entry request was denied.',403);
        return false;
    }
    requireRule(entries.length < Math.min(1024,spawnCandidates(state.map).length * 2), 'The late entry list is full.',409);
    entries.push({ id:randomUUID(), user, name:playerName(name,'Participant'), status:'requested', at:now });
    entryChange(state);
    return true;
}

function cancelLate(state,user,id) {
    requireRule(supported(state) && ['active','paused'].includes(state.status) && !participant(state,user),
        'This late entry request can no longer be withdrawn.',409);
    const entries = state.hotjoin?.entries;
    const entry = entries?.find(item=>item.id===id && item.user===user && item.status!=='denied');
    requireRule(entry, 'Your late entry request changed. Refresh before retrying.',409);
    state.hotjoin.entries = entries.filter(item=>item!==entry);
    entryChange(state);
    return true;
}

function management(state) {
    const eligible = supported(state) && ['lobby','active','paused'].includes(state.status);
    return {
        supported: eligible && (state.status === 'lobby' || Boolean(initialRoster(state))),
        reason: !eligible ? 'Late entry requires a competitive campaign with gameplay sessions.'
            : state.status !== 'lobby' && !initialRoster(state) ? 'The original starting roster cannot be verified for this campaign.' : '',
        enabled: eligible && Boolean(state.hotjoin?.enabled),
        mayApprove: state.status === 'active' && Boolean(state.hotjoin?.enabled),
        nextOpeningHint: state.dailyClock?.mode === 'always'
            ? 'This schedule is always open. Close and reopen gameplay to deploy approved players.' : '',
        version:state.hotjoin?.version ?? 0,
        entries: eligible ? (state.hotjoin?.entries || []).filter(item => item.status !== 'denied')
            .map(({ id,name,status,note }) => ({ id,name,status,note })) : []
    };
}

async function manage(state, input, now) {
    checkFields(input,['action','revision','version','enabled','id']);
    requireRule(management(state).supported, management(state).reason || 'Late entry is unavailable.',409);
    if (input.action === 'hotjoinToggle') {
        requireRule(typeof input.enabled === 'boolean' && input.id === undefined, 'Choose whether late entry is enabled.');
        if (Boolean(state.hotjoin?.enabled) === input.enabled) return false;
        (state.hotjoin ||= { entries:[] }).enabled = input.enabled;
        if (input.enabled) {
            if (state.status !== 'lobby') state.initialRoster ||= initialRoster(state);
            for (const entry of state.hotjoin.entries) if (entry.status === 'approved') entry.after = now;
        }
    } else {
        requireRule(['hotjoinApprove','hotjoinDeny'].includes(input.action) && input.enabled === undefined
            && typeof input.id === 'string' && REQUEST.test(input.id), 'Choose a late entry request.');
        const entry = state.hotjoin?.entries.find(item => item.id === input.id && item.status !== 'denied');
        requireRule(entry, 'The late entry request changed. Refresh and try again.',409);
        if (input.action === 'hotjoinApprove') {
            requireRule(state.status === 'active' && state.hotjoin.enabled, 'Enable late entry during an active campaign before approving.',409);
            requireRule(entryEligible(state,entry.user) && (await enabledAccounts([entry.user])).has(entry.user),
                'This account is unavailable for late entry.',403);
            if (entry.status === 'approved') return false;
            entry.status = 'approved';
            entry.after = now;
        } else {
            entry.status = 'denied';
            delete entry.after;
            delete entry.note;
        }
    }
    entryChange(state);
    return true;
}

function priority(id, at, purpose, subject) {
    return createHmac('sha256', process.env.SESSION_SECRET || localOpeningSecret)
        .update(JSON.stringify(['bop-opening-v1', String(id), at, purpose, subject])).digest('hex');
}

function ranked(items, score) {
    return items.map(item => [score(item), item]).sort(([a],[b]) => a.localeCompare(b)).map(([,item]) => item);
}

function spawn(state, candidates, gameId, at, entry) {
    const unavailable = new Set([...state.forts,...state.loot,state.council?.drop?.tile,state.council?.upcoming?.tile]
        .filter(Boolean).map(key));
    const units = state.players.filter(actor=>actor.hp>0 && actor.position).map(actor=>actor.position);
    const safe = candidates.filter(tile=>!unavailable.has(key(tile)) && !units.some(unit=>sameTile(unit,tile)));
    const distances = safe.map(tile=>({ tile, distance:units.reduce((nearest,unit)=>Math.min(nearest,
        (unit.x-tile.x)**2+(unit.y-tile.y)**2),Infinity) }));
    const far = distances.filter(item=>item.distance >= 9);
    const safest = Math.max(4,...distances.map(item=>item.distance));
    return ranked(far.length ? far : distances.filter(item=>item.distance===safest),
        item=>priority(gameId,at,'spawn:'+entry.user,key(item.tile))+':'+key(item.tile))[0]?.tile;
}

async function deploy(state, gameId, at, entries) {
    const ids = initialRoster(state);
    if (!ids || !entries.length) return;
    const enabled = await enabledAccounts(entries.map(item=>item.user));
    const candidates = spawnCandidates(state.map);
    entryChange(state);
    for (const entry of ranked(entries,item=>priority(gameId,at,'entry',item.user)+':'+item.user)) {
        if (!entryEligible(state,entry.user) || !enabled.has(entry.user)) {
            entry.note = 'Account is not eligible. Contact the host.';
            continue;
        }
        const tile = state.players.length < candidates.length && spawn(state,candidates,gameId,at,entry);
        if (!tile) {
            entry.note = 'No safe deployment tile at the last opening.';
            continue;
        }
        state.initialRoster ||= ids;
        const actor = newPlayer(entry.user,entry.name);
        actor.id = priority(gameId,at,'actor',entry.user).slice(0,24);
        const rules = effectiveSettings(state.settings,state.council?.active);
        Object.assign(actor,{ position:tile, hp:state.settings.startingHp, range:state.settings.baseRange, ap:rules.apIncome,
            entered:{at,round:state.roundNumber,position:tile} });
        state.players.push(actor);
        state.hotjoin.entries = state.hotjoin.entries.filter(item=>item!==entry);
        const hadBallot = Boolean(state.council?.collective);
        council.cancelCollective(state);
        record(state,at,null,'hotjoin',{ actor:actor.id, tile, ...(hadBallot ? { council:[{type:'collectiveCancelled'}] } : {}) },
            { name:actor.name, tile });
    }
}

function finishMove(state, actor, item, at, reason) {
    delete item.order;
    item.version++;
    if (actor) deliver(state,{ action:'premoveResult', details:{ recipient:actor.id, reason },
        version:state.revision+1, round:state.roundNumber, timestamp:at });
}

function cancelInvalid(state, at, previousEpoch = state.epoch) {
    let changed = false;
    for (const [id,item] of Object.entries(state.premoves || {})) {
        if (!item.order) continue;
        const actor = state.players.find(player=>player.id === id);
        const reason = state.epoch !== previousEpoch ? 'The sandbox was reset.'
            : state.status !== 'active' ? 'The campaign is '+state.status+'.'
            : !living(actor) ? 'Your unit is unavailable.' : '';
        if (reason) { finishMove(state,actor,item,at,reason); changed = true; }
    }
    if (['finished','terminated'].includes(state.status) && state.hotjoin?.entries?.length) {
        state.hotjoin.entries = [];
        entryChange(state);
        changed = true;
    }
    if (changed) privateChange(state);
    return changed;
}

async function resolveOpening(state, gameId, at, moves, entries) {
    if (state.status !== 'active') return;
    await deploy(state,gameId,at,entries);
    for (const [actor,item] of ranked(moves,([actor])=>priority(gameId,at,'move',actor.id)+':'+actor.id)) {
        let failure;
        try {
            requireRule(sameTile(actor.position,item.order.from), 'Your starting tile changed.');
            const result = move(state,actor,{path:item.order.path});
            record(state,at,actor.user,'move',result.details,result.public);
        } catch (error) {
            if (!(error instanceof GameError)) throw error;
            failure = error.message;
        }
        finishMove(state,actor,item,at,failure);
    }
    // A deferred entry may try again next opening. This also anchors retries past the current opening.
    for (const entry of entries) entry.after = at;
    state.lastOpeningWork = at;
    privateChange(state);
}

function eligibleWork(state) {
    const moves = state.players.flatMap(actor=>living(actor) && state.premoves?.[actor.id]?.order
        ? [[actor,state.premoves[actor.id]]] : []);
    const entries = state.hotjoin?.enabled && supported(state) ? state.hotjoin.entries.filter(item=>item.status==='approved') : [];
    return {moves,entries};
}

async function reconcile(state, gameId, now) {
    const { moves,entries } = eligibleWork(state);
    const invalid = cancelInvalid(state,now);
    if (state.status !== 'active' || !clockSupported(state) || (!moves.length && !entries.length)) {
        const settled = settleRounds(state,now);
        return cancelInvalid(state,now) || settled || invalid;
    }
    const dueMoves = moves.map(pair=>[pair,firstOpening(state,pair[1].order.after,now)]).filter(([,at])=>at!==undefined);
    const dueEntries = entries.map(entry=>[entry,firstOpening(state,entry.after,now)]).filter(([,at])=>at!==undefined);
    let opening = [...dueMoves,...dueEntries].map(([,at])=>at).filter(at=>atCurrentOpening(state,at,now)).sort((a,b)=>a-b)[0];
    // If a late entrant's first window was missed, walk to the current opening. Premoves expire.
    if (opening === undefined && gate(state,now)) for (const [,first] of dueEntries) {
        let at = first;
        for (let next; (next = firstOpening(state,at,now)) !== undefined;) at = next;
        if (atCurrentOpening(state,at,now)) { opening = at; break; }
    }
    const expired = dueMoves.filter(([,at])=>at!==opening);
    for (const [[actor,item]] of expired) finishMove(state,actor,item,now,'The next opening ended before the server could resolve this route.');
    if (expired.length) privateChange(state);
    let changed = invalid || Boolean(expired.length);
    if (opening !== undefined) {
        changed = settleRounds(state,opening) || changed;
        // Some legacy clocks intentionally settle long catch-up in bounded batches.
        if ((state.sessionCheckAt ?? Infinity) <= opening) return changed;
        if (state.status === 'active' && state.lastOpeningWork !== opening) {
            await resolveOpening(state,gameId,opening,dueMoves.filter(([,at])=>at===opening).map(([pair])=>pair),
                dueEntries.filter(([,at])=>at<=opening).map(([entry])=>entry));
            changed = true;
        }
    }
    const settled = settleRounds(state,now);
    return cancelInvalid(state,now) || settled || changed;
}

function rebase(state, now) {
    const { moves,entries } = eligibleWork(state);
    for (const [,item] of moves) item.order.after = now;
    for (const entry of entries) entry.after = now;
    if (moves.length || entries.length) privateChange(state);
}

async function afterAction(state, gameId, now, prior, action) {
    cancelInvalid(state,now,prior.epoch);
    const open = gate(state,now);
    if (!prior.open && open && clockSupported(state)) {
        const {moves,entries} = eligibleWork(state);
        if (moves.length || entries.length) {
            settleRounds(state,now);
            await resolveOpening(state,gameId,now,moves,entries);
        }
    } else if (action === 'campaignTiming' || action === 'clock' || action === 'pause') rebase(state,now);
}

function omitPending(state) {
    const { premoves,hotjoin,openingSequence,lastOpeningWork,...durable } = state;
    return durable;
}

module.exports = { MAX_STEPS, clockSupported, gate, firstOpening, premoveView, premove, initialRoster,
    ownLateStatus, requestLate, cancelLate, management, manage, reconcile, afterAction, omitPending };
