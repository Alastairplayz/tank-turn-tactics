const express = require('express');
const { randomBytes } = require('crypto');
const { guarded, authenticate } = require('../controllers/BopController');
const User = require('../models/UserModel');
const { preparePortrait, MAX_UPLOAD } = require('../libs/bop/portraits');

const router = express.Router();
router.use(authenticate);
router.put('/portrait', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp', 'application/octet-stream'], limit: MAX_UPLOAD }),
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
