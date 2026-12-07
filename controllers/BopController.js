const Game = require('../models/GameModel');
const { createHash } = require('crypto');
const { councilBills } = require('../public/js/game-engine/bop-rules');
const User = require('../models/UserModel');
const { currentAdmin, operator, confirmed } = require('../libs/account_policy');
const admission = require('../libs/bop/admission');
const opening = require('../libs/bop/opening_work');
const { take } = require('../libs/rate_limit');
const council = require('../libs/bop/council');
const daily = require('../libs/bop/daily_clock');
const { portraitOwners } = require('../libs/bop/portraits');
const { removeGame } = require('../libs/bop/game_cleanup');
const { notificationView } = require('../libs/bop/notifications');
const { validateSchedule } = require('../libs/bop/session_clock');
const { OBJECT_ID_PATTERN } = require('../libs/invitations');
const { GameError, spawnCandidates } = require('../libs/bop/map');
const { newState, findPlayer, participant, playerName, start } = require('../libs/bop/lifecycle');
const { perform, performAs, requireRule } = require('../libs/bop/actions');
const { adminCommand } = require('../libs/bop/admin');
const { VERSION, transition } = require('../libs/bop/store');
const { INDUSTRY_VERSION, defaultsFor, MODES, boundsFor, unitsToSettings } = require('../libs/bop/settings');
const { scenario, demoRoster, stageDemonstration } = require('../libs/bop/demo');
const { lobbySettings, addFictional, sandboxControl } = require('../libs/bop/setup');
const { bopGame, sandboxGame } = require('../libs/game_dto');

function guarded(handler) {
    return (req, res, next) => Promise.resolve().then(() => handler(req, res, next)).catch(error => {
        if (error instanceof GameError) return res.status(error.status).send(error.message);
        next(error);
    });
}

function authenticate(req, res, next) {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    next();
}

function gameId(req) {
    const id = req.params.gameId;
    if (typeof id !== 'string' || !OBJECT_ID_PATTERN.test(id)) throw new GameError('Game unavailable.', 404);
    return id;
}

function playerOnly(user) {
    return state => requireRule(participant(state, user), 'Game unavailable.', 404);
}

function observerOnly(req, user, enrolled = true) {
    return state => {
        requireRule(req.user.admin === true, 'Administrator access required.', 403);
        requireRule(!participant(state, user), 'Participating administrators cannot observe or intervene in this game.', 403);
        if (enrolled) requireRule(state.observers.includes(user), 'Enter the game as an observer first.', 403);
    };
}

const { presets, presetMap } = require('../libs/bop/presets');

function parseMap(map) {
    if (typeof map !== 'string') return map;
    if (!map.trim()) return undefined;
    try {
        return JSON.parse(map);
    } catch (error) {
        throw new GameError('The map is not valid JSON.');
    }
}

