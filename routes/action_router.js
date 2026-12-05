const router = require('express').Router();
const Game = require('../models/GameModel');
const Player = require('../models/PlayerModel');
const { legacyWritesEnabled } = require('../libs/legacy_policy');
const actions = require('../controllers/ActionController');
const { authenticate, guarded, gameId } = require('../controllers/BopController');
const { VERSION } = require('../libs/bop/store');
const { OBJECT_ID_PATTERN } = require('../libs/invitations');

router.use('/:gameId', authenticate, guarded(async (req, res, next) => {
    const id = gameId(req);
    const game = await Game.findById(id);
    if (!game || game.ruleset === VERSION || !game.hasStarted) return res.sendStatus(404);
    const player = await Player.findOne({ game_id: id, user_id: req.user.id });
    if (!player) return res.sendStatus(404);
    if (!legacyWritesEnabled()) return res.status(409).send('This legacy campaign is available for review.');
    req.game = game;
    req.player = player;
    next();
}));

function living(req, res, next) {
    return req.player.health > 0 && req.player.actions > 0 ? next() : res.sendStatus(403);
}

function count(req, res, next) {
    const raw = req.params.count;
    const number = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(number) || number > req.player.actions) return res.sendStatus(400);
    next();
}

const validTarget = guarded(async (req, res, next) => {
    const id = req.params.targetId;
    if (!OBJECT_ID_PATTERN.test(id) || String(req.player._id) === id
        || !await Player.exists({ _id: id, game_id: req.game._id, health: { $gt: 0 } })) {
        return res.sendStatus(400);
    }
    next();
});

router.post('/:gameId/move', living, guarded(async (req, res) => {
    const positions = req.body.positions;
    if (!Array.isArray(positions) || !positions.length || positions.length > req.player.actions
        || positions.some(tile => !tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)
            || tile.x < 0 || tile.y < 0 || tile.x >= req.game.size.width || tile.y >= req.game.size.height)) {
        return res.sendStatus(400);
    }
    req.body = { positions: positions.map(({ x, y }) => ({ x, y })) };
    return actions.moveReq(req, res);
}));
router.post('/:gameId/attack/:targetId/actions/:count', living, count, validTarget, guarded(actions.attackReq));
router.post('/:gameId/give/:targetId/actions/:count', living, count, validTarget, guarded(actions.giveReq));
router.post('/:gameId/upgrade/:upgrade/actions/:count', living, count, guarded(actions.upgradeReq));
router.patch('/:gameId/vote/:vote/player/:playerId', guarded(actions.voteReq));
router.patch('/:gameId/color/:color', guarded(actions.patchColorReq));

module.exports = router;
