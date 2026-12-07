const { validateLedger } = require('./daily_clock');
const { createHmac, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } = require('crypto');
const Game = require('../../models/GameModel');
const User = require('../../models/UserModel');
const BopPlan = require('../../models/BopPlan');
const { GameError, makeMap, position, key } = require('./map');
const { requireRule } = require('./actions');
const { validateSettings, INDUSTRY_VERSION } = require('./settings');
const { validatePlan, MAX_PLANS, ID } = require('./plan_validation');
const { VERSION, transition } = require('./store');
const { measure } = require('./session_clock');

const { validateSecret } = require('./council');

function secretKey() {
    const secret = process.env.BOP_BACKUP_KEY || process.env.SESSION_SECRET;
    requireRule(secret, 'Backup signing is unavailable on this installation.', 503);
    return createHmac('sha256', secret)
        .update('balance-of-power/council-seal/v1').digest();
}

function sealCouncil(state, sourceId) {
    const {orderReceipts,...exported} = require('./opening_work').omitPending(state);
    if (!state.council) return exported;
    const { secret, seed, sequence, ...publicCouncil } = state.council;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secretKey(), iv);
    cipher.setAAD(Buffer.from(sourceId));
    const contents = Buffer.concat([cipher.update(JSON.stringify({ secret, seed })), cipher.final()]);
    const seal = Buffer.concat([iv,cipher.getAuthTag(),contents]).toString('base64');
    const { councilSeed, ...opening } = state.sandboxOpening || {};
    return { ...exported, council:{ ...publicCouncil, seal },
        ...(state.sandboxOpening ? { sandboxOpening:opening } : {}) };
}

function unsealCouncil(state, sourceId) {
    if (!state.council) return state;
    try {
        const { seal, ...publicCouncil } = state.council;
        const bytes = Buffer.from(seal,'base64');
        const cipher = createDecipheriv('aes-256-gcm',secretKey(),bytes.subarray(0,12));
        cipher.setAAD(Buffer.from(sourceId));
        cipher.setAuthTag(bytes.subarray(12,28));
        const { secret, seed } = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]));
        validateSecret(state,secret);
        const restored = { ...state, council:{ ...publicCouncil, secret, seed, sequence:0 } };
        if (restored.sandboxOpening) restored.sandboxOpening = { ...restored.sandboxOpening, councilSeed:seed };
        return restored;
    } catch {
        throw new GameError('Invalid sealed council backup.');
    }
}

const MAX_BYTES = 23 * 1024 * 1024;
const schemaVersion = 1;
const publicFields = ['name', 'createdAt', 'sourceId', 'sourceRevision', 'exporter', 'sourceOwner', 'kind', 'state', 'reads', 'plans', 'schemaVersion'];
const validId = value => typeof value === 'string' && ID.test(value);
const whole = value => Number.isSafeInteger(value) && value >= 0;

function sign(payload) {
    const secret = process.env.BOP_BACKUP_KEY || process.env.SESSION_SECRET;
    requireRule(secret, 'Backup signing is unavailable on this installation.', 503);
    const json = JSON.stringify(payload);
    requireRule(Buffer.byteLength(json) <= MAX_BYTES, 'Backup exceeds the application limit. Use a database snapshot.', 413);
    return createHmac('sha256', secret).update('balance-of-power/game-backup/v1\n').update(json).digest('hex');
}

const planBookQuery = id => BopPlan.find({ game: id }).sort('owner').lean();
const planVersions = books => JSON.stringify(books.map(book => [String(book.owner),
    [...(book.plans || []),...(book.controllerPlans || [])].map(plan => [plan.id, plan.revision, plan.updatedAt])]));

async function readSnapshot(id, authorize, session) {
    const query = Game.findById(id).lean();
    const planQuery = planBookQuery(id).select('owner plans controllerPlans -_id');
    if (session) {
        query.session(session);
        planQuery.session(session);
    }
    const game = await query;
    requireRule(game, 'Backup unavailable.', 404);
    authorize(game.bop, game);
    const plans = await planQuery;
    const createdAt = Date.now();
    if (!session) {
        // Standalone MongoDB has no snapshot transactions. Reject any read that straddles a write.
        const currentPlans = await planBookQuery(id).select('owner plans.id plans.revision plans.updatedAt controllerPlans.id controllerPlans.revision controllerPlans.updatedAt -_id');
        const latest = await Game.findById(id).select('bop.revision bop.council.sequence bop.openingSequence bopReads').lean();
        if (latest?.bop.revision !== game.bop.revision || latest.bop.council?.sequence !== game.bop.council?.sequence
            || latest.bop.openingSequence !== game.bop.openingSequence || JSON.stringify(latest.bopReads || {}) !== JSON.stringify(game.bopReads || {})
            || planVersions(plans) !== planVersions(currentPlans)) return null;
    }
    return { game, plans, createdAt };
}

