const express = require('express');
const { quota } = require('../libs/rate_limit');
const { randomBytes } = require('crypto');
const { guarded, authenticate } = require('../controllers/BopController');
const User = require('../models/UserModel');
const { preparePortrait, MAX_UPLOAD } = require('../libs/bop/portraits');

const router = express.Router();
router.use(authenticate);
router.get('/portrait', guarded(async (req,res) => {
    const account = await User.collection.findOne({ _id:req.user._id },{ projection:{ 'portrait.id':1 } });
    const version = account?.portrait?.id;
    res.json({ initial:(req.user.email || 'Y').charAt(0).toUpperCase(),
        url:version ? '/user/portrait/image?v=' + encodeURIComponent(version) : null });
}));
router.get('/portrait/image', guarded(async (req,res) => {
    const account = await User.findById(req.user.id).select('+portrait');
    if (!account?.portrait?.raster || req.query.v !== account.portrait.id) return res.sendStatus(404);
    res.set('X-Content-Type-Options','nosniff').type('webp').send(Buffer.from(account.portrait.raster));
}));
router.put('/portrait', quota('portrait-write',12,3600000), express.raw({ type: ['image/png', 'image/jpeg', 'image/webp', 'application/octet-stream'], limit: MAX_UPLOAD }),
    guarded(async (req, res) => {
        const raster = await preparePortrait(req.body);
        await User.updateOne({ _id: req.user.id }, { $set: { portrait: { id: randomBytes(12).toString('hex'), raster } } });
        res.sendStatus(204);
    }));
router.delete('/portrait', guarded(async (req, res) => {
    await User.updateOne({ _id: req.user.id }, { $unset: { portrait: '' } });
    res.sendStatus(204);
}));

module.exports = router;