async function create(req, res) {
    const user = String(req.user.id);
    const mode = req.body.mode ?? 'standard';
    requireRule(MODES.includes(mode), 'Choose Standard, Custom or Sandbox.');
    const observer = req.body.observer === true || req.body.observer === 'on';
    if (observer) requireRule(req.user.admin === true, 'Administrator access required.', 403);
    const sandbox = mode === 'sandbox';
    if (sandbox) requireRule(req.body.confirmSandbox === true, 'Confirm the sandbox controller powers.');
    const clockMode = req.body.clockMode ?? (sandbox ? 'manual' : 'timed');
    requireRule(clockMode === 'daily' || clockMode === 'timed' || (sandbox && clockMode === 'manual') || (mode !== 'standard' && clockMode === 'session'),
        'Session timing is available in Custom and Sandbox. Manual rounds are sandbox only.');
    const dailyClock = clockMode === 'daily' ? daily.configuration(req.body.dailyConfig,Date.now()) : undefined;
    const sessionSchedule = clockMode === 'session' ? validateSchedule(req.body.sessionSchedule) : undefined;
    requireRule(clockMode !== 'session' || sandbox || sessionSchedule.once.length || sessionSchedule.weekly.length,
        'Add at least one scheduled window for a Custom game.');
    const controllerOnly = sandbox && req.body.playAsParticipant !== true;
    const name = playerName(req.body.name);
    const settings = unitsToSettings({ timingVersion: 2 }, req.body.settings ?? {}, req.body.duration);
    const { mapPreset } = req.body;
    requireRule(mapPreset === undefined || req.body.map === undefined, 'Choose one map source.');
    const map = mapPreset === undefined ? parseMap(req.body.map) : presetMap(mapPreset);
    const demo = req.body.demonstration === undefined ? null : scenario(req.body.demonstration);
    if (demo) requireRule(sandbox && controllerOnly && !observer && clockMode === 'manual' && !map && !Object.keys(settings).length,
        'Use the fixed controller-only Riverlands demonstration preset.');
    requireRule(mode !== 'standard' || (!Object.keys(settings).length && req.body.map === undefined), 'Choose Custom to change the standard rules or map.');
    const state = newState({ creator: user, name: controllerOnly || observer ? 'Controller' : playerName(req.body.displayName, 'Participant'),
        mode, map: mapPreset === undefined ? map : { ...map, resourceSites: map.factories }, settings, observer,
        clockMode, sessionSchedule, dailyClock, controllerOnly, economyVersion: INDUSTRY_VERSION });
    if (mapPreset !== undefined || !map) state.mapPreset = mapPreset ?? 'riverlands-c';
    council.initialize(state,council.policy({},true),demo ? 'riverlands-' + demo.name : undefined);
    if (sandbox) {
        const names = demo ? demoRoster : req.body.actors ?? ['Aster', 'Birch', 'Cedar', 'Dune'];
        requireRule(Array.isArray(names) && names.length <= spawnCandidates(state.map).length, 'Enter a valid fictional roster for this map.');
        names.forEach(name => addFictional(state, name));
        if (demo) {
            state.demonstration = demo;
            const reserved = new Set(demo.spawns.map(tile => tile.x + ',' + tile.y));
            if (demo.name === 'offensive') reserved.add('1,0');
            const candidates = spawnCandidates(state.map);
            const rest = candidates.filter(tile => !reserved.has(tile.x + ',' + tile.y));
            for (const [index, player] of state.players.entries()) {
                player.spawn = demo.spawns[index] || rest[Math.floor((index - demo.spawns.length) * rest.length / (demoRoster.length - demo.spawns.length))];
            }
        }
    }
    const game = await Game.createWithInviteCode({
        name, creator_id: user, size: { width: state.map.width, height: state.map.height },
        ruleset: VERSION, bop: state
    });
    const url = (observer && !sandbox ? '/admin/games/' : '/play?game=') + game.id;
    return req.is('application/json') && req.get('X-Setup-Response') === 'json'
        ? res.status(201).json({ url }) : res.redirect(url);
}

function canControl(req, state, game) {
    const user = String(req.user.id);
    return state.mode === 'sandbox' && (String(game.creator_id) === user
        || (req.user.admin === true && state.observers?.includes(user) && !participant(state, user)));
}

function controllerOnly(req) {
    return (state, game) => requireRule(canControl(req, state, game), 'Sandbox unavailable.', 404);
}

function canEditLobby(req, state, game) {
    const user = String(req.user.id);
    return canControl(req,state,game) || String(game.creator_id) === user && Boolean(participant(state,user));
}

function revisionRequired(state, input) {
    if (state.mode || input.revision !== undefined) requireRule(Number.isSafeInteger(input.revision) && input.revision >= 0,
        'A current revision is required. Refresh and try again.', 409);
}

async function readSandbox(req, id) {
    const game = await transition(id, { authorize: controllerOnly(req) });
    return sandboxGame(game, String(req.user.id), await portraitOwners(game));
}

const sandboxRead = guarded(async (req,res) => res.json(await readSandbox(req,gameId(req))));
function orderIntent(body, user, actor) {
    if (body.orderId===undefined) return;
    requireRule(typeof body.orderId==='string' && /^[0-9a-f-]{36}$/.test(body.orderId),'Invalid order receipt.');
    const {orderId,revision,...order} = body;
    return {owner:user+(actor ? ':'+actor : ''),id:orderId,
        hash:createHash('sha256').update(JSON.stringify(order)).digest('hex')};
}

