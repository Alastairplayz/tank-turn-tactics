const { createHash } = require('crypto');
const RateWindow = require('../models/RateWindow');

async function take(scope, key, max, ms, now = Date.now()) {
    const slot = Math.floor(now / ms);
    const id = createHash('sha256').update(JSON.stringify([scope,key,slot])).digest('hex');
    const filter = {_id:id};
    const update = {$inc:{count:1},$setOnInsert:{expiresAt:new Date((slot+1)*ms)}};
    let row;
    try {
        row = await RateWindow.findOneAndUpdate(filter,update,{upsert:true,new:true}).lean();
    } catch (error) {
        if (error.code !== 11000) throw error;
        row = await RateWindow.findOneAndUpdate(filter,update,{new:true}).lean();
    }
    return row.count <= max;
}

function quota(scope, max, ms, key = req=>req.user.id) {
    return async (req,res,next) => {
        try {
            if (!await take(scope,key(req),max,ms)) {
                res.set('Retry-After',String(Math.ceil((ms - Date.now()%ms)/1000)));
                return res.status(429).send('Too many requests. Try again later.');
            }
            next();
        } catch (error) { next(error); }
    };
}
module.exports = { take, quota };
