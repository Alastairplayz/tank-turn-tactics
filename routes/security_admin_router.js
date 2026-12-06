const router = require('express').Router();
const User = require('../models/UserModel');
const Game = require('../models/GameModel');
const OperatorEvent = require('../models/OperatorEvent');
const { registrationEnabled } = require('../libs/identity');
const SitePolicy = require('../models/SitePolicy');
const { isAdmin } = require('../middlewares/auth_middleware');
const { guarded } = require('../controllers/BopController');
const { VERSION } = require('../libs/bop/store');
const { GameError } = require('../libs/bop/map');
const { OBJECT_ID_PATTERN } = require('../libs/invitations');
const { status, enabledCondition, versionCondition, currentAdmin, reauthenticate, operator, confirmed } = require('../libs/account_policy');

router.use(isAdmin);
async function renderSecurity(res,feedback = '',statusCode = 200) {
    const policy = await SitePolicy.findById('public').select('registrationEnabled').lean();
    res.status(statusCode).render('pages/admin/security', {
        registrationOpen:registrationEnabled(policy), registrationFeedback:feedback
    });
}
router.get('/', guarded(async (req,res) => {
    await currentAdmin(req);
    await operator(req,{ action:'directoryViewed' },async () => {});
    await renderSecurity(res,req.query.registration === 'changed' ? 'Registration access updated.' : '');
}));

const filters = {
    enabled:now => enabledCondition(now),
    suspended:now => ({accountStatus:'suspended',suspendedUntil:{$gt:now}}),
    banned:() => ({accountStatus:'banned'})
};
const sortFields = { newest:{createdAt:-1,_id:-1}, email:{email:1,_id:1}, lastLogin:{lastLoginAt:-1,_id:1} };
const bounded = (raw, fallback, min, max) => {
    if (raw === undefined) return fallback;
    if (typeof raw !== 'string' || !/^\d+$/.test(raw) || Number(raw)<min || Number(raw)>max) {
        throw new GameError('Invalid pagination.');
    }
    return Number(raw);
};

router.get('/accounts', guarded(async (req,res) => {
    await currentAdmin(req);
    const now = new Date();
    const page = bounded(req.query.page,1,1,10000);
    const limit = bounded(req.query.limit,25,1,100);
    const filter = req.query.status ?? '';
    const role = req.query.role ?? '';
    const query = req.query.q ?? '';
    const sort = req.query.sort ?? 'newest';
    if (typeof query !== 'string' || query.length > 80 || (filter && !Object.hasOwn(filters,filter))
        || !['','admin','player'].includes(role) || !Object.hasOwn(sortFields,sort)) throw new GameError('Invalid account filters.');
    const literal = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = { ...(filter ? filters[filter](now) : {}), ...(role ? { admin:role==='admin' } : {}),
        ...(literal ? { email:{ $regex:literal,$options:'i' } } : {}) };
    const active = { ruleset:VERSION, 'bop.status':'active', deletion:{ $exists:false } };
    const [rows,matched,total,enabled,suspended,banned,admins,created7,created30,activeUsers,settings] = await Promise.all([
        User.find(match).sort(sortFields[sort]).skip((page-1)*limit).limit(limit)
            .select('email accountStatus suspendedUntil admin createdAt lastLoginAt').lean(),
        User.countDocuments(match),User.countDocuments(),User.countDocuments(filters.enabled(now)),
        User.countDocuments(filters.suspended(now)),User.countDocuments(filters.banned(now)),User.countDocuments({admin:true}),
        ...[7,30].map(days=>User.countDocuments({createdAt:{$gte:new Date(+now-days*86400000)}})),
        Game.aggregate([{$match:active},{$unwind:'$bop.players'},
            {$match:{'bop.players.user':{$type:'string'}}},{$group:{_id:'$bop.players.user'}},{$count:'total'}]),
        SitePolicy.findById('public').select('registrationEnabled').lean()
    ]);
    const ids = rows.map(row=>String(row._id));
    const portraits = await User.collection.find({_id:{$in:rows.map(row=>row._id)},'portrait.id':{$type:'string'}},
        {projection:{'portrait.id':1}}).toArray();
    const thumbnails = new Map(portraits.map(row=>[String(row._id),row.portrait.id]));
    const participation = await Game.aggregate([
        {$match:{ruleset:VERSION, deletion:{$exists:false},'bop.players.user':{$in:ids}}},
        {$unwind:'$bop.players'},{$match:{'bop.players.user':{$in:ids}}},
        {$group:{_id:'$bop.players.user',total:{$sum:1},active:{$sum:{$cond:[{$eq:['$bop.status','active']},1,0]}}}}
    ]);
    const byId = new Map(participation.map(row=>[row._id,row]));
    res.json({ page,limit,matched,asOf:now,registrationEnabled:registrationEnabled(settings),
        counts:{total,enabled,suspended,banned,admins,created7,created30,activeCampaignAccounts:activeUsers[0]?.total ?? 0},
        accounts:rows.map(row=>{
            const id = String(row._id);
            return { id,email:row.email,status:status(row,now),
                portrait:thumbnails.has(id) ? '/admin/security/accounts/'+id+'/portrait?v='+encodeURIComponent(thumbnails.get(id)) : undefined,suspendedUntil:row.suspendedUntil,admin:Boolean(row.admin),
                createdAt:row.createdAt,lastLoginAt:row.lastLoginAt ?? null,
                campaigns:{ total:byId.get(id)?.total ?? 0,active:byId.get(id)?.active ?? 0 } };
        }) });
}));

