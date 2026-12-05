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

/**
 *
 * @param email
 * @param password
 * @param done Finished callback
 */
function verifyCallback(email, password, done) {
    // Find user in database
    User.findOne({ email: email }, async function (err, user) {
        // If err
        if (err) { console.log("DB Error"); return done(err); }
        // If user not found
        if (!user || status(user) !== 'enabled') {
            console.log("Incorrect username")
            return done(null, false, { message: 'Incorrect username.' });
        }

        validPassword(password, user.hash, user.salt)
            .then(isValid => {
                if (!isValid) {
                    console.log("Incorrect password")
                    return done(null, false, { message: 'Incorrect password.' });
                }

                console.log("Logged in successfully")
                return done(null, user);
            })
            .catch(err => {
                console.log("Password check Error");
                done(err)
            })
    });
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