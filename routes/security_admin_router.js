const router = require('express').Router();
const User = require('../models/UserModel');
const Game = require('../models/GameModel');
const OperatorEvent = require('../models/OperatorEvent');
const { registrationEnabled } = require('../libs/identity');
const SitePolicy = require('../models/SitePolicy');
const { isAdmin } = require('../middlewares/auth_middleware');
const { guarded } = require('../controllers/BopController');
const { VERSION, transition } = require('../libs/bop/store');
const { Types } = require('mongoose');
const directory = require('../libs/bop/account_directory');
const { playerName } = require('../libs/bop/lifecycle');
const { take } = require('../libs/rate_limit');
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
    const match = { ...(filter ? filters[filter](now) : {}), ...(role ? { admin:role==='admin' } : {}) };
    const active = { ruleset:VERSION, 'bop.status':'active', deletion:{ $exists:false } };
    const [{rows,matched},total,enabled,suspended,banned,admins,created7,created30,activeUsers,settings] = await Promise.all([
        directory.listAccounts(match,literal,sortFields[sort],page,limit),User.countDocuments(),User.countDocuments(filters.enabled(now)),
        User.countDocuments(filters.suspended(now)),User.countDocuments(filters.banned(now)),User.countDocuments({admin:true}),
        ...[7,30].map(days=>User.countDocuments({createdAt:{$gte:new Date(+now-days*86400000)}})),
        Game.aggregate([{$match:active},{$unwind:'$bop.players'},
            {$match:{'bop.players.user':{$type:'string'}}},{$group:{_id:'$bop.players.user'}},{$count:'total'}]),
        SitePolicy.findById('public').select('registrationEnabled').lean()
    ]);
    const byId = await directory.summaries(rows.map(row=>String(row._id)));
    res.json({ page,limit,matched,asOf:now,registrationEnabled:registrationEnabled(settings),
        counts:{total,enabled,suspended,banned,admins,created7,created30,activeCampaignAccounts:activeUsers[0]?.total ?? 0},
        accounts:rows.map(row=>{
            const id = String(row._id);
            return { id,email:row.email,status:status(row,now),
                portrait:row.portrait?.id ? '/admin/security/accounts/'+id+'/portrait?v='+encodeURIComponent(row.portrait.id) : undefined,
                portraitVersion:row.portrait?.id ?? null,suspendedUntil:row.suspendedUntil,admin:Boolean(row.admin),
                createdAt:row.createdAt,lastLoginAt:row.lastLoginAt ?? null,
                campaigns:byId.get(id) || {total:0,active:0,preview:[]} };
        }) });
}));

router.get('/accounts/:accountId/portrait',guarded(async(req,res)=>{
    await currentAdmin(req);
    if (!OBJECT_ID_PATTERN.test(req.params.accountId)) return res.sendStatus(404);
    const account=await User.findById(req.params.accountId).select('+portrait');
    if (!account?.portrait?.raster || req.query.v!==account.portrait.id) return res.sendStatus(404);
    res.set('X-Content-Type-Options','nosniff').type('webp').send(Buffer.from(account.portrait.raster));
}));

router.get('/accounts/:accountId/games',guarded(async(req,res)=>{
    await currentAdmin(req);
    if (!OBJECT_ID_PATTERN.test(req.params.accountId)) return res.sendStatus(404);
    const page=bounded(req.query.page,1,1,10000);
    res.json(await directory.campaignPage(req.params.accountId,page));
}));

router.get('/audit',guarded(async(req,res)=>{
    await currentAdmin(req);
    const page=bounded(req.query.page,1,1,10000);
    const events=await OperatorEvent.find().sort({createdAt:-1,_id:-1}).skip((page-1)*25).limit(25)
        .select('actor subject action status createdAt revision').lean();
    res.json(events);
}));

