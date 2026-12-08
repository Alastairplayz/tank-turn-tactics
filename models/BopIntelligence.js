const mongoose = require('mongoose');

const schema = new mongoose.Schema({
    _id: { type:String, required:true },
    game: { type:mongoose.Schema.Types.ObjectId, required:true },
    owner: { type:mongoose.Schema.Types.ObjectId, required:true },
    target: { type:String, required:true },
    version: { type:Number, required:true },
    round: { type:Number, required:true },
    updatedAt: { type:Date, required:true },
    fieldUpdates: { type:mongoose.Schema.Types.Mixed, required:true },
    values: { type:mongoose.Schema.Types.Mixed, required:true }
}, { minimize:false, versionKey:false });

schema.index({ game:1, owner:1 });

module.exports = mongoose.model('BopIntelligence',schema);
