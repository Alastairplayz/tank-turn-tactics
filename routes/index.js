const router = require('express').Router()
const { isLoggedIn, isAdmin } = require('../middlewares/auth_middleware.js')
const Game = require('../models/GameModel.js')
const { normalizeInvitation, invitationUrl, OBJECT_ID_PATTERN } = require('../libs/invitations.js')
const Bop = require('../controllers/BopController');
const { quota } = require('../libs/rate_limit');
const { legacyWritesEnabled } = require('../libs/legacy_policy');
const { defaultsFor, TIMING_VERSION, INDUSTRY_VERSION } = require('../libs/bop/settings');
const { upgradePrice, councilBills } = require('../public/js/game-engine/bop-rules');
const standardRules = defaultsFor(TIMING_VERSION, INDUSTRY_VERSION);
const Backups = require('../controllers/BackupController');
const defaultMap = require('../config/maps/riverlands-c.json');
const { ownLateStatus } = require('../libs/bop/opening_work');
const { VERSION, transition } = require('../libs/bop/store');
const { getUserGames, getGame } = require("../controllers/GameController.js");

// Pages
router.get('/', Bop.guarded(async (req, res) => {
    if (req.isAuthenticated()) {
        const games = await getUserGames(req.user.id, req.user.admin === true)

        res.render('pages/index', { user: req.user.email, games: games, isAdmin: req.user.admin === true })
    } else {
        res.redirect('/login')
    }
}))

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
    res.render('pages/game/create', { name: req.user.email, isAdmin: req.user.admin === true,
        sandbox: req.query.mode === 'sandbox', defaultMap, setupConfig: Bop.formConfig() })
})

router.get('/join/:gameId?', Bop.guarded(async (req, res) => {
    const reference = req.params.gameId ?? req.query.game;
    const invitation = normalizeInvitation(reference);
    const error = req.query.error || (reference && !invitation ? 'invalid' : '');

    if (!req.isAuthenticated()) {
        return res.redirect(invitationUrl('/login', invitation, error === 'invalid' ? 'invite' : undefined));
    }
    const mode = invitation ? await Game.findOne(OBJECT_ID_PATTERN.test(invitation) ? { _id: invitation } : { inviteCode: invitation })
        .select('name ruleset inviteCode bop.mode bop.status bop.players.user bop.dailyClock.schedule.zone bop.dailyClock.apTime bop.dailyClock.mode bop.sessionSchedule.zone bop.admission').lean() : null;
    const account=String(req.user.id);
    let lateStatus, lateNote, lateEntryId;
    if (mode?.ruleset === VERSION && mode.inviteCode === invitation && mode.bop.status !== 'lobby' && mode.bop.mode !== 'sandbox') {
        const latest = (await transition(mode._id)).bop;
        const current = ownLateStatus(latest,account);
        if (current === 'deployed' && error === 'late') return res.redirect('/play?game='+mode._id);
        lateStatus = current === 'deployed' ? undefined : current;
        if (['requested','approved','suspended'].includes(lateStatus)) {
            const own = latest.hotjoin?.entries.find(entry=>entry.user===account);
            lateNote = own?.note;
            lateEntryId = own?.id;
        }
    }
    if (mode?.bop?.players.some(actor=>actor.user===account) && error==='pending') return res.redirect('/play?game='+mode._id);
    const pending=mode?.bop?.admission?.pending?.some(item=>item.user===account);
    const blocked=mode?.bop?.admission?.blocked?.includes(account);
    const admissionError=blocked ? 'blocked' : pending ? 'pending' : error==='pending' ? 'denied' : error;
    const overview=pending ? {name:mode.name,status:mode.bop.status,count:mode.bop.players.length,
        daily:mode.bop.dailyClock,zone:mode.bop.sessionSchedule?.zone} : undefined;
    res.render('pages/game/join', { name: req.user.email, invitation, overview, lateStatus, lateNote, lateEntryId, error: admissionError || (mode?.bop?.status === 'terminated' ? 'terminated' : invitation && !mode ? 'nonexistent' : ''),
        isAdmin: req.user.admin === true, sandbox: mode?.bop?.mode === 'sandbox' });
}))

