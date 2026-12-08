const router = require('express').Router({ mergeParams:true });
const Game = require('../models/GameModel');
const BopIntelligence = require('../models/BopIntelligence');
const { guarded, gameId } = require('../controllers/BopController');
const { quota } = require('../libs/rate_limit');
const { VERSION } = require('../libs/bop/store');
const { GameError } = require('../libs/bop/map');
const { ID, estimateValues } = require('../libs/bop/plan_validation');

// Only query living membership. Opponents' reserves never enter this read.
async function scope(req) {
    const owner = String(req.user.id);
    const game = gameId(req);
    const campaign = await Game.findOne({ _id:game, ruleset:VERSION, hasStarted:true,
        deletion:{$exists:false}, 'bop.status':{$in:['active','paused','finished']},
        'bop.players':{$elemMatch:{user:owner,hp:{$gt:0}}} })
        .select('bop.players.id bop.roundNumber bop.settings.maxHp bop.settings.maxRange').lean();
    if (!campaign) throw new GameError('Intelligence unavailable.',404);
    return { owner,game,campaign:campaign.bop };
}

const recordFields = 'target version round updatedAt values fieldUpdates -_id';
const entry = ({ target,version,round,updatedAt,values,fieldUpdates }) => ({target,version,round,updatedAt,values,fieldUpdates});
const conflict = () => new GameError('Intelligence changed in another session. Reload to review the saved values.',409);

router.get('/',guarded(async(req,res)=>{
    const { owner,game,campaign } = await scope(req);
    const records = await BopIntelligence.find({owner,game,target:{$in:campaign.players.map(player=>player.id)}})
        .select(recordFields).lean();
    res.set('Cache-Control','no-store').json({round:campaign.roundNumber,records});
}));

router.put('/:target',quota('intelligence-write',120,3600000),guarded(async(req,res)=>{
    const { owner,game,campaign } = await scope(req);
    const { target } = req.params;
    if (!ID.test(target) || !campaign.players.some(player=>player.id===target)) throw new GameError('Participant unavailable.',404);
    const {version,values} = req.body;
    if (Object.keys(req.body).some(key=>!['version','values'].includes(key)) || !Number.isSafeInteger(version)
        || version<0 || version>=Number.MAX_SAFE_INTEGER) {
        throw new GameError('A valid intelligence version is required.');
    }
    const fields = estimateValues(values,campaign.settings);
    const _id = [game,owner,target].join(':');
    const match = {_id,owner,game,version};
    const previous = version===0 ? null : await BopIntelligence.findOne(match).select(recordFields).lean();
    if (version!==0 && !previous) throw conflict();
    const metadata = {round:campaign.roundNumber,updatedAt:new Date()};
    const fieldUpdates = Object.fromEntries(Object.entries(fields).map(([field,value])=>{
        const unchanged = previous && JSON.stringify(previous.values[field])===JSON.stringify(value);
        return [field,unchanged ? previous.fieldUpdates?.[field] ?? {round:previous.round,updatedAt:previous.updatedAt} : metadata];
    }));
    const next = {target,version:version+1,...metadata,values:fields,fieldUpdates};
    try {
        if (version===0) await BopIntelligence.create({_id,owner,game,...next});
        else {
            const result = await BopIntelligence.updateOne(match,{$set:next});
            if (!result.matchedCount) throw conflict();
        }
    } catch (error) {
        if (error.code!==11000) throw error;
        throw conflict();
    }
    // Reconcile a concurrent campaign deletion after a successful write.
    if (!await Game.exists({_id:game,deletion:{$exists:false}})) {
        await BopIntelligence.deleteOne({_id});
        throw new GameError('Intelligence unavailable.',404);
    }
    res.set('Cache-Control','no-store').json(entry(next));
}));

module.exports = router;
