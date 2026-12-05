const mongoose = require('mongoose');
const User = require('../models/UserModel');
const { createUser } = require('../controllers/AuthController');
const { canonicalEmail, collation, passwordAccepted } = require('../libs/identity');

async function bootstrapAdmin(email, password) {
    const address = canonicalEmail(email);
    if (!address) throw new Error('Configure a valid administrator identity.');
    const existing = () => User.findOne({email:address}).collation(collation).lean();
    let account = await existing();
    if (!account) {
        if (!passwordAccepted(password,true)) throw new Error('Configure a valid password for the initial administrator.');
        try {
            account = await createUser(address,password,true);
        } catch (error) {
            if (error.code!==11000) throw error;
            account = await existing();
        }
    }
    if (account?.admin!==true) throw new Error('The configured administrator identity conflicts with an existing account.');
}

async function initialize(uri, adminEmail, adminPassword) {
    mongoose.set('strictQuery',false);
    await mongoose.connect(uri,{writeConcern:{j:true},serverSelectionTimeoutMS:10000});
    // The unique identity index must succeed before any public registration is accepted.
    await Promise.all(Object.values(mongoose.models).map(model=>model.init()));
    await bootstrapAdmin(adminEmail,adminPassword);
}
module.exports = { initialize, bootstrapAdmin };
