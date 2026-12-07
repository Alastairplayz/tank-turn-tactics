const Game = require('../models/GameModel.js')
const User = require('../models/UserModel.js');
const { deletionKind } = require('../libs/bop/game_cleanup');
const { notificationView } = require('../libs/bop/notifications');
const Player = require('../models/PlayerModel.js')
const { assignLocation } = require("../libs/game_utils.js");
const mongoose = require("mongoose");
const { normalizeInvitation, invitationUrl, OBJECT_ID_PATTERN } = require("../libs/invitations.js");

const Bop = require('./BopController');
const { VERSION, transition } = require('../libs/bop/store');
const { GameError } = require('../libs/bop/map');
const { playerName, participant } = require('../libs/bop/lifecycle');
const { legacyGame, listing } = require('../libs/game_dto');

// Base controllers

// Request controllers

/**
 * Creates a game from the creation form
 * @param req POST form
 * @param res
 * @return {Promise<Document<any, any, unknown>>}
 */
module.exports.createGameRequest = async (req, res) => {
    const { name, actionsPerInterval, turnTime, allowAlwaysJoin, doActionQueue } = req.body;
    const gameCfg = { name, actionsPerInterval, turnTime, allowAlwaysJoin, doActionQueue };

    // Append user id
    gameCfg.creator_id = req.user.id

    // Reformat and append size
    // todo: Custom sizes will require different setup
    gameCfg.size = { width: req.body.size, height: req.body.size }

    let gameId;

    try {
        gameId = (await Game.createWithInviteCode(gameCfg))._id;

        await new Player({
            user_id: req.user.id,
            game_id: gameId,
            name: req.body.displayName !== '' ? req.body.displayName : req.user.email,
            actions: gameCfg.actionsPerInterval
        }).save()

        res.redirect(`/play?game=${ gameId }`)
    } catch (e) {
        console.log(e)

        // If error is thrown
        if (gameId) {
            await Game.deleteOne({ _id: gameId }).exec()
        }

        res.redirect('/create-game')
    }
}

function createPlayerObject(name, game, user) {
    return {
        name: name || user.email,
        user_id: user.id,
        game_id: game._id,
        actions: game.actionsPerInterval
    }
}

/**
 * Adds current user to game
 * @param req POST form
 * @param res
 */

const { legacyWritesEnabled } = require('../libs/legacy_policy');
const { take } = require('../libs/rate_limit');
module.exports.joinGameRequest = async function (req, res) {
    const { gameId, displayName } = req.body;
    const reference = normalizeInvitation(gameId);

    if (!req.user) return res.redirect(invitationUrl('/login', reference));
    if (!reference) return res.redirect('/join?error=invalid');

    try {
        const game = await Game.findOne(OBJECT_ID_PATTERN.test(reference)
            ? { _id: reference }
            : { inviteCode: reference });

        if (!game) return res.redirect(invitationUrl('/join', reference, 'nonexistent'));

        const playUrl = '/play?game=' + game._id;
        if (game.ruleset === VERSION) {
            if (game.bop.status !== 'lobby' && !game.bop.players.some(player=>player.user===String(req.user.id))) {
                if (!await take('late-join',String(req.user.id),60,3600000)) return res.status(429).send('Too many late entry requests. Try again later.');
                const withdrawing = req.body.lateAction === 'cancel';
                if (reference !== game.inviteCode || !withdrawing && (game.bop.status !== 'active' || !game.bop.hotjoin?.enabled)) {
                    return res.redirect(invitationUrl('/join',reference,game.bop.status==='terminated' ? 'terminated' : 'gameStarted'));
                }
                try {
                    await Bop.joinLate(game,String(req.user.id),req.body);
                    return res.redirect(invitationUrl('/join',reference,withdrawing ? 'withdrawn' : 'late'));
                } catch (error) {
                    if (!(error instanceof GameError)) throw error;
                    return res.redirect(invitationUrl('/join',reference,error.status===403 ? 'denied' : error.status===400 ? 'name' : 'late'));
                }
            }
            if (game.bop?.mode === 'sandbox' && req.body.sandboxAcknowledged !== 'on' && req.body.sandboxAcknowledged !== true) {
                return res.redirect(invitationUrl('/join', reference, 'sandbox'));
            }
            try {
                const updated = await Bop.joinBop(game,req);
                if (!updated.bop.players.some(player=>player.user===String(req.user.id))) {
                    return res.redirect(invitationUrl('/join',reference,'pending'));
                }
                return res.redirect(playUrl);
            } catch (error) {
                if (!(error instanceof GameError)) throw error;
                const code = error.status === 403 ? (error.message.includes('rejoin') ? 'blocked' : 'observer') : error.status === 409
                    ? (game.bop.status === 'terminated' ? 'terminated' : error.message.includes('started') ? 'gameStarted' : 'unavailable') : 'name';
                return res.redirect(invitationUrl('/join', reference, code));
            }
        }
        const players = await Player.find({ game_id: game._id });
        if (players.some(player => player.user_id.equals(req.user.id))) {
            return res.redirect(playUrl);
        }

        if (!legacyWritesEnabled()) return res.redirect(invitationUrl('/join',reference,'unavailable'));
        const playerData = createPlayerObject(playerName(displayName, 'Participant'), game, req.user);
        if (game.hasStarted) {
            if (!game.allowAlwaysJoin || players.filter(player => player.health > 0).length <= 1) {
                return res.redirect(invitationUrl('/join', reference, 'gameStarted'));
            }

            const positions = players.map(player => ({ x: player.position.x, y: player.position.y }));
            const taken = [...new Map(positions.map(position => [position.x + ',' + position.y, position])).values()];
            if (taken.length >= game.size.width * game.size.height) {
                return res.redirect(invitationUrl('/join', reference, 'unavailable'));
            }
            playerData.position = assignLocation(1, game.size, taken)[0];
        }

        try {
            await new Player(playerData).save();
        } catch (error) {
            // A second submission may find the player before either request saves.
            if (error.code !== 11000 || !await Player.exists({ game_id: game._id, user_id: req.user.id })) {
                throw error;
            }
        }

        return res.redirect(playUrl);
    } catch (error) {
        console.error('[game] Invitation request failed.');
        return res.redirect(invitationUrl('/join', reference, 'server'));
    }
}