const sandboxAction = guarded(async (req,res) => {
    const user = String(req.user.id);
    const game = await transition(gameId(req), { authorize: controllerOnly(req), actor: user, action: req.body.action,
        revision: req.body.revision, intent:orderIntent(req.body,user,req.body.actor), apply: (state, now) => {
            revisionRequired(state,req.body);
            const actor = findPlayer(state,req.body.actor);
            const result = performAs(state, actor, req.body, now);
            opening.manualTakeover(state,actor,now);
            return { ...result, details: { ...result.details, actingId: actor.id } };
        } });
    res.json({...sandboxGame(game,user,await portraitOwners(game)),orderReceipt:game.orderReceipt});
});
const sandboxEdit = guarded(async (req,res) => {
    const user = String(req.user.id);
    const game = await transition(gameId(req), { authorize:controllerOnly(req), actor:user, action: 'sandbox:' + req.body.action,
        revision:req.body.revision, apply:(state,now) => {
            revisionRequired(state,req.body);
            return sandboxControl(state,req.body,now);
        } });
    res.json(sandboxGame(game,user,await portraitOwners(game)));
});
const setup = guarded(async (req,res) => {
    const user = String(req.user.id);
    requireRule(Number.isSafeInteger(req.body.revision) && req.body.revision >= 0, 'A current lobby revision is required.', 409);
    const game = await transition(gameId(req), {
        authorize:(state,game) => requireRule(canEditLobby(req,state,game), 'Use the host controls or open Game Administration.',403),
        actor:user, action:'settings', revision:req.body.revision, apply:state => lobbySettings(state,req.body)
    });
    res.json({ revision:game.bop.revision, settingsVersion:game.bop.settingsVersion });
});

async function playPage(req,id) {
    const header = await Game.findById(id).select('creator_id ruleset bop.mode bop.observers bop.players.user').lean();
    if (!header || header.ruleset !== VERSION || !canControl(req,header.bop,header) || req.query.as === 'participant') return null;
    return readSandbox(req,id);
}

function formConfig(game = {}) {
    const timing = game.timingVersion ?? (game.ruleset ? undefined : 2);
    const economyVersion = game.ruleset ? game.economyVersion : INDUSTRY_VERSION;
    const defaults = defaultsFor(timing, economyVersion);
    return { defaults, economyVersion, presets, limits: Object.fromEntries(Object.keys(defaults).map(key =>
        [key, boundsFor(key, timing, economyVersion)])), timing, minuteMode: game.minuteMode === true };
}

async function read(game, user) {
    const latest = await transition(game._id, { authorize: playerOnly(user) });
    return bopGame(latest, user, await portraitOwners(latest));
}

async function joinBop(game, req) {
    const user = String(req.user.id);
    const name = playerName(req.body.displayName, 'Participant');
    return transition(game._id, {
        actor: user, action: 'join',
        authorize: state => {
            if (participant(state, user)) return;
            requireRule(!state.demonstration, 'Staged demonstrations do not accept participants.', 409);
            requireRule(!state.recovery, 'This private recovery game does not accept new participants.', 409);
            requireRule(!state.observers.includes(user), 'An observer cannot join as a participant.', 403);
            requireRule(state.status === 'lobby', 'This game has already started.', 409);
        },
        apply: (state,now) => participant(state,user) ? false : admission.requestJoin(state,user,name,now)
    });
}

async function startBop(req, id) {
    const actor = String(req.user.id);
    return transition(id, { actor, action: 'start', revision: req.body?.revision,
        authorize: (state, game) => requireRule(canEditLobby(req,state,game), 'Use the host controls or open Game Administration.',403),
        apply: (state, now) => {
            revisionRequired(state,req.body || {});
            const positions = start(state, now);
            const staging = stageDemonstration(state, now);
            return { details: { old:'lobby', new:'active', positions, staging } };
        } });
}

