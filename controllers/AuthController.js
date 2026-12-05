const { hashPassword } = require("../libs/password_utils.js");
const { normalizeInvitation, invitationUrl } = require('../libs/invitations.js');
const { canonicalEmail, passwordAccepted, registrationEnabled } = require("../libs/identity");
const SitePolicy = require('../models/SitePolicy');
const User = require("../models/UserModel.js");

async function createUser(email, password, admin=false) {
    const address = canonicalEmail(email);
    if (!address || !passwordAccepted(password,true)) throw new TypeError('Invalid account credentials.');
    const saltHash = await hashPassword(password);

    return await new User({
        email: address,
        hash: saltHash.hash,
        salt: saltHash.salt,
        admin
    }).save()
}

function signIn(req, user, next, onSuccess) {
    req.session.regenerate(error => {
        if (error) return next(error);
        req.logIn(user, loginError => {
            if (loginError) return next(loginError);
            User.updateOne({ _id:user.id },{ $set:{lastLoginAt:new Date()} })
                .then(() => req.session.save(saveError => saveError ? next(saveError) : onSuccess()))
                .catch(next);
        });
    });
}

module.exports.signIn = signIn;
module.exports.register = async function (req, res, next) {
    const { email, password } = req.body;
    const invitation = normalizeInvitation(req.body.game);
    let user;
    try {
        const policy = await SitePolicy.findById('public').select('registrationEnabled').lean();
        if (!registrationEnabled(policy)) return res.status(403).send('Registration is currently closed.');
        user = await createUser(email, password);
    } catch (error) {
        if (error.code !== 11000 && !(error instanceof TypeError)) return next(error);
        return res.redirect(invitationUrl('/register', invitation, 'true'));
    }

    if (!invitation) return res.redirect('/');
    signIn(req, user, next, () => res.redirect(invitationUrl('/join', invitation)));
}

module.exports.logout = function (req, res, next) {
    req.logout(error => {
        if (error) return next(error);
        req.session.destroy(error => {
        if (error) return next(error);
        res.clearCookie('connect.sid');
            res.redirect('/login');
        });
    });
};

module.exports.createUser = createUser;