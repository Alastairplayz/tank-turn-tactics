const mongoose = require("mongoose");
const { collation } = require("../libs/identity");

const userSchema = new mongoose.Schema({
    accountStatus: { type:String, enum:['enabled','suspended','banned'], default:'enabled' },
    suspendedUntil: Date,
    sessionVersion: { type:Number, default:0 },
    lastLoginAt: Date,
    email: {
        type: String,
        required: true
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

userSchema.index({email:1},{unique:true,collation,name:"email_identity_unique"});
userSchema.index({ accountStatus:1, suspendedUntil:1 });
userSchema.index({ createdAt:-1 });
const User = mongoose.model("users", userSchema);
module.exports = User;