const premoveEndpoint = guarded(async (req,res) => {
    const user = String(req.user.id);
    const writing = req.method !== 'GET' && req.method !== 'HEAD';
    const game = await transition(gameId(req),{
        authorize:playerOnly(user), openingWrite:writing,
        apply:writing ? (state,now)=>opening.premove(state,participant(state,user),req.body,now,req.method==='DELETE') : undefined
    });
    res.set('Cache-Control','no-store').json(opening.premoveView(game.bop,participant(game.bop,user),game.bopReadAt));
});

async function joinLate(game, user, input) {
    requireRule(Object.keys(input).every(key=>['_csrf','gameId','displayName','lateAction','entryId'].includes(key)),
        'Unsupported late entry fields.');
    requireRule(input.lateAction === undefined || input.lateAction === 'cancel', 'Choose a valid late entry action.');
    return transition(game._id,{ openingWrite:true, apply:(state,now)=>input.lateAction === 'cancel'
        ? opening.cancelLate(state,user,input.entryId) : opening.requestLate(state,user,input.displayName,now) });
}

const action = guarded(async (req, res) => {
    const user = String(req.user.id);
    const name = req.body.action;
    requireRule(typeof name === 'string', 'Choose an action.');
    requireRule(!Object.hasOwn(req.body,'actor'), 'Participant orders cannot specify an acting player.');
    const game = await transition(gameId(req), { authorize: state=>{ playerOnly(user)(state); requireRule(Number.isSafeInteger(req.body.revision) && req.body.revision>=0,'A current revision is required.',409); }, actor: user, action: name,
        revision: req.body.revision, intent:orderIntent(req.body,user), apply: (state, now) => {
            const result = perform(state, user, req.body, now);
            opening.manualTakeover(state,participant(state,user),now);
            return result;
        } });
    res.json({...bopGame(game,user,await portraitOwners(game)),orderReceipt:game.orderReceipt});
});

const enroll = guarded(async (req, res) => {
    const user = String(req.user.id);
    const id = gameId(req);
    await transition(id, { authorize: observerOnly(req, user, false), actor: user, action: 'observe',
        apply: state => {
            if (state.observers.includes(user)) return false;
            state.observers.push(user);
            return {};
        } });
    res.redirect('/admin/games/' + id);
});

async function getObserved(req) {
    return transition(gameId(req), { authorize: observerOnly(req, String(req.user.id)) });
}

async function getManaged(req) {
    await currentAdmin(req);
    return transition(gameId(req));
}

async function managedRoster(game) {
    const state = game.bop;
    const view = bopGame(game,null,await portraitOwners(game));
    if (!['lobby','active','paused'].includes(state.status)) return view;
    const accounts = await User.find({ _id:{$in:state.players.map(player=>player.user).filter(id=>OBJECT_ID_PATTERN.test(id))},admin:{$ne:true} })
        .select('_id').lean();
    const allowed = new Set(accounts.map(account=>String(account._id)));
    state.players.forEach((player,index)=>{
        if (allowed.has(player.user)) Object.assign(view.players[index],{
            canModerateName:true,nameLocked:Boolean(player.nameLocked)
        });
    });
    return view;
}

const adminPage = guarded(async (req, res) => {
    const game = await getManaged(req);
    await operator(req,{ action:'game:inspect',subject:String(game._id),revision:game.bop.revision },async()=>{});

    const view = await managedRoster(game);
    if (game.bop.status === 'lobby') {
        return res.render('pages/game/bop-lobby', { game:view, isCreator:true, setupConfig:formConfig(view), observer:true, management:true });
    }
    res.render('pages/admin/bop', { game: { ...game, bop:council.forObserver(opening.omitPending(game.bop)) }, playerView: view, lockedSettings: new Set(),
        setupConfig: formConfig({ ...game.bop, ruleset: VERSION }) });
});

