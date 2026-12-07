const Game = require('../../models/GameModel');
const User = require('../../models/UserModel');
const { VERSION } = require('./store');

const visible = {ruleset:VERSION,deletion:{$exists:false}};
const accountFields = {email:1,accountStatus:1,suspendedUntil:1,admin:1,createdAt:1,lastLoginAt:1,'portrait.id':1};
const campaignOrder = {priority:1,updatedAt:-1,_id:1};
const priority = {$switch:{ branches:[
    {case:{$eq:['$bop.status','active']},then:0},
    {case:{$eq:['$bop.status','lobby']},then:1},
    {case:{$eq:['$bop.status','paused']},then:2}
],default:3}};

function memberships(ids) {
    const owners = ids.length===1 ? ids[0] : {$in:ids};
    return [
        {$match:{...visible,'bop.players.user':owners}},
        {$project:{name:1,updatedAt:1,'bop.players.user':1,'bop.players.id':1,'bop.players.name':1,
            'bop.players.nameLocked':1,'bop.status':1,'bop.revision':1}},
        {$unwind:'$bop.players'},
        {$match:{'bop.players.user':owners}},
        {$project:{name:1,updatedAt:1,priority,status:'$bop.status',revision:'$bop.revision',user:'$bop.players.user',
            actorId:'$bop.players.id',displayName:'$bop.players.name',nameLocked:{$ifNull:['$bop.players.nameLocked',false]}}}
    ];
}

async function listAccounts(match,literal,sort,page,limit) {
    const regex = {$regex:literal,$options:'i'};
    const query = [{$match:literal ? {...match,email:regex} : match},{$project:accountFields}];
    if (literal) query.push(
        {$unionWith:{coll:Game.collection.name,pipeline:[
            {$match:{...visible,'bop.players':{$elemMatch:{user:{$type:'string'},name:regex}}}},
            {$project:{'bop.players.user':1,'bop.players.name':1}},
            {$unwind:'$bop.players'},
            {$match:{'bop.players.user':{$type:'string'},'bop.players.name':regex}},
            {$group:{_id:{$convert:{input:'$bop.players.user',to:'objectId',onError:null,onNull:null}}}},
            {$lookup:{from:User.collection.name,localField:'_id',foreignField:'_id',as:'account'}},
            {$unwind:'$account'},{$replaceWith:'$account'},{$match:match},{$project:accountFields}
        ]}},
        {$group:{_id:'$_id',account:{$first:'$$ROOT'}}},{$replaceWith:'$account'}
    );
    const [result] = await User.aggregate([...query,{$facet:{
        rows:[{$sort:sort},{$skip:(page-1)*limit},{$limit:limit}],
        matched:[{$count:'count'}]
    }}]);
    return { rows:result.rows, matched:result.matched[0]?.count ?? 0 };
}

const publicMembership = row => ({id:row._id,name:row.name,status:row.status,revision:row.revision,
    actorId:row.actorId,displayName:row.displayName,nameLocked:row.nameLocked});

async function summaries(ids) {
    if (!ids.length) return new Map();
    const rows = await Game.aggregate([...memberships(ids),{$group:{
        _id:'$user',total:{$sum:1},active:{$sum:{$cond:[{$eq:['$status','active']},1,0]}},
        preview:{$topN:{n:3,sortBy:campaignOrder,output:'$$ROOT'}}
    }}]);
    return new Map(rows.map(row=>[row._id,{total:row.total,active:row.active,preview:row.preview.map(publicMembership)}]));
}

async function campaignPage(id,page) {
    const rows = await Game.aggregate([...memberships([id]),{$sort:campaignOrder},{$skip:(page-1)*25},{$limit:25}]);
    return rows.map(publicMembership);
}

module.exports = { listAccounts, summaries, campaignPage };