async function exportGame(id, user, kind, authorize) {
    let useTransaction = true;
    for (let attempt = 0; attempt < 5; attempt++) {
        await transition(id, { authorize });
        let snapshot;
        if (useTransaction) {
            const session = await Game.startSession();
            try {
                await session.withTransaction(async () => {
                    snapshot = await readSnapshot(id, authorize, session);
                }, { readConcern: { level: 'snapshot' }, readPreference: 'primary' });
            } catch (error) {
                if ((error.originalError?.code ?? error.code) !== 20) throw error;
                useTransaction = false;
            } finally { await session.endSession(); }
        }
        if (!useTransaction) snapshot = await readSnapshot(id, authorize);
        if (!snapshot) continue;
        const { game, plans, createdAt } = snapshot;
        const state = game.bop;
        if (state.status === 'active' && state.clockMode === 'session') {
            const progress = measure(state, createdAt);
            if (progress.rounds || progress.incomplete) continue;
            state.sessionCursor = createdAt;
            state.sessionRemainingMs = progress.remaining;
        } else if (state.status === 'active' && (state.clockMode === 'daily' ? (state.sessionCheckAt ?? Infinity) <= createdAt
            : Number.isSafeInteger(state.nextRoundAt) && state.nextRoundAt <= createdAt)) continue;
        const payload = { schemaVersion, createdAt, sourceId: String(id), sourceRevision: game.bop.revision,
            name: game.name, exporter: user, sourceOwner: String(game.creator_id), kind, state:sealCouncil(state,String(id)), reads: game.bopReads || {},
            plans: plans.map(book => ({ owner:String(book.owner),plans:book.plans || [],
                ...(book.controllerPlans?.length ? {controllerPlans:book.controllerPlans} : {}) })) };
        return { payload, signature: sign(payload) };
    }
    throw new GameError('The game is changing. Try the export again.', 409);
}