function timingEndpoint(asAdmin) {
    return guarded(async (req,res) => {
        const id = gameId(req);
        const user = String(req.user.id);
        if (asAdmin) await currentAdmin(req);
        const authorize = (state,game) => requireRule(state.clockMode === 'daily' && (asAdmin || String(game.creator_id) === user),
            'Campaign timing controls are unavailable.',404);
        const read = async () => {
            const game = await transition(id,{authorize});
            return { revision:game.bop.revision, status:game.bop.status, clock:daily.status(game.bop) };
        };
        if (req.method === 'GET') return res.json(await read());
        const {revision,operation} = req.body;
        const reasons = {open:'Manual gameplay opening',close:'Manual gameplay closure',
            duration:'Timed gameplay opening',automatic:'Resume configured gameplay schedule',configure:'Campaign schedule updated'};
        requireRule(Object.hasOwn(reasons,operation),'Choose a timing action.');
        const reason = reasons[operation];
        requireRule(Number.isSafeInteger(revision) && revision >= 0,'Review the current campaign revision before saving.',409);
        const apply = async () => {
            const game = await transition(id,{authorize,revision,actor:user,action:'campaignTiming',
                apply:(state,now) => adminCommand(state,{...req.body,reason,confirm:true,action:'campaignTiming'},now,asAdmin)});
            return { value:{revision:game.bop.revision,status:game.bop.status,clock:daily.status(game.bop)},
                journal:{revision:game.bop.revision,round:game.bop.roundNumber} };
        };
        const value = asAdmin ? await operator(req,{action:'game:campaignTiming',subject:id,reason,revision},apply)
            : (await apply()).value;
        res.json(value);
    });
}

function admissionEndpoint(asAdmin) {
    return guarded(async (req,res) => {
        const id = gameId(req);
        const user = String(req.user.id);
        if (asAdmin) await currentAdmin(req);
        const authorize = (state,game) => requireRule(['lobby','active','paused'].includes(state.status) && state.mode !== 'sandbox'
            && (asAdmin || String(game.creator_id) === user && participant(state,user)), 'Admission controls are unavailable.',404);
        if (req.method === 'GET') {
            const game = await transition(id,{authorize});
            const state = game.bop;
            return res.json({ revision:state.revision, hotjoin:opening.management(state),
                admission:state.status === 'lobby' ? state.admission || {policy:'invitation',pending:[],blocked:[]} : undefined,
                roster:(state.status === 'lobby' ? state.players : []).filter(player=>player.user && player.user!==String(game.creator_id))
                    .map(player=>({user:player.user,name:player.name})) });
        }
        const { revision,action,version } = req.body;
        if (['hotjoinToggle','hotjoinApprove','hotjoinDeny'].includes(action)) {
            requireRule(Number.isSafeInteger(revision) && revision >= 0 && Number.isSafeInteger(version) && version >= 0,
                'Refresh the admission controls before trying again.',409);
            const reason = action === 'hotjoinToggle' ? 'Late entry policy changed' : 'Late entry request reviewed';
            requireRule(await take('hotjoin-manage',user,90,3600000), 'Too many late-entry changes. Try again later.',429);
            const update = async () => {
                if (asAdmin) await currentAdmin(req);
                const game = await transition(id,{authorize,revision,openingWrite:true,apply:(state,now)=>{
                    requireRule((state.hotjoin?.version ?? 0) === version, 'Admission changed. Refresh before trying again.',409);
                    return opening.manage(state,req.body,now);
                }});
                return {value:{ revision:game.bop.revision, version:game.bop.hotjoin?.version ?? 0 }};
            };
            return res.json(await operator(req,{action:'game:'+action,subject:id,reason,revision},update));
        }
        const reason = action==='accept'  ? 'Lobby admission approved' : confirmed(req.body);
        requireRule(Number.isSafeInteger(revision) && revision>=0,'A current revision is required.',409);
        const apply = async () => {
            if (asAdmin) await currentAdmin(req);
            const updated = await transition(id,{authorize,revision,actor:user,action:'admission:'+action,
                apply:(state,now,game)=>{
                    const event = admission.administer(state,req.body,game);
                    return { ...event,details:{...event.details,reason} };
                }});
            return {value:updated.bop.revision};
        };
        const value = asAdmin ? await operator(req,{action:'game:admission',subject:id,reason,revision},apply) : (await apply()).value;
        res.json({revision:value});
    });
}