// GET routes with

async function getGame(gameId, userId) {
    const game = await Game.findById(gameId).lean();
    if (!game) return null;
    const user = String(userId);
    if (game.ruleset === VERSION) {
        if (!participant(game.bop, user)) return null;
        return Bop.read(game, user);
    }
    const players = await Player.find({ game_id: game._id }).lean();
    if (!players.some(player => String(player.user_id) === user)) return null;
    return legacyGame(game, players, user);
}

module.exports.getGame = getGame;

module.exports.getGameRequest = async (req, res) => {
    const game = await getGame(Bop.gameId(req), req.user.id);
    return game ? res.json(game) : res.sendStatus(404);
};

/**
 * Initializes all added player into random positions
 * @param req GET
 * @param {number} req.params.gameId Game ID
 * @param res
 */
module.exports.startGameRequest = async function (req, res) {
    const gameId = req.params.gameId

    // Fetch game and its players
    const players = await Player.find({ game_id: gameId })
    const game = await Game.findOne({ _id: gameId })

    if (players.length > game.size.width * game.size.height) {
        return res.status(409).send('There are not enough open tiles to place every participant.');
    }
    const locations = assignLocation(players.length, game.size)

    await Promise.all(players.map((player, i) => {
        player.position = locations[i];
        return player.save();
    }))

    await Game.findByIdAndUpdate(gameId, {
        hasStarted: true,
        startedAt: new Date()
    })

    res.redirect("/play?game=" + gameId)
}

module.exports.getPlayerRequest = async (req, res) => {
    const game = await getGame(Bop.gameId(req), req.user.id);
    if (!game) return res.sendStatus(404);
    return res.json(game.players.find(player => String(player.user_id) === String(req.user.id)));
};

module.exports.getPlayers = async (req, res) => {
    const game = await getGame(Bop.gameId(req), req.user.id);
    return game ? res.json(game.players) : res.sendStatus(404);
};

