const router = require('express').Router();
const { legacyWritesEnabled } = require('../libs/legacy_policy');
const { quota } = require('../libs/rate_limit');
const Game = require('../models/GameModel');
const Player = require('../models/PlayerModel');
const Bop = require('../controllers/BopController');
const Backups = require('../controllers/BackupController');
const gameController = require('../controllers/GameController');
const { isAdmin } = require('../middlewares/auth_middleware');
const { VERSION } = require('../libs/bop/store');
const { guarded, authenticate, gameId } = Bop;

router.post('/player', guarded(gameController.joinGameRequest));
router.use(authenticate);

router.get('/all', isAdmin, guarded(gameController.getAllGamesRequest));
router.post('/', quota('game-create',8,3600000), guarded(Bop.create));
router.get('/user', guarded(gameController.getUserGamesRequest));
router.use('/:gameId/intelligence', require('./intelligence_router'));
router.patch('/:gameId/archive', guarded(gameController.archiveGameRequest));
router.patch('/:gameId/notifications', Bop.readNotifications);
router.get('/:gameId/portrait/:playerId', Bop.portrait);
router.get('/:gameId/player', guarded(gameController.getPlayerRequest));
router.get('/:gameId/players', guarded(gameController.getPlayers));
router.get('/:gameId', guarded(gameController.getGameRequest));
router.get('/:gameId/council', Bop.councilEndpoint(false));
router.post('/:gameId/council', Bop.councilEndpoint(false));
router.get('/:gameId/sandbox/council', Bop.councilEndpoint(true));
router.post('/:gameId/sandbox/council', Bop.councilEndpoint(true));
router.get('/:gameId/sandbox', Bop.sandboxRead);
router.get('/:gameId/backup', Backups.sandboxExport);
router.post('/:gameId/sandbox/action', Bop.sandboxAction);
router.post('/:gameId/sandbox/control', Bop.sandboxEdit);
router.get('/:gameId/timing', Bop.timingEndpoint(false));
router.post('/:gameId/timing', Bop.timingEndpoint(false));
router.get('/:gameId/admission',Bop.admissionEndpoint(false));
router.post('/:gameId/admission',Bop.admissionEndpoint(false));
router.patch('/:gameId/setup', Bop.setup);
router.post('/:gameId/action', Bop.action);
router.get('/:gameId/premove', Bop.premoveEndpoint);
const premoveWrite = quota('premove-write',60,3600000);
router.put('/:gameId/premove', premoveWrite, Bop.premoveEndpoint);
router.delete('/:gameId/premove', premoveWrite, Bop.premoveEndpoint);
router.patch('/:gameId/rename/:name', guarded(gameController.renamePlayerRequest));

router.patch('/:gameId/start', guarded(async (req, res) => {
    const id = gameId(req);
    const game = await Game.findById(id).select('creator_id ruleset hasStarted').lean();
    if (!game) return res.sendStatus(404);
    if (game.ruleset === VERSION) {
        await Bop.startBop(req, id);
        return res.sendStatus(204);
    }
    if (String(game.creator_id) !== String(req.user.id)) return res.sendStatus(403);
    if (game.hasStarted) return res.status(409).send('This game has already started.');
    if (!legacyWritesEnabled()) return res.status(409).send('This legacy campaign is available for review.');
    return gameController.startGameRequest(req, res);
}));

router.delete('/:gameId', guarded(async (req, res) => {
    const id = gameId(req);
    const game = await Game.findOne({ _id: id, deletion: { $exists: true } }).select('ruleset deletion.by').lean()
        || await Game.findById(id).select('ruleset').lean();
    if (game?.ruleset === VERSION) return Bop.remove(req, res);
    if (req.user.admin !== true) return res.sendStatus(403);
    if (!game) return res.sendStatus(404);
    if (await Player.exists({ game_id: id, user_id: req.user.id })) return res.sendStatus(403);
    if (req.body.confirm !== true) return res.status(400).send('Confirm deletion.');
    return gameController.deleteGameRequest(req, res);
}));

module.exports = router;
