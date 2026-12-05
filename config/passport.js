const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;
const User = require("../models/UserModel.js");
require('../libs/password_utils.js')
const { validPassword } = require("../libs/password_utils.js");

const { status } = require('../libs/account_policy');

const fieldNames = {
    usernameField: 'email',
    passwordField: 'password'
}

const { canonicalEmail, passwordAccepted, collation } = require('../libs/identity');
const { hashPassword } = require('../libs/password_utils');
const { randomBytes } = require('crypto');
let unusedPassword;

async function verifyCallback(email, password, done) {
    try {
        const address = canonicalEmail(email);
        if (!address || !passwordAccepted(password)) return done(null,false);
        const user = await User.findOne({email:address}).collation(collation);
        // Perform the same password work for unknown or ineligible accounts.
        const eligible = user && status(user)==='enabled';
        unusedPassword ||= hashPassword(randomBytes(32).toString('hex'));
        const credential = eligible ? user : await unusedPassword;
        const valid = await validPassword(password,credential.hash,credential.salt);
        return done(null,Boolean(eligible && valid) && user);
    } catch (error) { return done(error); }
}

const strategy = new LocalStrategy(fieldNames, verifyCallback)

passport.use(strategy)

passport.serializeUser((user, done) => {
    done(null,{id:user.id,version:user.sessionVersion ?? 0,administrator:user.admin===true})
})

passport.deserializeUser((stored, done) => {
    const { id,version,administrator = false } = typeof stored === 'string' ? { id:stored,version:0 } : stored || {};
    User.findById(id).select('-hash -salt')
        .then(user => done(null, user && status(user) === 'enabled' && (user.sessionVersion ?? 0) === version && (user.admin===true)===administrator ? user : false))
        .catch(done);
});