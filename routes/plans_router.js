const router = require('express').Router({ mergeParams: true });
const { randomBytes } = require('crypto');
const Game = require('../models/GameModel');
const BopPlan = require('../models/BopPlan');
const { guarded, authenticate, gameId, getObserved } = require('../controllers/BopController');
const { VERSION } = require('../libs/bop/store');
const { GameError } = require('../libs/bop/map');
const { isAdmin } = require('../middlewares/auth_middleware');
const planner = require('../public/js/game-engine/bop-planner');
const { ID, MAX_PLANS, validatePlan } = require('../libs/bop/plan_validation');

const summary = ({ baseline, commands, notes, ...plan }) => ({
    ...plan, baseRevision: baseline.baseRevision, baseRound: baseline.round, epoch:baseline.epoch, steps: commands?.length ?? plan.checkpoint
});

const membership = guarded(async (req, res, next) => {
    const user = String(req.user.id);
    const id = gameId(req);
    req.planGame = await Game.findOne({ _id: id, ruleset: VERSION, hasStarted: true, 'bop.players.user': user })
        .select('name size bop.players bop.opening bop.status bop.economyVersion').lean();
    if (!req.planGame) return res.sendStatus(404);
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.planGame.bop.status === 'terminated') {
        return res.status(409).send('Plans for terminated games are read-only.');
    }
    req.planScope = { game: id, owner: user };
    next();
});

function planId(req) {
    if (!ID.test(req.params.planId)) throw new GameError('Plan unavailable.', 404);
    return req.params.planId;
}

async function getPlan(scope, id) {
    const archive = await BopPlan.findOne({ ...scope, 'plans.id': id }).select({ plans: { $elemMatch: { id } } }).lean();
    if (!archive?.plans?.length) throw new GameError('Plan unavailable.', 404);
    return archive.plans[0];
}

function checkRevision(req) {
    const revision = req.body.revision;
    if (!Number.isSafeInteger(revision) || revision < 1) throw new GameError('A valid plan revision is required.');
    return revision;
}

router.use(authenticate, membership);
const summaryFields = 'owner plans.id plans.name plans.schemaVersion plans.revision plans.updatedAt plans.round '
    + 'plans.checkpoint plans.parent plans.baseline.baseRevision plans.baseline.round plans.baseline.epoch';

router.get('/', guarded(async (req, res) => {
    const archive = await BopPlan.findOne(req.planScope).select(summaryFields).lean();
    res.json((archive?.plans || []).map(summary));
}));
router.get('/:planId', guarded(async (req, res) => res.json(await getPlan(req.planScope, planId(req)))));
router.post('/', guarded(async (req, res) => {
    const scope = req.planScope;
    const input = validatePlan(req.body, req.planGame, scope.owner);
    if (req.body.revision !== undefined) throw new GameError('New plans do not accept an existing revision.');
    await BopPlan.init();
    try {
        await BopPlan.updateOne(scope, { $setOnInsert: { ...scope, plans: [] } }, { upsert: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
    const plan = { ...input, id: randomBytes(12).toString('hex'), revision: 1, updatedAt: Date.now() };
    const result = await BopPlan.updateOne({ ...scope, ['plans.' + (MAX_PLANS - 1)]: { $exists: false } }, { $push: { plans: plan } });
    if (!result.nModified) throw new GameError('At most ' + MAX_PLANS + ' saved plans per game.', 409);
    if (!await Game.exists({ _id: scope.game })) {
        await BopPlan.deleteMany({ game: scope.game });
        return res.sendStatus(404);
    }
    res.status(201).json(plan);
}));
router.put('/:planId', guarded(async (req, res) => {
    const id = planId(req);
    const revision = checkRevision(req);
    const previous = await getPlan(req.planScope, id);
    const input = validatePlan(req.body, req.planGame, req.planScope.owner);
    if (JSON.stringify(previous.baseline) !== JSON.stringify(input.baseline)
        || JSON.stringify(previous.parent) !== JSON.stringify(input.parent)) {
        throw new GameError('Create a new plan to change its baseline or branch metadata.');
    }
    const plan = { ...input, id, revision: revision + 1, updatedAt: Date.now() };
    const result = await BopPlan.updateOne({ ...req.planScope, plans: { $elemMatch: { id, revision } } }, { $set: { 'plans.$': plan } });
    if (!result.nModified) throw new GameError('Plan changed in another session. Reopen the saved plan before overwriting.', 409);
    res.json(plan);
}));
router.delete('/:planId', guarded(async (req, res) => {
    const id = planId(req);
    const revision = checkRevision(req);
    const result = await BopPlan.updateOne({ ...req.planScope, plans: { $elemMatch: { id, revision } } }, { $pull: { plans: { id, revision } } });
    if (!result.nModified) throw new GameError('Plan is unavailable or changed in another session.', 409);
    res.sendStatus(204);
}));

const observer = require('express').Router({ mergeParams: true });
observer.use(isAdmin);
observer.get('/', guarded(async (req, res) => {
    const game = await getObserved(req);
    const books = await BopPlan.find({ game: game._id }).select(summaryFields).lean();
    res.json(books.flatMap(book => book.plans.map(plan => ({
        ...summary(plan), owner: game.bop.players.find(player => player.user === String(book.owner))?.name || 'Participant'
    }))));
}));
observer.get('/:planId', guarded(async (req, res) => {
    const game = await getObserved(req);
    const plan = await getPlan({ game: game._id }, planId(req));
    if (req.query.format === 'json') {
        const projected = planner.replay(plan.baseline, plan.commands);
        const { events: history, ...latest } = projected;
        return res.attachment('saved-plan.json').json({ ...plan, history, latest });
    }
    res.render('pages/game/plan-review', { gameName: game.name, gameId: String(game._id), plan });
}));

module.exports = { router, observer };
