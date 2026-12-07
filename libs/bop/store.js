const Game = require('../../models/GameModel');
const { GameError } = require('./map');
const council = require('./council');
const { record } = require('./lifecycle');
const opening = require('./opening_work');

const VERSION = 'bop-002';

async function transition(gameId, { authorize, actor, action, apply, revision, privateWrite = false, openingWrite = false, intent, clock = Date.now } = {}) {
    for (let attempt = 0; attempt < 12; attempt++) {
        const game = await Game.findOne({ _id: gameId, ruleset: VERSION }).lean();
        if (!game) throw new GameError('Game unavailable.', 404);
        const state = game.bop;
        if (state.clockMode === 'daily' && state.dailyClock?.version !== require('./daily_clock').VERSION) {
            throw new GameError('Unsupported daily timing version.',409);
        }
        state.pending ||= {};
        const councilSequence = state.council?.sequence;
        const openingSequence = state.openingSequence;
        const previousStatus = state.status;
        if (authorize) authorize(state, game);
        const now = clock();
        game.bopReadAt = now;
        // Resolve time-sensitive work before returning receipts or evaluating a caller's revision.
        const due = await opening.reconcile(state,gameId,now);
        const prior = !due && apply && !privateWrite && !openingWrite
            ? { open:opening.gate(state,now), epoch:state.epoch } : null;
        const existing = intent && (state.orderReceipts || []).find(receipt=>receipt.owner===intent.owner && receipt.id===intent.id);
        if (!due && existing) {
            if (existing.hash!==intent.hash) throw new GameError('This order receipt belongs to a different order.',409);
            game.orderReceipt = existing.result;
            return game;
        }

        // Commit due rounds before testing a client revision or applying an action.
        // A retry rereads the deadline, so a concurrent winner cannot award twice.
        if (!due) {
            if (revision !== undefined && revision !== state.revision) {
                throw new GameError('The game changed. Refresh and try again.', 409);
            }
            if (!apply) return game;
            const livingBefore = privateWrite || !state.council?.policy.enabled ? [] : state.players.filter(player=>player.hp>0);
            const event = await apply(state, now, game);
            if (event === false) return game;
            if (!privateWrite && !openingWrite) {
                await opening.afterAction(state,gameId,now,prior,action);
                const details = event?.details || {};
                const newlyEligible = [];
                for (const player of livingBefore.filter(player=>player.hp===0)) {
                    const view = council.view(state,player);
                    if (view?.jury?.eligible && view.jury.pool) newlyEligible.push({type:'juryOpened',closes:view.jury.closes,recipient:player.id});
                    if (view?.session?.eligible) newlyEligible.push({type:'legislationOpened',closes:view.session.closes,recipient:player.id});
                }
                if (newlyEligible.length) details.council = [...(details.council || []),...newlyEligible];
                record(state, now, actor, action, details, event?.public);
                if (intent) {
                    const result = {id:intent.id,action,revision:state.revision+1};
                    state.orderReceipts = [...(state.orderReceipts || []).slice(-199),{...intent,result}];
                    game.orderReceipt = result;
                }
            }
        }

        if (previousStatus !== 'finished' && state.status === 'finished') state.finishedAt = now;
        const before = state.revision;
        if (!due && privateWrite) state.council.sequence++;
        else if (due === true || !due && !openingWrite) state.revision++;
        const match = { _id: gameId, ruleset: VERSION, deletion: { $exists: false }, 'bop.revision': before,
            'bop.council.sequence': councilSequence ?? { $exists:false },
            'bop.openingSequence': openingSequence ?? { $exists:false } };
        const result = await Game.updateOne(match, { $set: {
            bop: state, hasStarted: Number.isSafeInteger(state.startedAt),
            startedAt: state.startedAt === null ? null : new Date(state.startedAt),
            size: { width: state.map.width, height: state.map.height }
        } });
        if (result.modifiedCount === 1 && !due) {
            game.hasStarted = Number.isSafeInteger(state.startedAt);
            game.startedAt = state.startedAt;
            game.size = { width: state.map.width, height: state.map.height };
            return game;
        }
    }
    throw new GameError('The game is busy. Refresh and try again.', 409);
}

async function reconcileDueGames() {
    const now = Date.now();
    const cursor = Game.find({ ruleset: VERSION, 'bop.status': 'active', $or: [
        { 'bop.clockMode': { $nin: ['manual', 'session', 'daily'] }, 'bop.nextRoundAt': { $type: 'number', $lte: now } },
        { 'bop.clockMode': { $in:['session','daily'] }, 'bop.sessionCheckAt': { $type: 'number', $lte: now } },
        { 'bop.automationCheckAt': { $type: 'number', $lte: now } }
    ] }).select('_id').lean().cursor();
    for await (const { _id } of cursor) {
        try {
            await transition(_id);
        } catch (error) {
            if (error.status !== 404) console.error('[round] Could not reconcile game', String(_id), error.message);
        }
    }
}

module.exports = { VERSION, transition, reconcileDueGames };
