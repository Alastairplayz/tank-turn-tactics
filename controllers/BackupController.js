const { guarded, gameId } = require('./BopController');
const { participant } = require('../libs/bop/lifecycle');
const { requireRule } = require('../libs/bop/actions');
const { exportGame, previewBackup, restoreBackup } = require('../libs/bop/backup');

const page = (req, res) => res.set('Cache-Control', 'no-store').render('pages/game/recover');
function download(kind) {
    return guarded(async (req, res) => {
        const user = String(req.user.id);
        const id = gameId(req);
        const result = await exportGame(id, user, kind, (state, game) => {
            const allowed = kind === 'sandbox' ? state.mode === 'sandbox' && String(game.creator_id) === user
                : req.user.admin === true && !participant(state, user) && state.observers.includes(user);
            requireRule(allowed, 'Backup unavailable.', 403);
        });
        res.set('Cache-Control', 'no-store').attachment('balance-of-power-' + id + '.json').json(result);
    });
}

const restore = guarded(async (req, res) => {
    const user = String(req.user.id);
    const verified = await previewBackup(req.body?.backup, user, req.user.admin === true);
    res.set('Cache-Control', 'no-store');
    if (req.body.confirm !== true) return res.json(verified.info);
    requireRule(req.body.sourceRevision === verified.info.revision, 'Confirm the previewed source revision.', 409);
    const url = await restoreBackup(verified);
    res.status(201).json({ url });
});

module.exports = { page, competitiveExport: download('competitive'), sandboxExport: download('sandbox'), restore };
