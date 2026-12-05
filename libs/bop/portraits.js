const User = require('../../models/UserModel');
const { GameError } = require('./map');

const MAX_UPLOAD = 2 * 1024 * 1024;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function preparePortrait(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12 || buffer.length > MAX_UPLOAD) throw new GameError('Upload a PNG, JPEG or WebP up to 2 MiB.');
    const raster = buffer.subarray(0, 8).equals(PNG)
        || (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255)
        || (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP');
    if (!raster) throw new GameError('Upload a PNG, JPEG or WebP image.');
    try {
        const image = require('sharp')(buffer, { limitInputPixels: 16000000, failOn: 'warning' });
        const meta = await image.metadata();
        if (!['png', 'jpeg', 'webp'].includes(meta.format) || (meta.pages ?? 1) !== 1) throw new Error('unsupported image');
        return await image.autoOrient().resize(256, 256, { fit: 'cover' }).webp({ quality: 82 }).toBuffer();
    } catch (error) {
        throw new GameError('The portrait could not be decoded as a single raster image.');
    }
}

async function portraitOwners(game) {
    const ids = game.bop.players.map(player => player.user).filter(Boolean);
    const accounts = await User.collection.find({ _id: { $in: ids.map(id => new User.db.base.Types.ObjectId(id)) },
        'portrait.id': { $type:'string' } }, { projection:{ 'portrait.id':1 } }).toArray();
    return new Map(accounts.map(account => [String(account._id),account.portrait.id]));
}

module.exports = { preparePortrait, portraitOwners, MAX_UPLOAD };