const edit = guarded(async (req, res) => {
    await currentAdmin(req);
    const user = String(req.user.id);
    const id = gameId(req);
    const { action:name, revision, gameName } = req.body;
    requireRule(typeof name === 'string' && /^[a-zA-Z]{1,30}$/.test(name), 'Choose an admin action.');
    requireRule(Number.isSafeInteger(revision) && revision >= 0, 'A current revision is required.',409);
    const routine = {start:'Campaign started',pause:'Campaign clock suspended',resume:'Campaign clock resumed'};
    const reason = Object.hasOwn(routine,name) ? routine[name] : confirmed(req.body);
    const game = await operator(req,{action:'game:'+name,subject:id,reason,revision},async()=>{
        await currentAdmin(req);
        let details;
        const updated = await transition(id,{ actor:user,action:name,revision,apply:(state,now,document) => {
            requireRule(!['terminate','reset'].includes(name) || gameName === document.name, 'Enter the exact game name to confirm this action.');
            if (name === 'start') {
                const positions = start(state,now);
                details = { old:'lobby',new:'active',positions,staging:stageDemonstration(state,now),reason };
                return { details,public:{} };
            }
            if (name === 'setup') {
                const event = lobbySettings(state,req.body.setup);
                details = event && { ...event.details, reason };
                return event && { ...event,details };
            }
            if (name === 'reset') {
                const event = sandboxControl(state,req.body,now);
                details = event.details;
                return event;
            }
            const event = adminCommand(state,req.body,now,true);
            details = event.details;
            return event;
        }});
        return { value:updated, journal:{ revision:updated.bop.revision, round:updated.bop.roundNumber,
            ...(details ? { changed:Object.keys(details).filter(key=>key!=='reason'),
                ...(['settings','adjust','correction','terminate','restoreActor'].includes(name)
                    ? {before:details.old,after:details.new} : {}) } : {}) } };
    });
    res.json({ revision:game.bop.revision });
});