// Play
router.get('/play', isLoggedIn, async (req, res, next) => {
    const gameId = req.query.game;
    if (typeof gameId !== 'string' || !OBJECT_ID_PATTERN.test(gameId)) {
        return res.redirect('/join?error=invalid');
    }

    try {
        const header = await Game.findById(gameId).select('creator_id').lean();
        if (!header) return res.redirect('/join?error=nonexistent');
        const game = await Bop.playPage(req,gameId) || await getGame(gameId, req.user.id);
        if (!game) return res.redirect(invitationUrl('/join', gameId));

        if (!game.inviteCode) game.inviteCode = await Game.ensureInviteCode(gameId);
        if (!game.inviteCode) return res.redirect('/join?error=nonexistent');

        if (game.status === 'terminated' && !game.hasStarted) {
            return res.render('pages/game/terminated-lobby', { game, observer: false });
        }
        if (game.hasStarted) {
            res.render(game.ruleset === VERSION ? 'pages/game/bop' : 'pages/game/game', { game, setupConfig:Bop.formConfig(game), administrator:req.user.admin === true, legacyReadOnly:!legacyWritesEnabled(), timingHost:String(header.creator_id) === String(req.user.id) });
        } else {
            const isCreator = String(header.creator_id) === String(req.user.id) || Boolean(game.controller);
            if (game.ruleset === VERSION) res.render('pages/game/bop-lobby', { game, isCreator, setupConfig:Bop.formConfig(game), observer:false });
            else res.render('pages/game/lobby', { game, isCreator });
        }
    } catch (error) {
        next(error);
    }
})

// Footer

router.get('/rules', (req, res) => {
    res.render('pages/game/rules', { game:null,standard:standardRules,upgradePrice,councilBills });
});

router.get('/rules/:gameId', isLoggedIn, Bop.guarded(async (req, res) => {
    const id = Bop.gameId(req);
    const game = await Bop.playPage(req, id) || await getGame(id, req.user.id);
    if (!game || game.ruleset !== VERSION) return res.sendStatus(404);
    res.render('pages/game/rules', { game,standard:standardRules,upgradePrice,councilBills });
}));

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
router.get('/backup/recover', isLoggedIn, Backups.page);
router.post('/backup/recover', Bop.authenticate, quota('backup-recovery',8,3600000), require('express').json({ limit: '24mb' }), Backups.restore);
router.get('/admin/games/:gameId/backup', isAdmin, Backups.competitiveExport);
router.get('/admin', isAdmin, (req, res) => res.render('pages/admin/admin-table'));
router.get('/admin/games/:gameId', isAdmin, Bop.adminPage);
router.post('/admin/games/:gameId/observe', isAdmin, Bop.enroll);
router.get('/admin/games/:gameId/lobby-data', isAdmin, Bop.observerLobbyData);
router.get('/admin/games/:gameId/history', isAdmin, Bop.history);
router.get('/admin/games/:gameId/admission',isAdmin,Bop.admissionEndpoint(true));
router.post('/admin/games/:gameId/admission',isAdmin,Bop.admissionEndpoint(true));
router.get('/admin/games/:gameId/timing', isAdmin, Bop.timingEndpoint(true));
router.post('/admin/games/:gameId/timing', isAdmin, Bop.timingEndpoint(true));
router.post('/admin/games/:gameId/control', isAdmin, Bop.edit);

module.exports = (app) => {
    app.use('/', router)
    app.use('/auth', require('./auth_router.js'))
    app.use('/admin/security', require('./security_admin_router'));
    app.use('/user', require('./user_router.js'))
    const plans = require('./plans_router');
    app.use('/game/:gameId/plans', plans.router);
    app.use('/game/:gameId/sandbox/plans', plans.router);
    app.use('/admin/games/:gameId/plans', plans.observer);
    app.use('/game', require('./game_router.js'))
    app.use('/action', require('./action_router.js'))
}