router.get('/accounts/:accountId/portrait',guarded(async(req,res)=>{
    await currentAdmin(req);
    if (!OBJECT_ID_PATTERN.test(req.params.accountId)) return res.sendStatus(404);
    const account=await User.findById(req.params.accountId).select('+portrait').lean();
    if (!account?.portrait?.raster || req.query.v!==account.portrait.id) return res.sendStatus(404);
    res.set('X-Content-Type-Options','nosniff').type('webp').send(Buffer.from(account.portrait.raster));
}));

router.get('/accounts/:accountId/games',guarded(async(req,res)=>{
    await currentAdmin(req);
    if (!OBJECT_ID_PATTERN.test(req.params.accountId)) return res.sendStatus(404);
    const page=bounded(req.query.page,1,1,10000);
    const games=await Game.find({ruleset:VERSION,'bop.players.user':req.params.accountId})
        .sort({updatedAt:-1,_id:1}).skip((page-1)*25).limit(25).select('name bop.status').lean();
    res.json(games.map(game=>({id:game._id,name:game.name,status:game.bop.status})));
}));

router.get('/audit',guarded(async(req,res)=>{
    await currentAdmin(req);
    const page=bounded(req.query.page,1,1,10000);
    const events=await OperatorEvent.find().sort({createdAt:-1,_id:-1}).skip((page-1)*25).limit(25)
        .select('actor subject action status createdAt revision').lean();
    res.json(events);
}));

router.post('/reauthenticate', guarded(async (req,res) => {
    await reauthenticate(req);
    res.sendStatus(204);
}));

router.post('/registration', guarded(async (req,res) => {
    const form = Boolean(req.is('application/x-www-form-urlencoded'));
    try {
        // Native form performs the same administrator reauthentication in one request.
        if (form) {
            if (!['true','false'].includes(req.body.enabled)) throw new GameError('Choose whether registration is open.');
            await reauthenticate(req, { remember: false });
        } else {
            await currentAdmin(req,true);
        }
        const enabled = form ? req.body.enabled === 'true' : req.body.enabled;
        if (typeof enabled !== 'boolean') throw new GameError('Choose whether registration is open.');
        const reason = form ? (enabled ? 'Administrator opened registration' : 'Administrator closed registration') : confirmed(req.body);
        await operator(req,{action:'registrationPolicy',subject:'public',reason},async()=>{
            await currentAdmin(req,!form);
            const previous = await SitePolicy.findOneAndUpdate({_id:'public'},{$set:{registrationEnabled:enabled}},{upsert:true}).lean();
            return { journal:{ before:registrationEnabled(previous),after:enabled } };
        });
        if (form) return res.redirect(303,'/admin/security?registration=changed');
        res.sendStatus(204);
    } catch (error) {
        if (!form || !(error instanceof GameError)) throw error;
        await currentAdmin(req);
        return renderSecurity(res,error.message,error.status);
    }
}));

router.post('/accounts/:accountId', guarded(async (req,res) => {
    const id = req.params.accountId;
    if (!OBJECT_ID_PATTERN.test(id)) return res.sendStatus(404);
    await currentAdmin(req,true);
    const reason = confirmed(req.body);
    const { action } = req.body;
    const at = new Date();
    if (!['suspend','ban','enable','revoke','removePortrait'].includes(action)) throw new GameError('Unknown account change.');
    const set = {};
    const unset = {};
    if (action === 'suspend') {
        const until = typeof req.body.until === 'string' && /^\d{4}-\d\d-\d\dT/.test(req.body.until) ? new Date(req.body.until) : null;
        if (!until || !(until > at) || +until - +at > 366*86400000) throw new GameError('Choose a future suspension expiry within one year.');
        Object.assign(set,{accountStatus:'suspended',suspendedUntil:until});
    }
    if (['ban','enable'].includes(action)) {
        set.accountStatus = action === 'ban' ? 'banned' : 'enabled';
        unset.suspendedUntil = 1;
    }
    if (action === 'removePortrait') unset.portrait = 1;
    await operator(req,{action:'account:'+action,subject:id,reason},async()=>{
        await currentAdmin(req,true);
        const account = await User.findOne({_id:id,admin:{$ne:true}})
            .select('accountStatus suspendedUntil sessionVersion').lean();
        if (!account) throw new GameError('This account is unavailable for moderation.',404);
        const result = await User.updateOne({_id:id,admin:{$ne:true},...versionCondition(account.sessionVersion ?? 0)},{
            ...(Object.keys(set).length ? {$set:set} : {}),
            ...(Object.keys(unset).length ? {$unset:unset} : {}),
            ...(action === 'removePortrait' ? {} : {$inc:{sessionVersion:1}})
        });
        if (!result.matchedCount) throw new GameError('Account changed. Refresh and confirm again.',409);
        return { journal:{ before:status(account,at),after:set.accountStatus || status(account,at),
            ...(set.suspendedUntil ? {until:set.suspendedUntil} : {}) } };
    });
    res.sendStatus(204);
}));

module.exports = router;