const history = guarded(async (req, res) => {
    const managed = await getManaged(req);
    const { bop } = managed;
    await operator(req,{ action:'game:history',subject:String(managed._id),revision:bop.revision },async()=>{});
    res.set('Cache-Control', 'no-store');
    if (req.query.format !== 'csv') return res.attachment('game-audit.json').json(bop.audit);
    // Prefix potentially formula-like text for spreadsheet-safe manual export.
    const csv = value => {
        let text = String(value ?? '');
        if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
        return '"' + text.replace(/"/g, '""') + '"';
    };
    const rows = bop.audit.map(entry => [
        entry.version, entry.round, new Date(entry.timestamp).toISOString(), entry.actor,
        entry.action, JSON.stringify(entry.details)
    ].map(csv).join(','));
    return res.attachment('game-audit.csv').send(['version,round,timestamp,actor,action,details', ...rows].join('\r\n'));
});

async function remove(req, res) {
    const id = gameId(req);
    const user = String(req.user.id);
    if (req.user.admin && req.body.administration === true) {
        await currentAdmin(req);
        const reason = confirmed(req.body);
        const game = await Game.findById(id).select('name ruleset').lean();
        requireRule(game?.ruleset === VERSION && req.body.gameName === game.name, 'Enter the exact game name to confirm deletion.');
        await operator(req,{action:'game:delete',subject:id,reason,revision:req.body.revision},async()=>{
            await currentAdmin(req);
            await removeGame(id,user,true,req.body,true);
        });
    } else await removeGame(id,user,false,req.body);
    res.sendStatus(204);
}

const portrait = guarded(async (req, res) => {
    const game = await Game.findOne({ _id: gameId(req), ruleset: VERSION }).select('creator_id bop.mode bop.players bop.observers').lean();
    const user = String(req.user.id);
    if (!game || (!participant(game.bop,user) && req.user.admin!==true && !canControl(req,game.bop,game))) {
        return res.sendStatus(404);
    }
    const target = game.bop.players.find(player => player.id === req.params.playerId);
    if (!target?.user) return res.sendStatus(404);
    const account = await User.findById(target.user).select('+portrait');
    if (!account?.portrait?.raster || req.query.v !== undefined && req.query.v !== account.portrait.id) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff').type('webp').send(Buffer.from(account.portrait.raster));
});

const observerLobbyData = guarded(async (req,res) => {
    const game = await getManaged(req);
    res.json(await managedRoster(game));
});

function councilActor(req, state, sandbox) {
    if (!sandbox) return participant(state, String(req.user.id));
    const actor = state.players.find(player => player.id === (req.method === 'GET' ? req.query.actor : req.body.actor));
    requireRule(actor?.fictional === true && actor.user === null, 'Choose a fictional actor for council testing.', 403);
    return actor;
}

function councilEndpoint(sandbox) {
    return guarded(async (req,res) => {
        const user = String(req.user.id);
        const authorize = sandbox ? controllerOnly(req) : playerOnly(user);
        const writing = req.method === 'POST';
        const action = writing ? req.body.action : undefined;
        if (writing) {
            requireRule(Number.isSafeInteger(req.body.revision) && req.body.revision >= 0, 'Review the current council state.', 409);
            requireRule(sandbox || !Object.hasOwn(req.body,'actor'), 'Council commands use the signed-in participant.', 403);
        }
        const game = await transition(gameId(req), { authorize, actor:user, action:'council:' + action,
            revision:writing ? req.body.revision : undefined, privateWrite:council.privateActions.has(action),
            apply:writing ? state => {
                const input = action==='proposal' ? {...req.body,argument:undefined,
                    title:Object.hasOwn(councilBills,req.body.bill) ? councilBills[req.body.bill].name : ''} : req.body;
                return council.operate(state,councilActor(req,state,sandbox),input);
            } : undefined });
        const actor = councilActor(req,game.bop,sandbox);
        res.json({ revision:game.bop.revision, council:council.view(game.bop,actor) });
    });
}

const readNotifications = guarded(async (req, res) => {
    const id = gameId(req);
    const user = String(req.user.id);
    const { id: noticeId, all = false } = req.body;
    requireRule(typeof noticeId === 'string' && OBJECT_ID_PATTERN.test(noticeId) && typeof all === 'boolean',
        'Choose a notification to mark read.');
    for (let attempt = 0; attempt < 6; attempt++) {
        const game = await Game.findOne({ _id: id, ruleset: VERSION, 'bop.players.user': user })
            .select('bop.players.user bop.players.id bop.inbox bopReads').lean();
        const self = game && participant(game.bop, user);
        requireRule(self, 'Game unavailable.', 404);
        const entries = game.bop.inbox?.[self.id] || [];
        const entry = entries.find(item => item.id === noticeId);
        requireRule(entry, 'Notification unavailable. Refresh the list.', 409);
        const path = 'bopReads.' + self.id;
        const previous = game.bopReads?.[self.id];
        const through = all ? Math.max(previous?.through ?? 0, entry.version) : previous?.through ?? 0;
        const ids = new Set(previous?.ids ?? []);
        if (!all) ids.add(entry.id);
        else for (const item of entries.slice(0,entries.indexOf(entry)+1)) if (item.privateOnly) ids.add(item.id);
        const next = { version: (previous?.version ?? 0) + 1, through,
            ids: entries.filter(item => (item.privateOnly || item.version > through) && ids.has(item.id)).map(item => item.id) };
        const result = await Game.updateOne({ _id: id, deletion: { $exists: false }, 'bop.players.user': user,
            [path + '.version']: previous?.version ?? { $exists: false } }, { $set: { [path]: next } });
        if (result.modifiedCount) return res.json(notificationView(game.bop, { [self.id]: next }, self.id));
    }
    throw new GameError('The inbox changed. Refresh and try again.', 409);
});

module.exports = { timingEndpoint, admissionEndpoint, premoveEndpoint, joinLate, canControl, councilEndpoint, readNotifications, observerLobbyData, formConfig, playPage, setup, sandboxRead, sandboxAction, sandboxEdit, portrait, guarded, authenticate, gameId, create, read, joinBop, startBop, action, enroll, adminPage, edit, history, remove, getObserved };
