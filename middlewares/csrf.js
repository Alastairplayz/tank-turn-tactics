const { randomBytes, timingSafeEqual } = require('crypto');

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

module.exports = (req, res, next) => {
    if (!req.session.csrfToken) req.session.csrfToken = randomBytes(32).toString('hex');
    const token = req.session.csrfToken;
    res.locals.csrfToken = token;
    res.set('Cache-Control', 'no-store');
    if (!SAFE.has(req.method)) {
        const supplied = req.get('X-CSRF-Token') || req.body?._csrf;
        if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied)
            || !timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(supplied, 'hex'))) {
            return res.status(403).send('The form expired. Reload the page and try again.');
        }
    }
    next();
};
