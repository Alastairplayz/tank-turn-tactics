const mongoose = require('mongoose');

const schema = new mongoose.Schema({
    _id: String,
    registrationEnabled: { type:Boolean, default:true }
});
module.exports = mongoose.model('SitePolicy',schema);
