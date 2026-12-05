const express = require('express');
const passport = require('passport');
const path = require('path');
const session = require('express-session');
const MongoDBStore = require('connect-mongodb-session')(session);
const { initialize } = require('./config/database');
const { quota } = require('./libs/rate_limit');

if (process.env.NODE_ENV === 'development') require('dotenv').config();

const app = express();
const production = process.env.NODE_ENV === 'production';
app.disable('x-powered-by');
app.set('view engine','ejs');
if (production) {
    const hops = Number(process.env.TRUST_PROXY_HOPS ?? 1);
    if (!Number.isInteger(hops) || hops<0 || hops>2) throw new Error('Invalid trusted proxy configuration.');
    app.set('trust proxy',hops);
}
app.use((req,res,next)=>{
    res.set({
        'X-Content-Type-Options':'nosniff',
        'X-Frame-Options':'SAMEORIGIN',
        'Referrer-Policy':'same-origin',
        'Content-Security-Policy':"base-uri 'self'; frame-ancestors 'self'; object-src 'none'; form-action 'self'; frame-src 'self' https://www.youtube.com"
    });
    if (production && req.secure) res.set('Strict-Transport-Security','max-age=31536000');
    next();
});
app.use(express.static(path.join(__dirname,'public')));
app.use(express.urlencoded({extended:false,limit:'64kb',parameterLimit:80}));
const gameJson = express.json({limit:'512kb'});
app.use((req,res,next)=>req.path==='/backup/recover' ? next() : gameJson(req,res,next));

async function start() {
    const {DB_URI,SESSION_SECRET,ADMIN_EMAIL,ADMIN_PASSWORD,PORT} = process.env;
    if (!DB_URI || !SESSION_SECRET || production && Buffer.byteLength(SESSION_SECRET)<32) {
        throw new Error('Database and session configuration is required.');
    }
    require('./config/passport');
    const csrf = require('./middlewares/csrf');
    // Load route models before index initialization.
    const routes = require('./routes');
    await initialize(DB_URI,ADMIN_EMAIL,ADMIN_PASSWORD);
    const store = await new Promise((resolve,reject)=>{
        const instance = new MongoDBStore({uri:DB_URI,collection:'sessions'},error=>error ? reject(error) : resolve(instance));
    });
    store.on('error',()=>console.error('[session] Store operation failed.'));
    app.use(session({
        secret:SESSION_SECRET,resave:false,saveUninitialized:false,store,
        cookie:{maxAge:14*24*60*60*1000,httpOnly:true,sameSite:'lax',secure:production}
    }));
    app.use(passport.initialize(),passport.session());
    const anonymous = quota('anonymous-session',180,600000,req=>req.ip);
    app.use((req,res,next)=>req.user || req.session.csrfToken ? next() : anonymous(req,res,next));
    app.use(csrf);
    routes(app);
    app.use((error,req,res,next)=>{
        if (res.headersSent) return next(error);
        if (error.status===413) return res.status(413).send('The request is too large.');
        if (error.status===400) return res.status(400).send('Invalid request.');
        console.error('[app] Request failed.');
        res.status(500).send('Something went wrong.');
    });
    app.use((req,res)=>res.status(404).send('Page not found.'));
    const reconcileRounds = require('./config/game_runner');
    return app.listen(PORT || 3000,()=>{
        reconcileRounds();
        console.log('[app] Server running on port ' + (PORT || 3000));
    });
}

if (require.main===module) start().catch(()=>{
    console.error('[app] Startup blocked. Check database access, indexes, administrator identity and required settings.');
    process.exit(1);
});
module.exports = { start };
