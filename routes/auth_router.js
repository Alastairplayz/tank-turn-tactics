const router = require('express').Router();
const { register, logout } = require('../controllers/AuthController.js');
const { invitationUrl, normalizeInvitation } = require('../libs/invitations.js');
const passport = require('passport');

router.post('/register', register);

router.post('/login', (req, res, next) => {
    const invitation = normalizeInvitation(req.body.game);
    return passport.authenticate('local', {
        successRedirect: invitation ? invitationUrl('/join', invitation) : '/',
        failureRedirect: invitationUrl('/login', invitation, 'true')
    })(req, res, next);
});

router.get('/logout', logout);

module.exports = router;