async function previewBackup(backup, user, administrator) {
    const { payload, signature } = backup || {};
    requireRule(payload && typeof payload === 'object' && !Array.isArray(payload)
        && Object.keys(payload).every(field => publicFields.includes(field)) && payload.schemaVersion === schemaVersion
        && typeof signature === 'string' && /^[a-f0-9]{64}$/.test(signature), 'Invalid backup envelope.');
    requireRule(timingSafeEqual(Buffer.from(sign(payload), 'hex'), Buffer.from(signature, 'hex')), 'The backup signature is invalid.');
    requireRule(payload.exporter === user && (payload.kind === 'sandbox' && payload.sourceOwner === user
        || payload.kind === 'competitive' && administrator), 'Only the authorized exporting account can recover this game.', 403);
    const { state, reads, plans } = payload;
    requireRule(validId(payload.sourceId) && validId(payload.sourceOwner) && whole(payload.createdAt)
        && whole(payload.sourceRevision) && state?.revision === payload.sourceRevision && whole(state.roundNumber)
        && typeof payload.name === 'string' && payload.name.length > 0 && payload.name.length <= 80
        && ['lobby', 'active', 'paused', 'finished', 'terminated'].includes(state.status)
        && [undefined, 'standard', 'custom', 'sandbox'].includes(state.mode)
        && [undefined, 'timed', 'manual', 'session', 'daily'].includes(state.clockMode)
        && (state.startedAt === null || whole(state.startedAt)) && Array.isArray(state.players)
        && Array.isArray(state.observers) && Array.isArray(plans), 'Invalid backup game metadata.');
    if (state.clockMode === 'daily') validateLedger(state.dailyClock,state.startedAt);
    const map = makeMap({ ...state.map, resourceSites: state.map.factories });
    requireRule(state.economyVersion === undefined || state.economyVersion === INDUSTRY_VERSION, 'Invalid economy version.');
    validateSettings(state.settings, {}, false, state.timingVersion, state.economyVersion);
    validateSettings(state.pending || {}, state.settings, false, state.timingVersion, state.economyVersion);
    const actors = new Set();
    const occupied = new Set();
    const members = new Set();
    for (const actor of state.players) {
        requireRule(validId(actor.id) && !actors.has(actor.id) && (actor.user === null || validId(actor.user) && !members.has(actor.user))
            && typeof actor.name === 'string' && actor.name.length <= 80
            && ['hp', 'ap', 'wood', 'metal', 'range'].every(field => whole(actor[field]))
            && (actor.nameLocked === undefined || typeof actor.nameLocked==='boolean')
            && actor.hp <= state.settings.maxHp && actor.range <= state.settings.maxRange, 'Invalid actor or reserve.');
        if (actor.position) position(map, actor.position);
        if (actor.spawn) position(map, actor.spawn);
        if (actor.hp > 0) {
            requireRule(actor.position && !occupied.has(key(actor.position)), 'Living positions overlap.');
            occupied.add(key(actor.position));
        }
        actors.add(actor.id);
        if (actor.user) members.add(actor.user);
    }
    if (state.initialRoster !== undefined) requireRule(Array.isArray(state.initialRoster) && state.initialRoster.length>=2
        && new Set(state.initialRoster).size===state.initialRoster.length && state.initialRoster.every(id=>actors.has(id))
        && state.players.every(actor=>state.initialRoster.includes(actor.id) === !actor.entered), 'Invalid original roster.');
    for (const actor of state.players.filter(player=>player.entered !== undefined)) {
        requireRule(state.initialRoster && actor.entered && Object.keys(actor.entered).every(key=>['at','round','position'].includes(key))
            && whole(actor.entered.at) && actor.entered.at>=state.startedAt && whole(actor.entered.round)
            && actor.entered.round<=state.roundNumber && actor.entered.position, 'Invalid late entry metadata.');
        position(map,actor.entered.position);
    }
    requireRule(state.players.length <= map.width * map.height && (state.winner === null || actors.has(state.winner))
        && (state.winners === undefined || Array.isArray(state.winners) && state.winners.length > 1
            && state.winners.every(id => actors.has(id)) && new Set(state.winners).size === state.winners.length)
        && state.observers.every(observer => validId(observer) && !members.has(observer))
        && reads && Object.keys(reads).every(actor => actors.has(actor))
        && Object.keys(state.inbox || {}).every(actor => actors.has(actor)), 'Invalid backup membership or actor reference.');
    for (const factory of state.map.factories) requireRule((factory.owner === null || actors.has(factory.owner))
        && typeof factory.operational === 'boolean' && whole(factory.stored) && factory.stored <= state.settings.storageCap, 'Invalid factory state.');
    if (state.economyVersion === INDUSTRY_VERSION) {
        const ledger = state.industry;
        const keys = new Set(map.factories.map(key));
        requireRule(whole(state.settings.neutralAllowance)
            && (state.startedAt === null || ledger?.round === state.roundNumber)
            && (!ledger || ledger.round === state.roundNumber && ledger.claims && ledger.paid
                && Object.entries(ledger.paid).every(([site, actor]) => keys.has(site) && actors.has(actor))
                && Object.entries(ledger.claims).every(([actor, claims]) => actors.has(actor) && claims
                    && Object.entries(claims).every(([site, amount]) => keys.has(site) && whole(amount) && amount <= 10))),
            'Invalid factory entitlement ledger.');
        requireRule((!state.opening || state.opening.economyVersion === state.economyVersion)
            && (!state.sandboxOpening || state.sandboxOpening.economyVersion === state.economyVersion),
            'Invalid opening economy.');
    }
    for (const group of [state.forts, state.loot]) {
        requireRule(Array.isArray(group) && group.length <= map.width * map.height, 'Invalid board objects.');
        for (const tile of group) position(map, tile);
    }

    const accounts = new Set([payload.sourceOwner, ...members, ...state.observers, user]);
    const existing = await User.find({ _id: { $in: [...accounts] } }).select('_id admin').lean();
    requireRule(existing.length === accounts.size, 'One or more original accounts no longer exist. Recovery cannot remap them automatically.', 409);
    const admins = new Set(existing.filter(account => account.admin === true).map(account => String(account._id)));
    requireRule(state.observers.every(observer => admins.has(observer)), 'An original observer no longer has administrator privileges.', 409);
    const planOwners = new Set();
    for (const book of plans) {
        const controls = state.mode === 'sandbox' && (book.owner===payload.sourceOwner || state.observers.includes(book.owner));
        const privatePlans = book.controllerPlans ?? [];
        requireRule(!planOwners.has(book.owner) && Array.isArray(book.plans) && book.plans.length<=MAX_PLANS
            && (!book.plans.length || members.has(book.owner))
            && Array.isArray(privatePlans) && privatePlans.length<=MAX_PLANS
            && (!privatePlans.length || controls), 'Invalid backup plan ownership.');
        planOwners.add(book.owner);
        const planIds = new Set();
        for (const [items,controller] of [[book.plans,false],[privatePlans,true]]) for (const plan of items) {
            const { id, updatedAt, checkpoint, round, ...input } = plan;
            requireRule(validId(id) && !planIds.has(id) && whole(updatedAt) && whole(checkpoint) && whole(round)
                && Number.isSafeInteger(input.revision) && input.revision>0, 'Invalid saved plan metadata.');
            validatePlan(input,{bop:state,size:{width:map.width,height:map.height}},book.owner,controller,input.baseline);
            planIds.add(id);
        }
    }
    if (state.council) unsealCouncil(state,payload.sourceId);
    if (payload.kind === 'competitive') requireRule(admins.has(user),'An active administrator is required.',403);
    else requireRule(state.mode === 'sandbox', 'Only an owning sandbox controller can use this export.', 403);

    return { payload, info: { name: payload.name, sourceId: payload.sourceId, revision: state.revision, status: state.status,
        recoverAs: state.status === 'active' ? 'paused' : state.status, participants: state.players.map(actor => ({ name: actor.name, account: actor.user })),
        observers: state.observers, owner: payload.sourceOwner, plans: plans.reduce((sum, book) => sum + book.plans.length + (book.controllerPlans?.length || 0), 0),
        factories: state.map.factories.length } };
}

