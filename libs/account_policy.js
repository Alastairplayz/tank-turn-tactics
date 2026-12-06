const User = require('../models/UserModel');
const OperatorEvent = require('../models/OperatorEvent');
const { GameError } = require('./bop/map');
const { take } = require('./rate_limit');
const { passwordAccepted } = require('./identity');
const { validPassword } = require('./password_utils');

function status(account, now = new Date()) {
    if (account.accountStatus === 'banned') return 'banned';
    if (account.accountStatus === 'suspended' && account.suspendedUntil > now) return 'suspended';
    return 'enabled';
}

function enabledCondition(now) {
    return { $or: [
        { accountStatus:{ $nin:['banned','suspended'] } },
        { accountStatus:'suspended', suspendedUntil:{ $lte:now } }
    ] };
}

function versionCondition(version) {
    return version === 0 ? { $or:[{sessionVersion:0},{sessionVersion:{$exists:false}}] } : { sessionVersion:version };
}

async function currentAdmin(req, recent = false) {
    const account = await User.findById(req.user.id).select('admin accountStatus suspendedUntil sessionVersion').lean();
    if (!account?.admin || status(account) !== 'enabled' || (account.sessionVersion ?? 0) !== (req.user.sessionVersion ?? 0)) {
        throw new GameError('An active administrator session is required.',403);
    }
    if (recent && (!Number.isSafeInteger(req.session.adminVerifiedAt) || Date.now() - req.session.adminVerifiedAt > 5*60*1000)) {
        throw new GameError('Verify your password before changing accounts.',403);
    }
    return account;
}

async function reauthenticate(req, { remember = true } = {}) {
    await currentAdmin(req);
    const password = req.body.password;
    if (!await take('reauth-network',req.ip,30,900000) || !await take('reauth-account',req.user.id,8,900000)) {
        throw new GameError('Too many requests. Try again later.',429);
    }
    if (!passwordAccepted(password)) throw new GameError('Password verification failed.',403);
    const account = await User.findById(req.user.id).select('hash salt').lean();
    if (!account || !await validPassword(password,account.hash,account.salt)) throw new GameError('Password verification failed.',403);
    await currentAdmin(req);
    if (remember) req.session.adminVerifiedAt = Date.now();
}

async function operator(req, { action, subject, reason, revision }, act) {
    const event = await OperatorEvent.create({ actor:req.user.id, action, subject, reason, revision });
    let outcome;
    try {
        outcome = await act();
    } catch (error) {
        await OperatorEvent.updateOne({ _id:event.id },{ $set:{ status:'rejected' } });
        throw error;
    }
    await OperatorEvent.updateOne({ _id:event.id },{ $set:{ status:'applied', ...(outcome?.journal ? { outcome:outcome.journal } : {}) } });
    return outcome?.value;
}

function confirmed(input) {
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (input.confirm !== true || !reason || reason.length > 300) throw new GameError('Confirm the change and enter a reason up to 300 characters.');
    return reason;
}

function reconcileOperatorEvents(now = Date.now()) {
    return OperatorEvent.updateMany({status:'pending',updatedAt:{$lt:new Date(now-15*60000)}},
        {$set:{status:'unknown'}});
}

module.exports = { reconcileOperatorEvents, status, enabledCondition, versionCondition, currentAdmin, reauthenticate, operator, confirmed };