router.get('/verification', guarded(async (req,res) => {
    await currentAdmin(req);
    const at = req.session.adminVerifiedAt;
    res.set('Cache-Control','no-store').json({verified:Number.isSafeInteger(at) && Date.now()-at<=5*60*1000});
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

function onlyFields(input,fields) {
    if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(key=>!fields.includes(key))) {
        throw new GameError('Unsupported moderation fields.');
    }
}

async function moderatePortrait(req,id) {
    const { version, confirm } = req.body;
    onlyFields(req.body,['action','version','confirm']);
    if (confirm !== true || !(version === null || typeof version==='string' && OBJECT_ID_PATTERN.test(version))) {
        throw new GameError('Confirm the displayed portrait before removal.');
    }
    if (!await take('portrait-moderation',String(req.user.id),60,3600000)) throw new GameError('Too many portrait changes.',429);
    const metadata = () => User.collection.findOne({_id:new Types.ObjectId(id),admin:{$ne:true}},
        {projection:{'portrait.id':1}});
    return operator(req,{action:'account:removePortrait',subject:id,reason:'Administrator removed the displayed portrait.'},async()=>{
        await currentAdmin(req,true);
        const before = await metadata();
        if (!before) throw new GameError('This account is unavailable for moderation.',404);
        if (!before.portrait?.id) return {value:{outcome:'alreadyAbsent'},journal:{outcome:'alreadyAbsent'}};
        if (before.portrait.id !== version) throw new GameError('The portrait changed. Refresh and confirm the new portrait.',409);
        const result = await User.updateOne({_id:id,admin:{$ne:true},'portrait.id':version},{$unset:{portrait:1}});
        const after = await metadata();
        if (!after) throw new GameError('This account is unavailable for moderation.',404);
        if (after.portrait?.id) throw new GameError('The portrait changed or could not be removed. Refresh before retrying.',409);
        const outcome = result.matchedCount===1 && result.modifiedCount===1 ? 'removed' : 'alreadyAbsent';
        return {value:{outcome},journal:{outcome,version}};
    });
}

router.post('/games/:gameId/players/:actorId/name', guarded(async(req,res)=>{
    const { gameId, actorId } = req.params;
    if (![gameId,actorId].every(id=>OBJECT_ID_PATTERN.test(id))) return res.sendStatus(404);
    await currentAdmin(req,true);
    onlyFields(req.body,['operation','name','expectedName','revision','confirm']);
    const { operation, expectedName, revision, confirm } = req.body;
    if (confirm!==true || !['rename','release'].includes(operation)
        || typeof expectedName!=='string' || expectedName.length>80 || !Number.isSafeInteger(revision) || revision<0) {
        throw new GameError('Confirm the player name on the current campaign revision.');
    }
    const newName = operation==='rename' ? playerName(req.body.name) : undefined;
    if (operation==='release' && req.body.name!==undefined) throw new GameError('A lock release does not change the name.');
    if (!await take('player-name-moderation',String(req.user.id),60,3600000)) throw new GameError('Too many name changes.',429);
    const action = operation==='rename' ? 'renamePlayer' : 'releasePlayerName';
    const reason = operation==='rename' ? 'Administrator moderated a campaign display name.' : 'Administrator released a lobby name lock.';
    const result = await operator(req,{action:'game:'+action,subject:gameId,reason,revision},async()=>{
        const game = await transition(gameId,{action,actor:String(req.user.id),revision,apply:async state=>{
            await currentAdmin(req,true);
            if (!(operation==='release' ? state.status==='lobby' : ['lobby','active','paused'].includes(state.status))) {
                throw new GameError('Player name moderation is unavailable in this campaign state.',409);
            }
            const player=state.players.find(item=>item.id===actorId);
            if (!player?.user || !await User.exists({_id:player.user,admin:{$ne:true}})) {
                throw new GameError('This player is unavailable for moderation.',404);
            }
            if (player.name!==expectedName) throw new GameError('The player name changed. Refresh and confirm again.',409);
            if (operation==='rename') {
                player.name=newName;
                if (state.status==='lobby') player.nameLocked=true;
            } else delete player.nameLocked;
            return {details:{actorId,old:expectedName,new:player.name,nameLocked:Boolean(player.nameLocked),reason}};
        }});
        const player=game.bop.players.find(item=>item.id===actorId);
        const value={actorId,name:player.name,nameLocked:Boolean(player.nameLocked),revision:game.bop.revision};
        return {value,journal:{...value,old:expectedName}};
    });
    res.json(result);
}));

router.post('/accounts/:accountId', guarded(async (req,res) => {
    const id = req.params.accountId;
    if (!OBJECT_ID_PATTERN.test(id)) return res.sendStatus(404);
    await currentAdmin(req,true);
    const { action } = req.body;
    if (action==='removePortrait') return res.set('Cache-Control','no-store').json(await moderatePortrait(req,id));
    const reason = confirmed(req.body);
    const at = new Date();
    if (!['suspend','ban','enable','revoke'].includes(action)) throw new GameError('Unknown account change.');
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
    await operator(req,{action:'account:'+action,subject:id,reason},async()=>{
        await currentAdmin(req,true);
        const account = await User.findOne({_id:id,admin:{$ne:true}})
            .select('accountStatus suspendedUntil sessionVersion').lean();
        if (!account) throw new GameError('This account is unavailable for moderation.',404);
        const result = await User.updateOne({_id:id,admin:{$ne:true},...versionCondition(account.sessionVersion ?? 0)},{
            ...(Object.keys(set).length ? {$set:set} : {}),
            ...(Object.keys(unset).length ? {$unset:unset} : {}),
            $inc:{sessionVersion:1}
        });
        if (!result.matchedCount) throw new GameError('Account changed. Refresh and confirm again.',409);
        return { journal:{ before:status(account,at),after:set.accountStatus || status(account,at),
            ...(set.suspendedUntil ? {until:set.suspendedUntil} : {}) } };
    });
    res.sendStatus(204);
}));

module.exports = router;
