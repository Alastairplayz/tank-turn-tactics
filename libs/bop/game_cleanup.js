const Game = require('../../models/GameModel');
const BopPlan = require('../../models/BopPlan');
const BopIntelligence = require('../../models/BopIntelligence');
const { VERSION } = require('./store');
const { GameError } = require('./map');

function deletionKind(game, user, administrator) {
    const { bop } = game;
    const owner = String(game.creator_id) === user;
    const otherRealAccount = bop.players.some(player => player.user != null && String(player.user) !== user);
    const participating = bop.players.some(player => player.user === user);
    if (owner && !otherRealAccount && bop.mode === 'sandbox') return 'sandbox';
    if (owner && !otherRealAccount && bop.status === 'lobby' && bop.mode !== 'sandbox') return 'lobby';
    if (administrator && !participating && bop.observers?.includes(user)) return 'observer';
    return null;
}

async function finishDeletion(id, session) {
    const options = session ? { session } : {};
    await BopPlan.deleteMany({ game: id }, options);
    await BopIntelligence.deleteMany({ game: id }, options);
    await Game.deleteOne({ _id: id, ruleset: VERSION, deletion: { $exists: true } }, options);
}

async function removeGame(id, user, administrator, { confirm, revision, reason }, privileged = false) {
    const game = await Game.findOne({ _id: id, ruleset: VERSION, deletion: { $exists: false } }).lean();
    if (!game) {
        const pending = await Game.exists({ _id: id, ruleset: VERSION, deletion: { $exists: true }, 'deletion.by': user, 'deletion.holdUntil': { $exists: false } });
        if (!pending || confirm !== true) throw new GameError('Game unavailable.', 404);
        await finishDeletion(id);
        return;
    }
    const kind = privileged && administrator ? 'admin' : deletionKind(game, user, administrator);
    if (!kind) throw new GameError('You do not have permission to delete this game.', 403);
    if (confirm !== true || (kind === 'observer' && (typeof reason !== 'string' || !reason.trim() || reason.length > 300))) {
        throw new GameError(kind === 'observer' ? 'Confirm deletion and enter a reason.' : 'Confirm deletion.');
    }
    if (!Number.isSafeInteger(revision) || revision !== game.bop.revision) {
        throw new GameError('The game changed. Refresh and confirm again.', 409);
    }

    const match = { _id: id, ruleset: VERSION, deletion: { $exists: false }, 'bop.revision': revision };
    if (!['observer','admin'].includes(kind)) {
        match.creator_id = user;
        match['bop.players'] = { $not: { $elemMatch: { user: { $nin: [null, user], $exists: true } } } };
        if (kind === 'sandbox') match['bop.mode'] = 'sandbox';
        else match['bop.status'] = 'lobby';
    } else if (kind === 'observer') {
        match['bop.observers'] = user;
        match['bop.players.user'] = { $ne: user };
    }

    const remove = async session => {
        const result = await Game.updateOne(match, { $set: {
            deletion: { by: user, reason: ['observer','admin'].includes(kind) ? reason.trim() : undefined },
            'bop.nextRoundAt': null
        } }, session ? { session } : {});
        if (result.modifiedCount !== 1) throw new GameError('The game changed. Refresh and confirm again.', 409);
        await finishDeletion(id, session);
    };

    // Standalone MongoDB lacks transactions. A durable marker closes the game before either collection is cleaned up.
    const session = await Game.startSession();
    try {
        await session.withTransaction(() => remove(session));
    } catch (error) {
        if ((error.originalError?.code ?? error.code) !== 20) throw error;
        await remove();
    } finally {
        await session.endSession();
    }
}

async function reconcileDeletedGames() {
    const games = Game.find({ deletion: { $exists: true }, $or: [
        { 'deletion.holdUntil': { $exists: false } }, { 'deletion.holdUntil': { $lte: new Date() } }
    ] }).select('_id').lean().cursor();
    for await (const { _id } of games) await finishDeletion(_id);
}

module.exports = { deletionKind, removeGame, reconcileDeletedGames };
