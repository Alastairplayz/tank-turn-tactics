const express = require('express');
const passport = require("passport");
const path = require('path');
const session = require('express-session');
const MongoDBStore = require('connect-mongodb-session')(session);
require('ejs')

// Only use .env in development mode
if (process.env.NODE_ENV === "development") require('dotenv').config();

// Init app
const app = express();

// App configs
app.set('view engine', 'ejs')
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

// Post encoding
app.use(express.urlencoded({ extended: true, limit: '512kb' }))
const gameJson = express.json({ limit: '512kb' });
app.use((req, res, next) => req.path === '/backup/recover' ? next() : gameJson(req, res, next));

// Serve static resources
app.use(express.static(path.join(__dirname, 'public')))
app.use('/css', express.static(path.join(__dirname, 'public/css')))
app.use('/js', express.static(path.join(__dirname, 'public/js')))

// Create session with connect mongo
const { dbUri, dbOptions } = require('./config/database.js')(app)

app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: new MongoDBStore({
        uri: dbUri,
        collection: 'sessions',
        options: dbOptions
    }),
    cookie: { maxAge: 1000 * 60 * 60 * 24 * 14, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' }
}))

// Passport setup
require('./config/passport.js')

app.use(passport.initialize())
app.use(passport.session())

app.use(require('./middlewares/csrf'));

// Routes setup
require('./routes')(app)

// Error handling
app.use((err, req, res, next) => {
    console.error(err.message);
    if (res.headersSent) return next(err);
    if (err.status === 413) return res.status(413).send('The request is too large.');
    if (err.status === 400) return res.status(400).send('Invalid request.');
    res.status(500).send('Something went wrong.');
});

app.use(function(req, res, next){
    res.status(404).send("Whoops, not found!");
});

// Start game

const reconcileRounds = require("./config/game_runner.js")

app.on('ready', () => {
    reconcileRounds();
    const server = app.listen(process.env.PORT, () => {

        const address = process.env.NODE_ENV === 'development' ? `http://localhost:${ process.env.PORT }` : `port ${ process.env.PORT }`;

        const time = new Date().toLocaleTimeString('en-US', { month: '2-digit', day: '2-digit', hour:'2-digit', minute: '2-digit', second: '2-digit'})

        console.log(`[app] (${ time }) Server running on ${ address } in ${ process.env.NODE_ENV } mode`)
    });
})

