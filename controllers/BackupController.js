const { guarded, gameId } = require('./BopController');
const { currentAdmin, operator, confirmed } = require('../libs/account_policy');
const { requireRule } = require('../libs/bop/actions');
const { exportGame, previewBackup, restoreBackup } = require('../libs/bop/backup');

const page = (req, res) => res.set('Cache-Control', 'no-store').render('pages/game/recover');
function download(kind) {
    return guarded(async (req, res) => {
        const user = String(req.user.id);
        const id = gameId(req);
        const exportAuthorized = () => exportGame(id,user,kind,(state,game) => {
            requireRule(kind === 'sandbox' ? state.mode === 'sandbox' && String(game.creator_id)===user
                : req.user.admin === true,'Backup unavailable.',403);
        });
        if (kind === 'competitive') await currentAdmin(req);
        const result = kind === 'competitive'
            ? await operator(req,{action:'game:backup',subject:id},async()=>({value:await exportAuthorized()}))
            : await exportAuthorized();
        res.set('Cache-Control', 'no-store').attachment('balance-of-power-' + id + '.json').json(result);
    });
}

const restore = guarded(async (req, res) => {
    const user = String(req.user.id);
    const verified = await previewBackup(req.body?.backup, user, req.user.admin === true);
    res.set('Cache-Control', 'no-store');
    if (req.body.confirm !== true) return res.json(verified.info);
    requireRule(req.body.sourceRevision === verified.info.revision, 'Confirm the previewed source revision.', 409);
    const administrative = verified.payload.kind === 'competitive';
    const reason=administrative ? confirmed(req.body) : undefined;
    if (administrative) await currentAdmin(req);
    const url = administrative ? await operator(req,{action:'game:recover',subject:verified.payload.sourceId,reason,revision:req.body.sourceRevision},
        async()=>{ await currentAdmin(req); return {value:await restoreBackup(verified)}; })
        : await restoreBackup(verified);
    res.status(201).json({ url });
});

module.exports = { page, competitiveExport: download('competitive'), sandboxExport: download('sandbox'), restore };
