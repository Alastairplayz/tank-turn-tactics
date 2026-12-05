const Game = require('../../models/GameModel');
const { GameError } = require('./map');
const { record, settleRounds } = require('./lifecycle');

const VERSION = 'bop-002';

async function transition(gameId, { authorize, actor, action, apply, revision, privateWrite = false, clock = Date.now } = {}) {
    for (let attempt = 0; attempt < 12; attempt++) {
        const game = await Game.findOne({ _id: gameId, ruleset: VERSION }).lean();
        if (!game) throw new GameError('Game unavailable.', 404);
        const state = game.bop;
        state.pending ||= {};
        const councilSequence = state.council?.sequence;
        const previousStatus = state.status;
        if (authorize) authorize(state, game);
        const now = clock();

        // Commit due rounds before testing a client revision or applying an action.
        // A retry rereads the deadline, so a concurrent winner cannot award twice.
        const due = settleRounds(state, now);
        if (!due) {
            if (revision !== undefined && revision !== state.revision) {
                throw new GameError('The game changed. Refresh and try again.', 409);
            }
            if (!apply) return game;
            const event = apply(state, now, game);
            if (event === false) return game;
            if (!privateWrite) record(state, now, actor, action, event?.details || {}, event?.public);
        }

        if (previousStatus !== 'finished' && state.status === 'finished') state.finishedAt = now;
        const before = state.revision;
        if (!due && privateWrite) state.council.sequence++;
        else state.revision++;
        const match = { _id: gameId, ruleset: VERSION, deletion: { $exists: false }, 'bop.revision': before,
            ...(councilSequence === undefined ? {} : { 'bop.council.sequence':councilSequence }) };
        const result = await Game.updateOne(match, { $set: {
            bop: state, hasStarted: Number.isSafeInteger(state.startedAt),
            startedAt: state.startedAt === null ? null : new Date(state.startedAt),
            size: { width: state.map.width, height: state.map.height }
        } });
        if (result.nModified === 1 && (!due || !apply)) {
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
        { 'bop.clockMode': { $nin: ['manual', 'session'] }, 'bop.nextRoundAt': { $type: 'number', $lte: now } },
        { 'bop.clockMode': 'session', 'bop.sessionCheckAt': { $type: 'number', $lte: now } }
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
