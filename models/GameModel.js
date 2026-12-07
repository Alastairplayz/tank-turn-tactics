const { randomInt } = require('crypto');
const { CODE_LENGTH, CODE_ALPHABET, CODE_PATTERN } = require('../libs/invitations.js');
const mongoose = require('mongoose');
const ActionSchema = require('./ActionSchema.js')

const gameSchema = new mongoose.Schema({
    // Properties
    name: {
        type: String,
        required: true
    },
    size: {
        width: {
            type: Number,
            required: true
        },
        height: {
            type: Number,
            required: true
        }
    },
    password: String,
    ruleset: String,
    bop: mongoose.Schema.Types.Mixed,
    bopReads: mongoose.Schema.Types.Mixed,
    inviteCode: { type: String, match: CODE_PATTERN },
    deletion: { type: new mongoose.Schema({ by: String, reason: String, holdUntil: Date }, { _id: false }), default: undefined },
    creator_id: { type: mongoose.Types.ObjectId, required: true, ref: "User" },

    // Fields
    hasStarted: { type: Boolean, default: false },
    startedAt: { type: Date },

    // Game options
    turnTime: { type: Number, default: 24 },
    turnTimePassed: { type: Number, default: 0 },

    actionsPerInterval: { type: Number, default: 1 },
    tieCount: { type: Number, default: 2 },

    // Numbers
    giveRangeOffset: { type: Number, default: -1 }, // Negative one represents infinite range

    // Boolean
    allowAlwaysJoin: { type: Boolean, default: false },
    allowVoteChange: { type: Boolean, default: false },

    doActionQueue: { type: Boolean, default: false },
    doBroadcastAction: { type: Boolean, default: true },

    doFogOfWar: { type: Boolean, default: false },
    doBounty: { type: Boolean, default: true },
    doEscort: { type: Boolean, default: false },

    actions: [ActionSchema],
    actionLog: [ActionSchema]
}, { timestamps: true, minimize: false });


// A deletion marker immediately closes invite, play, listing and scheduler reads.
gameSchema.pre(['find', 'findOne', 'findOneAndUpdate'], function () {
    const filter = this.getFilter();
    if (!Object.hasOwn(filter, 'deletion')) this.where({ deletion: { $exists: false } });
});

// Older games have no code. Only assigned codes participate in the unique index.
gameSchema.index({ inviteCode: 1 }, {
    unique: true,
    partialFilterExpression: { inviteCode: { $type: 'string' } }
});

gameSchema.index({ ruleset: 1, 'bop.status': 1, 'bop.nextRoundAt': 1 });
gameSchema.index({ deletion: 1 }, { sparse: true });
gameSchema.index({ 'bop.clockMode': 1, 'bop.status': 1, 'bop.sessionCheckAt': 1 });
gameSchema.index({ 'bop.players.user': 1 }, { sparse: true });
gameSchema.index({ 'bop.automationCheckAt': 1 }, { sparse: true });

async function allocateInviteCode(model, write) {
    await model.init();

    for (let attempt = 0; attempt < 10; attempt++) {
        const code = Array.from({ length: CODE_LENGTH }, () =>
            CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
        ).join('');

        try {
            return await write(code);
        } catch (error) {
            if (error.code !== 11000 || error.keyPattern?.inviteCode !== 1) throw error;
        }
    }

    throw new Error('Could not allocate a unique game code');
}

gameSchema.statics.createWithInviteCode = function (config) {
    return allocateInviteCode(this, inviteCode => new this({ ...config, inviteCode }).save());
};

gameSchema.statics.ensureInviteCode = function (gameId) {
    return allocateInviteCode(this, async inviteCode => {
        // A concurrent request may have already assigned the code.
        const updated = await this.findOneAndUpdate(
            { _id: gameId, inviteCode: null },
            { $set: { inviteCode } },
            { new: true, timestamps: false }
        ).select('inviteCode').lean();
        const game = updated || await this.findById(gameId).select('inviteCode').lean();
        return game?.inviteCode;
    });
};

const Game = mongoose.model("games", gameSchema)

module.exports = Game;