async function restoreBackup(verified) {
    const now = Date.now();
    const { payload } = verified;
    const state = require('./opening_work').omitPending(unsealCouncil(payload.state,payload.sourceId));
    state.recovery = { sourceId: payload.sourceId, sourceRevision: payload.sourceRevision, sourceStatus: state.status, restoredAt: now };
    if (state.status === 'active') {
        state.status = 'paused';
        state.remainingMs = Number.isSafeInteger(state.nextRoundAt) ? Math.max(0, state.nextRoundAt - payload.createdAt) : state.remainingMs;
    }
    state.nextRoundAt = null;
    state.sessionCheckAt = null;
    delete state.manualSession;
    const name = (payload.name.slice(0, 69) + ' · Recovery').slice(0, 80);
    // The staging marker keeps the invite, routes and scheduler closed until all plan books are written.
    const game = await Game.createWithInviteCode({ name, creator_id: payload.sourceOwner, ruleset: VERSION,
        size: { width: state.map.width, height: state.map.height }, hasStarted: state.startedAt !== null,
        startedAt: state.startedAt === null ? undefined : new Date(state.startedAt), bop: state, bopReads: payload.reads,
        deletion: { by: payload.exporter, reason: 'Recovery staging', holdUntil: new Date(now + 60 * 60 * 1000) } });
    try {
        if (payload.plans.length) await BopPlan.insertMany(payload.plans.map(book => ({ ...book, game: game._id })));
        const result = await Game.updateOne({ _id: game._id, 'deletion.reason': 'Recovery staging' }, { $unset: { deletion: 1 } });
        requireRule(result.modifiedCount, 'Recovery did not commit.', 409);
    } catch (error) {
        await BopPlan.deleteMany({ game: game._id });
        await Game.deleteOne({ _id: game._id, 'deletion.reason': 'Recovery staging' });
        throw error;
    }
    return payload.kind === 'sandbox' ? '/play?game=' + game.id : '/admin/games/' + game.id;
}

module.exports = { exportGame, previewBackup, restoreBackup };
