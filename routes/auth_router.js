const router = require('express').Router();
const { register, logout, signIn } = require('../controllers/AuthController');
const { invitationUrl, normalizeInvitation } = require('../libs/invitations');
const passport = require('passport');
const { canonicalEmail, passwordAccepted } = require('../libs/identity');
const { quota } = require('../libs/rate_limit');
const network = req=>req.ip;
const account = req=>canonicalEmail(req.body.email) || 'invalid';


router.post('/register', quota('register-network',12,3600000,network), quota('register-account',5,3600000,account), register);

router.post('/login', quota('login-network',50,900000,network), quota('login-account',8,900000,account), (req, res, next) => {
    const invitation = normalizeInvitation(req.body.game);
    const email=canonicalEmail(req.body.email);
    if (!email || !passwordAccepted(req.body.password)) return res.redirect(invitationUrl('/login',invitation,'true'));
    req.body.email=email;
    return passport.authenticate('local', (error, user) => {
        if (error) return next(error);
        if (!user) return res.redirect(invitationUrl('/login', invitation, 'true'));
        return signIn(req, user, next, () => res.redirect(invitation ? invitationUrl('/join', invitation) : '/'));
    })(req, res, next);
});

router.post('/logout', logout);

module.exports = router;
