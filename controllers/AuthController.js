const { hashPassword } = require("../libs/password_utils.js");
const { normalizeInvitation, invitationUrl } = require('../libs/invitations.js');
const User = require("../models/UserModel.js");

async function createUser(email, password, admin=false) {
    const saltHash = await hashPassword(password);

    return await new User({
        email: email,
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
            req.session.save(saveError => saveError ? next(saveError) : onSuccess());
        });
    });
}

module.exports.signIn = signIn;
module.exports.register = async function (req, res, next) {
    const { email, password } = req.body;
    const invitation = normalizeInvitation(req.body.game);
    let user;
    try {
        user = await createUser(email, password);
    } catch (error) {
        console.error(error);
        return res.redirect(invitationUrl('/register', invitation, 'true'));
    }

    if (!invitation) return res.redirect('/');
    signIn(req, user, next, () => res.redirect(invitationUrl('/join', invitation)));
}

module.exports.logout = function (req, res, next) {
    req.logout();
    req.session.destroy(error => {
        if (error) return next(error);
        res.clearCookie('connect.sid');
        res.redirect('/login');
    });
};

module.exports.createUser = createUser;