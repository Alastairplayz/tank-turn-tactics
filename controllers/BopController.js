const Game = require('../models/GameModel');
const User = require('../models/UserModel');
const { portraitOwners } = require('../libs/bop/portraits');
const BopPlan = require('../models/BopPlan');
const { OBJECT_ID_PATTERN } = require('../libs/invitations');
const { GameError } = require('../libs/bop/map');
const { newState, participant, playerName, start, join } = require('../libs/bop/lifecycle');
const { perform, requireRule } = require('../libs/bop/actions');
const { adminCommand } = require('../libs/bop/admin');
const { VERSION, transition } = require('../libs/bop/store');
const { LOCKED_ACTIVE } = require('../libs/bop/settings');
const { bopGame } = require('../libs/game_dto');

function guarded(handler) {
    return (req, res, next) => Promise.resolve().then(() => handler(req, res, next)).catch(error => {
        if (error instanceof GameError) return res.status(error.status).send(error.message);
        next(error);
    });
}

function authenticate(req, res, next) {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    next();
}

function gameId(req) {
    const id = req.params.gameId;
    if (typeof id !== 'string' || !OBJECT_ID_PATTERN.test(id)) throw new GameError('Game unavailable.', 404);
    return id;
}

function playerOnly(user) {
    return state => requireRule(participant(state, user), 'Game unavailable.', 404);
}

function observerOnly(req, user, enrolled = true) {
    return state => {
        requireRule(req.user.admin === true, 'Administrator access required.', 403);
        requireRule(!participant(state, user), 'Participating administrators cannot observe or intervene in this game.', 403);
        if (enrolled) requireRule(state.observers.includes(user), 'Enter the game as an observer first.', 403);
    };
}

function parseMap(map) {
    if (typeof map !== 'string') return map;
    if (!map.trim()) return undefined;
    try {
        return JSON.parse(map);
    } catch (error) {
        throw new GameError('The map is not valid JSON.');
    }
}

async function create(req, res) {
    const user = String(req.user.id);
    const observer = req.body.observer === true || req.body.observer === 'on';
    if (observer) requireRule(req.user.admin === true, 'Administrator access required.', 403);
    const name = playerName(req.body.name);
    const state = newState({ creator: user, name: playerName(req.body.displayName, 'Participant'),
        map: parseMap(req.body.map), settings: req.body.settings, observer, minuteMode: process.env.INTERVAL_MODE === 'minute' });
    const game = await Game.createWithInviteCode({
        name, creator_id: user, size: { width: state.map.width, height: state.map.height },
        ruleset: VERSION, bop: state
    });
    return res.redirect((observer ? '/admin/games/' : '/play?game=') + game.id);
}

async function read(game, user) {
    const latest = await transition(game._id, { authorize: playerOnly(user) });
    return bopGame(latest, user, await portraitOwners(latest));
}

async function joinBop(game, req) {
    const user = String(req.user.id);
    const name = playerName(req.body.displayName, 'Participant');
    return transition(game._id, {
        actor: user, action: 'join',
        authorize: state => {
            if (participant(state, user)) return;
            requireRule(!state.observers.includes(user), 'An observer cannot join as a participant.', 403);
            requireRule(state.status === 'lobby', 'This game has already started.', 409);
        },
        apply: state => join(state, user, name) ? { details: { name } } : false
    });
}

async function startBop(req, id) {
    const actor = String(req.user.id);
    return transition(id, { actor, action: 'start',
        authorize: (state, game) => {
            if (String(game.creator_id) === actor && participant(state, actor)) return;
            observerOnly(req, actor)(state);
        },
        apply: (state, now) => ({ details: { old: 'lobby', new: 'active', positions: start(state, now) } }) });
}

const action = guarded(async (req, res) => {
    const user = String(req.user.id);
    const name = req.body.action;
    requireRule(typeof name === 'string', 'Choose an action.');
    const game = await transition(gameId(req), { authorize: playerOnly(user), actor: user, action: name,
        revision: req.body.revision, apply: state => perform(state, user, req.body) });
    res.json(bopGame(game, user, await portraitOwners(game)));
});

const enroll = guarded(async (req, res) => {
    const user = String(req.user.id);
    const id = gameId(req);
    await transition(id, { authorize: observerOnly(req, user, false), actor: user, action: 'observe',
        apply: state => {
            if (state.observers.includes(user)) return false;
            state.observers.push(user);
            return {};
        } });
    res.redirect('/admin/games/' + id);
});

async function getObserved(req) {
    return transition(gameId(req), { authorize: observerOnly(req, String(req.user.id)) });
}

const adminPage = guarded(async (req, res) => {
    const game = await getObserved(req);
    res.render('pages/admin/bop', { game, playerView: bopGame(game, null, await portraitOwners(game)), lockedSettings: LOCKED_ACTIVE });
});

const edit = guarded(async (req, res) => {
    const user = String(req.user.id);
    const name = req.body.action;
    requireRule(typeof name === 'string', 'Choose an admin action.');
    const game = await transition(gameId(req), { authorize: observerOnly(req, user), actor: user, action: name,
        revision: req.body.revision, apply: (state, now) => adminCommand(state, req.body, now) });
    res.json({ revision: game.bop.revision });
});

const history = guarded(async (req, res) => {
    const { bop } = await getObserved(req);
    if (req.query.format !== 'csv') return res.attachment('game-audit.json').json(bop.audit);
    // Prefix potentially formula-like text for spreadsheet-safe manual export.
    const csv = value => {
        let text = String(value ?? '');
        if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
        return '"' + text.replace(/"/g, '""') + '"';
    };
    const rows = bop.audit.map(entry => [
        entry.version, entry.round, new Date(entry.timestamp).toISOString(), entry.actor,
        entry.action, JSON.stringify(entry.details)
    ].map(csv).join(','));
    return res.attachment('game-audit.csv').send(['version,round,timestamp,actor,action,details', ...rows].join('\r\n'));
});

async function remove(req, res) {
    const game = await getObserved(req);
    requireRule(req.body.confirm === true && typeof req.body.reason === 'string'
        && req.body.reason.trim().length > 0 && req.body.reason.length <= 300, 'Confirm deletion and enter a reason.');
    const result = await Game.deleteOne({ _id: game._id, ruleset: VERSION, 'bop.revision': game.bop.revision });
    requireRule(result.deletedCount === 1, 'The game changed. Refresh and try again.', 409);
    await BopPlan.deleteMany({ game: game._id });
    res.sendStatus(204);
}

const portrait = guarded(async (req, res) => {
    const game = await Game.findOne({ _id: gameId(req), ruleset: VERSION }).select('bop.players bop.observers').lean();
    const user = String(req.user.id);
    if (!game || (!participant(game.bop, user) && !(req.user.admin === true && game.bop.observers?.includes(user)))) {
        return res.sendStatus(404);
    }
    const target = game.bop.players.find(player => player.id === req.params.playerId);
    if (!target) return res.sendStatus(404);
    const account = await User.findById(target.user).select('+portrait');
    if (!account?.portrait?.raster) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff').type('webp').send(Buffer.from(account.portrait.raster));
});

module.exports = { portrait, guarded, authenticate, gameId, create, read, joinBop, startBop, action, enroll, adminPage, edit, history, remove, getObserved };