async function getUserGames(userId, administrator = false, gameId) {
    const user = String(userId);
    const [legacyPlayers, account] = await Promise.all([
        Player.find({ user_id: userId, ...(gameId && { game_id: gameId }) }).select('game_id').lean(),
        User.findById(userId).select('archivedGames').lean()
    ]);
    const archived = new Set((account?.archivedGames || []).map(String));
    const games = await Game.find({ ...(gameId && { _id: gameId }), $or: [
        { _id: { $in: legacyPlayers.map(player => player.game_id) }, ruleset: { $ne: VERSION } },
        { ruleset: VERSION, 'bop.players.user': user },
        { ruleset: VERSION, creator_id: user, 'bop.mode': 'sandbox' },
        ...(administrator ? [{ ruleset: VERSION, 'bop.observers': user }] : [])
    ] }).select('name startedAt hasStarted ruleset creator_id inviteCode bop.status bop.mode bop.revision bop.roundNumber bop.nextRoundAt bop.clockMode bop.players.hp bop.players.user bop.players.id bop.observers').lean();
    return Promise.all(games.map(async game => {
        // Lists only need the participant count and alive flag.
        const players = game.ruleset === VERSION ? game.bop.players.map(player => ({ alive: player.hp > 0 }))
            : (await Player.find({ game_id: game._id }).select('health').lean()).map(player => ({ alive: player.health > 0 }));
        const observing = administrator && Boolean(game.bop?.observers?.includes(user));
        const controller = game.bop?.mode === 'sandbox' && (String(game.creator_id) === user || observing);
        const kind = game.ruleset === VERSION ? deletionKind(game, user, administrator) : null;
        const member = game.bop && participant(game.bop, user);
        const actor = member?.id;
        const inbox = actor && !gameId ? await Game.findById(game._id).select('bop.inbox.' + actor + ' bopReads.' + actor).lean() : null;
        const unread = inbox ? notificationView(inbox.bop, inbox.bopReads, actor).filter(entry => entry.unread).length : 0;
        return { ...listing(game,players), inviteCode: game.inviteCode, observing, controller,
            archived: archived.has(String(game._id)), unread: actor ? unread : undefined,
            deleteKind: kind === 'observer' ? null : kind, revision: game.bop?.revision,
            round: game.bop?.roundNumber, nextRoundAt:game.bop?.nextRoundAt, clockMode:game.bop?.clockMode };
    }));
}

module.exports.archiveGameRequest = async (req, res) => {
    const id = Bop.gameId(req);
    const { archived } = req.body;
    if (typeof archived !== 'boolean') throw new GameError('Choose Hide or Restore.');
    const [game] = await getUserGames(req.user.id, req.user.admin === true, id);
    if (!game) throw new GameError('Game unavailable.', 404);
    await User.updateOne({ _id: req.user.id }, { [archived ? '$addToSet' : '$pull']: { archivedGames: id } });
    res.sendStatus(204);
};

module.exports.getUserGames = getUserGames;
module.exports.getUserGamesRequest = async (req, res) => res.json(await getUserGames(req.user.id, req.user.admin === true));

async function deleteGame(gameId) {
    try {
        await Player.deleteMany({ game_id: gameId })
        await Game.findByIdAndDelete(gameId)

        return { status: 200, message: 'ok' }
    } catch (e) {
        return { status: 501, message: e }
    }
}

module.exports.deleteGame = deleteGame;
module.exports.deleteGameRequest = async (req, res) => {
    const result = await deleteGame(req.params.gameId);
    res.sendStatus(result.status === 200 ? 204 : 500);
};

// The admin list exposes metadata only. Private state is on the observer route.
module.exports.getAllGamesRequest = async (req, res) => {
    const games = await Game.find().select('name ruleset hasStarted startedAt inviteCode creator_id bop.status bop.mode bop.revision bop.roundNumber bop.nextRoundAt bop.clockMode bop.players.user bop.observers').lean();
    const user = String(req.user.id);
    const matches = OBJECT_ID_PATTERN.test(user) ? await Player.find({ user_id: user }).select('game_id').lean() : [];
    const legacyMemberships = new Set(matches.map(player => String(player.game_id)));
    res.json(games.map(game => ({
        ...listing(game, []), inviteCode: game.inviteCode,
        participantCount:game.bop?.players?.length, round:game.bop?.roundNumber, revision:game.bop?.revision,
        controller:game.bop?.mode==='sandbox' && String(game.creator_id)===user,
        observing: Boolean(game.bop?.observers?.includes(user)),
        participating: game.ruleset === VERSION ? game.bop.players.some(player => player.user === user)
            : legacyMemberships.has(String(game._id))
    })));
};

module.exports.renamePlayerRequest = async (req, res) => {
    const id = Bop.gameId(req);
    const name = playerName(req.params.name);
    const game = await Game.findById(id).select('ruleset').lean();
    if (!game) return res.sendStatus(404);
    if (game.ruleset === VERSION) {
        const user = String(req.user.id);
        await transition(id, { actor: user, action: 'rename',
            authorize: state => {
                if (!participant(state, user)) throw new GameError('Game unavailable.', 404);
                if (state.status !== 'lobby') throw new GameError('The game has already started.', 409);
            },
            apply: state => {
                const self = participant(state, user);
                if (self.nameLocked) throw new GameError('An administrator locked your display name for this lobby.',403);
                const old = self.name;
                self.name = name;
                return { details: { old, new: name } };
            }
        });
    } else {
        if (!legacyWritesEnabled()) return res.status(409).send('This legacy campaign is read-only.');
        const player = await Player.findOne({ game_id: id, user_id: req.user.id });
        if (!player) return res.sendStatus(404);
        player.name = name;
        await player.save();
    }
    res.sendStatus(204);
};
