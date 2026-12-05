const mongoose = require('mongoose');

const schema = new mongoose.Schema({
    actor: { type:mongoose.Schema.Types.ObjectId, required:true },
    subject: String,
    action: { type:String, required:true },
    reason: String,
    revision: Number,
    status: { type:String, enum:['pending','applied','rejected','unknown'], default:'pending' },
    outcome: mongoose.Schema.Types.Mixed
}, { timestamps:true });

schema.index({ subject:1, createdAt:-1 });
schema.index({status:1,updatedAt:1});
module.exports = mongoose.model('OperatorEvent',schema);
