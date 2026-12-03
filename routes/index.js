const router = require('express').Router()
const { isLoggedIn, isAdmin } = require('../middlewares/auth_middleware.js')
const Game = require('../models/GameModel.js')
const { normalizeInvitation, invitationUrl, OBJECT_ID_PATTERN } = require('../libs/invitations.js')
const { getUserGames, getGame } = require("../controllers/GameController.js");

// Pages
router.get('/', async (req, res) => {
    if (req.isAuthenticated()) {
        const games = await getUserGames(req.user.id)

        res.render('pages/index', { user: req.user.email, games: games })
    } else {
        res.redirect('/login')
    }
})

router.get('/register', (req, res) => {
    const invitation = normalizeInvitation(req.query.game);
    res.render('pages/register', { invitation, error: req.query.error === 'true' });
})

router.get('/login', (req, res) => {
    const invitation = normalizeInvitation(req.query.game);
    if (req.isAuthenticated()) {
        return res.redirect(invitation ? invitationUrl('/join', invitation) : '/');
    }
    res.render('pages/login', { invitation, error: req.query.error });
})

// Join/create
router.get('/create-game', isLoggedIn, (req, res) => {
    res.render('pages/game/create', { name: req.user.email } )
})

router.get('/join/:gameId?', (req, res) => {
    const reference = req.params.gameId ?? req.query.game;
    const invitation = normalizeInvitation(reference);
    const error = req.query.error || (reference && !invitation ? 'invalid' : '');

    if (!req.isAuthenticated()) {
        return res.redirect(invitationUrl('/login', invitation, error === 'invalid' ? 'invite' : undefined));
    }
    res.render('pages/game/join', { name: req.user.email, invitation, error });
})

// Play
router.get('/play', isLoggedIn, async (req, res, next) => {
    const gameId = req.query.game;
    if (typeof gameId !== 'string' || !OBJECT_ID_PATTERN.test(gameId)) {
        return res.redirect('/join?error=invalid');
    }

    try {
        const game = await getGame(gameId, req.user.id);
        if (!game) return res.redirect('/join?error=nonexistent');
        if (!game.players.some(player => player.user_id.equals(req.user.id))) {
            return res.redirect(invitationUrl('/join', gameId));
        }

        if (!game.inviteCode) game.inviteCode = await Game.ensureInviteCode(gameId);
        if (!game.inviteCode) return res.redirect('/join?error=nonexistent');

        if (game.hasStarted) {
            res.render('pages/game/game', { game });
        } else {
            res.render('pages/game/lobby', { isCreator: game.creator_id.equals(req.user.id), game });
        }
    } catch (error) {
        next(error);
    }
})

// Footer

router.get('/how-to-play', (req, res) => {
    res.render("pages/how-to-play")
})

router.get('/credits', (req, res) => {
    res.render("pages/credits")
})

router.get('/changelog', (req, res) => {
    res.render("pages/changelog")
})

// Admin
router.get('/admin', isAdmin, async (req, res) => {
    res.render("pages/admin/admin-table")
})

module.exports = (app) => {
    app.use('/', router)
    app.use('/auth', require('./auth_router.js'))
    app.use('/user', require('./user_router.js'))
    app.use('/game', require('./game_router.js'))
    app.use('/action', require('./action_router.js'))
}
