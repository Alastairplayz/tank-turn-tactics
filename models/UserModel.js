const mongoose = require("mongoose");

const userSchema = new mongoose.Schema({
    email: {
        type: String,
        required: true,
        unique: true
    },
    hash: {
        type: String,
        required: true
    },
    salt: {
        type: String,
        required: true
    },
    portrait: {
        type: new mongoose.Schema({ id: String, raster: Buffer }, { _id: false }),
        select: false
    },
    archivedGames: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
    admin: {
        type: Boolean,
        default: false
    }
}, { timestamps: true })

const User = mongoose.model("users", userSchema);
module.exports = User;