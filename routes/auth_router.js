const router = require('express').Router();
const { register, logout, signIn } = require('../controllers/AuthController');
const { invitationUrl, normalizeInvitation } = require('../libs/invitations');
const passport = require('passport');

router.post('/register', register);

router.post('/login', (req, res, next) => {
    const invitation = normalizeInvitation(req.body.game);
    return passport.authenticate('local', (error, user) => {
        if (error) return next(error);
        if (!user) return res.redirect(invitationUrl('/login', invitation, 'true'));
        return signIn(req, user, next, () => res.redirect(invitation ? invitationUrl('/join', invitation) : '/'));
    })(req, res, next);
});

router.post('/logout', logout);

module.exports = router;
