const mongoose = require('mongoose');

const schema = new mongoose.Schema({
    game: { type: mongoose.Schema.Types.ObjectId, required: true },
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    plans: { type: [mongoose.Schema.Types.Mixed], default: [] }
}, { minimize: false });

schema.index({ game: 1, owner: 1 }, { unique: true });

module.exports = mongoose.model('BopPlan', schema);
