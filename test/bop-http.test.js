const http = require('http');
const express = require('express');
const session = require('express-session');
const passport = require('passport');
const mongoose = require('mongoose');
const DBHandler = require('./db_handler');
const Game = require('../models/GameModel');
const Player = require('../models/PlayerModel');
const { createUser } = require('../controllers/AuthController');
const { newState, join, start } = require('../libs/bop/lifecycle');
const { VERSION } = require('../libs/bop/store');

DBHandler.setup();

let server;

beforeAll(async () => {
    const app = express();
    app.set('view engine', 'ejs');
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    app.use(session({ secret: 'isolated-jest', resave: false, saveUninitialized: false }));
    require('../config/passport');
    app.use(passport.initialize(), passport.session(), require('../middlewares/csrf'));
    require('../routes')(app);
    app.use((error, req, res, next) => res.sendStatus(500));
    server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
});

function client() {
    const cookies = new Map();
    let token;
    return async (path, method = 'GET', data, useToken = true) => {
        const body = data === undefined ? '' : JSON.stringify(data);
        const headers = { Cookie: [...cookies].map(([name, value]) => name + '=' + value).join('; ') };
        if (body) {
            headers['Content-Type'] = 'application/json';
            headers['Content-Length'] = Buffer.byteLength(body);
        }
        if (useToken && token) headers['X-CSRF-Token'] = token;
        return new Promise((resolve, reject) => {
            const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers }, response => {
                for (const cookie of response.headers['set-cookie'] || []) {
                    const value = cookie.split(';')[0];
                    const equal = value.indexOf('=');
                    cookies.set(value.slice(0, equal), value.slice(equal + 1));
                }
                let text = '';
                response.setEncoding('utf8');
                response.on('data', chunk => { text += chunk; });
                response.on('end', () => {
                    const meta = text.match(/<meta name="csrf-token" content="([a-f0-9]{64})">/);
                    if (meta) token = meta[1];
                    resolve({ status: response.statusCode, location: response.headers.location, text, json: () => JSON.parse(text) });
                });
            });
            request.on('error', reject);
            request.end(body);
        });
    };
}

async function signIn(browser, email, invitation) {
    expect((await browser('/login' + (invitation ? '?game=' + invitation : ''))).status).toBe(200);
    const login = await browser('/auth/login', 'POST', { email, password: 'integration-test-password', game: invitation });
    expect(login).toMatchObject({ status: 302, location: invitation ? '/join?game=' + invitation : '/' });
    expect((await browser(login.location)).status).toBe(200);
}

test('ordinary game, lobby, history and legacy routes enforce permissions and redact private state', async () => {
    const [alice, bob, admin, other] = await Promise.all([
        createUser('alice@example.test', 'integration-test-password'),
        createUser('bob@example.test', 'integration-test-password'),
        createUser('observer@example.test', 'integration-test-password', true),
        createUser('other@example.test', 'integration-test-password')
    ]);
    const a = client();
    const b = client();
    const observer = client();
    const outsider = client();
    const anonymous = client();
    await Promise.all([signIn(a, alice.email), signIn(observer, admin.email), signIn(outsider, other.email)]);

    const created = await a('/game', 'POST', { name: 'Privacy fixture', displayName: 'Alice',
        creator_id: other.id, observer: false, password: 'MUST_NOT_LEAK', ruleset: 'legacy', hasStarted: true });
    expect(created.status).toBe(302);
    const id = created.location.split('=').at(-1);
    const endpoint = '/game/' + id;
    const adminUrl = '/admin/games/' + id;
    let game = await Game.findById(id).lean();
    expect(game).toMatchObject({ ruleset: VERSION, hasStarted: false });
    expect(String(game.creator_id)).toBe(alice.id);
    expect(game.password).toBeUndefined();
    expect((await b('/join?game=' + game.inviteCode)).location).toBe('/login?game=' + game.inviteCode);
    await signIn(b, bob.email, game.inviteCode);
    expect((await b('/game/player', 'POST', { gameId: game.inviteCode.toLowerCase(), displayName: 'Bob' })).location).toBe(created.location);
    expect((await outsider(endpoint)).status).toBe(404);
    expect((await anonymous(endpoint)).status).toBe(401);
    expect((await b(endpoint + '/start', 'PATCH')).status).toBe(403);
    expect((await a(endpoint + '/start', 'PATCH', {}, false)).status).toBe(403);
    expect((await observer(adminUrl)).status).toBe(403);
    expect((await observer(adminUrl + '/observe', 'POST')).status).toBe(302);
    expect((await observer(endpoint)).status).toBe(404);
    expect((await a(adminUrl + '/history')).status).toBe(403);
    const currentLobby = (await a(endpoint)).json();
    expect((await a(endpoint + '/start', 'PATCH', {revision:currentLobby.revision})).status).toBe(204);
    expect((await a(endpoint + '/start', 'PATCH')).status).toBe(409);

    game = await Game.findById(id).lean();
    const alicePlayer = game.bop.players.find(player => player.user === alice.id);
    const bobPlayer = game.bop.players.find(player => player.user === bob.id);
    const enemyPrivateFields = ['user', 'user_id', 'hp', 'ap', 'wood', 'metal', 'range', 'effectiveRange', 'sight', 'vote'];
    const privateState = {
        'bop.players.0.position': { x: 0, y: 0 }, 'bop.players.1.position': { x: 1, y: 0 },
        'bop.players.0.ap': 7, 'bop.players.1.ap': 1337, 'bop.players.1.metal': 4937,
        'bop.forts': [{ x: 16, y: 16, durability: 1 }]
    };
    await Game.updateOne({ _id: id }, { $set: privateState });
    const ownGame = await a(endpoint);
    const enemy = ownGame.json().players.find(player => player._id === bobPlayer.id);
    enemyPrivateFields.forEach(field => expect(enemy).not.toHaveProperty(field));
    expect(ownGame.json().forts).toEqual([]);
    expect((await a(endpoint + '/players')).json().find(player => player._id === bobPlayer.id)).toEqual(enemy);
    expect((await a(endpoint + '/player')).json()).toMatchObject({ _id: alicePlayer.id, ap: 7 });
    expect((await a('/play?game=' + id)).text).not.toContain('4937');
    expect((await observer(adminUrl)).text).toContain('4937');

    const separate = newState({ creator: other.id, name: 'Other', map: undefined });
    join(separate, String(mongoose.Types.ObjectId()), 'Filler');
    start(separate, Date.now());
    const foreign = await Game.createWithInviteCode({ name: 'Other game', creator_id: other.id, ruleset: VERSION,
        hasStarted: true, size: { width: 17, height: 17 }, bop: separate });
    expect((await a('/game/' + foreign.id + '/action', 'POST', { action: 'heal' })).status).toBe(404);
    expect((await a(endpoint + '/action', 'POST', { action: 'attack', target: separate.players[0].id, amount: 1 })).status).toBe(400);
    expect((await a(endpoint + '/action', 'POST', { action: 'transfer', target: bobPlayer.id, resource: 'ap', amount: -1 })).status).toBe(400);
    expect((await a(endpoint + '/action', 'POST', { action: 'transfer', target: bobPlayer.id, resource: 'ap', amount: 2 })).status).toBe(200);
    const log = (await a(endpoint)).json().publicLog;
    expect(log).toEqual([expect.objectContaining({ action: 'transfer', target: bobPlayer.id })]);
    expect(log[0]).not.toHaveProperty('amount');
    expect((await observer(adminUrl + '/history')).json().filter(event => event.action === 'transfer')).toHaveLength(1);

    const adminParticipantGame = await observer('/game', 'POST', { name: 'Participating administrator', displayName: 'Observer account' });
    const participantId = adminParticipantGame.location.split('=').at(-1);
    expect((await observer('/admin/games/' + participantId + '/observe', 'POST')).status).toBe(403);
    expect((await observer('/admin/games/' + participantId + '/history')).status).toBe(403);
    expect((await observer('/admin/games/' + participantId + '/control', 'POST', { action: 'pause', reason: 'Attempt' })).status).toBe(403);
    const participantLobby = await Game.findById(participantId).lean();
    await a('/game/player', 'POST', { gameId: participantLobby.inviteCode, displayName: 'Guest' });
    expect((await observer('/game/' + participantId, 'DELETE', { confirm: true, reason: 'Attempt', revision: 1 })).status).toBe(403);

    const legacy = await Game.create({ name: 'Legacy', creator_id: alice.id, size: { width: 10, height: 10 }, password: 'private-legacy-password' });
    await Player.create([
        { name: 'Legacy Alice', user_id: alice.id, game_id: legacy.id },
        { name: 'Legacy Bob', user_id: bob.id, game_id: legacy.id, health: 12, range: 9, actions: 9 }
    ]);
    const legacyView = await a('/game/' + legacy.id);
    expect(legacyView.json().players.find(player => player.name === 'Legacy Bob')).toEqual(expect.objectContaining({ alive: true }));
    expect(legacyView.json().players.find(player => player.name === 'Legacy Bob')).not.toHaveProperty('health');
    expect(legacyView.text).not.toContain('private-legacy-password');
    expect((await outsider('/game/' + legacy.id + '/players')).status).toBe(404);
});

test('saved plans are isolated, revision checked, and available only to owner and enrolled observer', async () => {
    const planner = require('../public/js/game-engine/bop-planner');
    const BopPlan = require('../models/BopPlan');
    const [alice, bob, admin, outsider] = await Promise.all([
        createUser('planner@example.test','integration-test-password'),
        createUser('target@example.test','integration-test-password'),
        createUser('reader@example.test','integration-test-password',true),
        createUser('unenrolled@example.test','integration-test-password',true)
    ]);
    const a = client(), b = client(), observer = client(), other = client();
    await Promise.all([signIn(a,alice.email),signIn(b,bob.email),signIn(observer,admin.email),signIn(other,outsider.email)]);
    const state = newState({ creator: alice.id, name:'Alice' });
    join(state,bob.id,'Bob');
    start(state,Date.now());
    state.observers.push(admin.id);
    const game = await Game.createWithInviteCode({ ruleset:VERSION, name:'Planning', creator_id:alice.id, hasStarted:true,
        size: { width:17, height:17 }, bop:state });
    const uri = '/game/' + game.id;
    const archive = '/admin/games/' + game.id + '/plans';
    const initial = (await a(uri)).json();
    const baseline = planner.baseline(initial);
    const target = baseline.players.find(player => player._id !== baseline.self);
    const commands = [{type:'estimate',actor:target._id,field:'ap',value:{kind:'interval',min:6,max:10}}, {type:'advance'}];
    const data = { schemaVersion:2, name:'Parent', notes:'<span>Private notes</span>', baseline, commands, parent:null };
    expect((await a(uri+'/plans','POST',data,false)).status).toBe(403);
    expect((await a(uri+'/plans','POST',{...data, commands:[{...commands[0],value:{kind:'interval',min:9,max:2}}]})).status).toBe(400);
    const saved = await a(uri+'/plans','POST',data);
    expect(saved.status).toBe(201);
    const parent = saved.json();
    const url = uri+'/plans/'+parent.id;
    const observerUrl = archive+'/'+parent.id;
    expect((await b(url)).status).toBe(404);
    expect((await other(archive)).status).toBe(403);
    expect((await observer(uri+'/plans')).status).toBe(404);
    expect((await observer(observerUrl+'?format=json')).json().commands).toEqual(commands);
    expect((await observer(observerUrl)).text).toContain('Saved participant estimates');
    expect((await observer(observerUrl,'PUT',{})).status).toBe(404);
    const changed = await a(url,'PUT',{...data,name:'Renamed',revision:1});
    expect(changed.status).toBe(200);
    expect((await a(url,'PUT',{...data,name:'Stale',revision:1})).status).toBe(409);

    const branchData = { ...data, name:'Fork', commands:commands.slice(0,1), parent:{
        id:parent.id, name:parent.name, checkpoint:1, round:baseline.round
    } };
    const fork = (await a(uri+'/plans','POST',branchData)).json();
    expect(fork.parent.id).toBe(parent.id);
    expect(fork.round).toBe(baseline.round);
    expect((await a(url)).json().round).toBe(baseline.round + 1);
    await Game.updateOne({_id:game.id},{$set:{'bop.status':'finished','bop.nextRoundAt':null}});
    expect((await a(url)).json().commands).toEqual(commands);
    expect((await a(url,'DELETE',{revision:2})).status).toBe(204);
    expect((await a(uri+'/plans/'+fork.id)).json().parent.name).toBe('Parent');
    expect((await observer(archive)).json()).toHaveLength(1);
    expect((await Game.findById(game.id).lean()).bop.players).toEqual(state.players);
    await BopPlan.deleteMany({ game:game.id });
});

test('Task 004 scopes lobby edits, timed advances and authoritative sandbox controls', async () => {
    const [host, guest, admin] = await Promise.all([
        createUser('task4host@example.test','integration-test-password'),
        createUser('task4guest@example.test','integration-test-password'),
        createUser('task4admin@example.test','integration-test-password',true)
    ]);
    const owner=client(), invited=client(), observer=client();
    await Promise.all([signIn(owner,host.email),signIn(invited,guest.email),signIn(observer,admin.email)]);
    const gameFor=async (session,input)=>{
        const result=await session('/game','POST',input);
        expect(result.status).toBe(302);
        const id=result.location.split(/[=/]/).at(-1);
        return { id,base:'/game/'+id, data:await Game.findById(id).lean() };
    };
    const standard=await gameFor(owner,{name:'Standard'});
    const quick=await gameFor(owner,{name:'Quick',mode:'custom',duration:{value:1,unit:'minutes'}});
    expect(standard.data.bop.settings.roundInterval).toBe(1440);
    expect(quick.data.bop.settings.roundInterval).toBe(1);
    expect((await invited(standard.base+'/setup','PATCH',{revision:0,customize:true,settings:{apIncome:2}})).status).toBe(403);
    expect((await owner(standard.base+'/setup','PATCH',{revision:0,settings:{apIncome:2}})).status).toBe(400);
    expect((await invited('/game/player','POST',{gameId:standard.data.inviteCode})).status).toBe(302);
    expect((await invited(standard.base+'/setup','PATCH',{revision:1,customize:true})).status).toBe(403);
    const observed='/admin/games/'+standard.id;
    expect((await observer(observed+'/observe','POST',{})).status).toBe(302);
    expect((await observer(observed)).text).toContain('Game setup');
    const l=(await owner(standard.base)).json();
    expect((await observer(standard.base+'/setup','PATCH',{revision:l.revision,customize:true,duration:{value:24,unit:'hours'},settings:{apIncome:2}})).status).toBe(200);
    expect((await owner(standard.base+'/start','PATCH',{revision:l.revision})).status).toBe(409);
    const latest=(await owner(standard.base)).json();
    const simultaneous=await Promise.all([
        owner(standard.base+'/start','PATCH',{revision:latest.revision}),
        observer(standard.base+'/setup','PATCH',{revision:latest.revision,settings:{apIncome:3}})
    ]);
    expect(simultaneous.filter(result=>result.status<300)).toHaveLength(1);
    expect(simultaneous.filter(result=>result.status===409)).toHaveLength(1);
    const afterRace=(await owner(standard.base)).json();
    if(!afterRace.hasStarted)expect((await owner(standard.base+'/start','PATCH',{revision:afterRace.revision})).status).toBe(204);
    const running=(await owner(standard.base)).json();
    expect((await owner(standard.base+'/action','POST',{actor:running.players[0]._id,action:'heal',revision:running.revision})).status).toBe(400);
    expect((await owner(standard.base+'/sandbox')).status).toBe(404);
    expect((await owner(standard.base+'/sandbox/control','POST',{action:'reset',revision:running.revision})).status).toBe(404);
    expect((await owner(standard.base+'/sandbox/control','POST',{action:'grantAp',revision:running.revision, target:running.players[0]._id, amount:5, confirm:true, reason:'Playtest'})).status).toBe(404);
    expect((await owner(observed+'/control','POST',{action:'forceRound',confirm:true,reason:'Test',revision:running.revision})).status).toBe(403);
    const forced=await observer(observed+'/control','POST',{action:'forceRound',confirm:true,reason:'Timing verification',revision:running.revision});
    expect(forced.status).toBe(200);
    const advanced=(await owner(standard.base)).json();
    expect(advanced.roundNumber).toBe(1);
    expect(advanced.publicLog.at(-1).action).toBe('forceRound');
    expect(advanced.publicLog.at(-1)).not.toHaveProperty('reason');

    expect((await owner('/game','POST',{mode:'sandbox',name:'Without warning'})).status).toBe(400);
    const box=await gameFor(owner,{mode:'sandbox',name:'Solo',confirmSandbox:true});
    expect(box.data.bop.players).toHaveLength(4);
    expect(await Player.countDocuments({game_id:box.id})).toBe(0);
    expect((await owner(box.base)).status).toBe(404);
    const setup=(await owner(box.base+'/sandbox')).json();
    expect(setup.controller).toBe(true);
    expect((await invited('/game/player','POST',{gameId:box.data.inviteCode})).location).toContain('error=sandbox');
    expect((await invited('/join?game='+box.data.inviteCode)).text).toContain('controller powers');
    expect((await invited('/game/player','POST',{gameId:box.data.inviteCode,sandboxAcknowledged:true})).status).toBe(302);
    expect((await invited(box.base+'/sandbox')).status).toBe(404);
    expect((await invited(box.base+'/sandbox/action','POST',{action:'heal',actor:setup.players[0]._id})).status).toBe(404);
    const fresh=(await owner(box.base+'/sandbox')).json();
    expect((await owner(box.base+'/start','PATCH',{revision:fresh.revision})).status).toBe(204);
    const started=(await owner(box.base+'/sandbox')).json();
    expect(started.nextRoundAt).toBeNull();
    expect((await owner(box.base,'DELETE',{confirm:true,revision:started.revision})).status).toBe(403);
    const direct={action:'reserves',target:started.players[0]._id,values:{ap:8,wood:9},reason:'Test fixture',confirm:true,revision:started.revision};
    expect((await owner(box.base+'/sandbox/control','POST',direct,false)).status).toBe(403);
    expect((await owner(box.base+'/sandbox/control','POST',{...direct,target:advanced.players[0]._id})).status).toBe(400);
    expect((await owner(box.base+'/sandbox/control','POST',direct)).status).toBe(200);
    expect((await owner(box.base+'/sandbox/control','POST',direct)).status).toBe(409);
    const snapshot=(await owner(box.base+'/sandbox')).json();
    expect(snapshot.players[0]).toMatchObject({ap:8,wood:9});
    const startTile = snapshot.players[0].position;
    const nextTile = [[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dy])=>({x:startTile.x+dx,y:startTile.y+dy}))
        .find(tile=>snapshot.terrainRows[tile.y]?.[tile.x]
            && !snapshot.players.some(player=>player.position.x===tile.x&&player.position.y===tile.y));
    expect(nextTile).toBeDefined();
    const moved = await owner(box.base+'/sandbox/action','POST',{action:'move',actor:snapshot.players[0]._id,path:[nextTile],revision:snapshot.revision});
    expect(moved.status).toBe(200);
    expect(moved.json().players[0].position).toEqual(nextTile);
    const audit = (await Game.findById(box.id).lean()).bop.audit.at(-1);
    expect(audit).toMatchObject({actor:host.id,action:'move',details:{actingId:snapshot.players[0]._id}});
    const redacted=(await invited(box.base)).json();
    expect(redacted.players.find(p=>p._id===snapshot.players[0]._id)).not.toHaveProperty('ap');
    expect(redacted).not.toHaveProperty('interventions');
    const planner = require('../public/js/game-engine/bop-planner');
    const saved = await invited(box.base+'/plans','POST',{name:'Before reset',notes:'',baseline:planner.baseline(redacted),commands:[]});
    expect(saved.status).toBe(201);
    expect((await owner(box.base+'/sandbox/control','POST',{action:'advance',count:2,revision:moved.json().revision,confirm:true,reason:'Test time'})).status).toBe(200);
    const reset=(await owner(box.base+'/sandbox')).json();
    expect(reset.roundNumber).toBe(2);
    const restored=await owner(box.base+'/sandbox/control','POST',{action:'reset',revision:reset.revision,confirm:true,reason:'Repeat'});
    expect(restored.status).toBe(200);
    expect(restored.json()).toMatchObject({epoch:2,roundNumber:0,nextRoundAt:null});
    expect(restored.json().players).toHaveLength(5);
    expect((await invited(box.base+'/plans')).json()[0]).toMatchObject({id:saved.json().id,epoch:1});
    expect((await owner(standard.base)).json().revision).toBe(advanced.revision);
});

test('the authenticated homepage escapes game data, renders administration only for admins and protects sign out', async () => {
    const [participant, admin] = await Promise.all([
        createUser('homepage-member@example.test', 'integration-test-password'),
        createUser('homepage-admin@example.test', 'integration-test-password', true)
    ]);
    const memberPage = client();
    const adminPage = client();
    await Promise.all([signIn(memberPage, participant.email), signIn(adminPage, admin.email)]);
    const name = 'Test </script><em>campaign</em>';
    const bop = newState({ creator: participant.id, name: 'Member' });
    const game = await Game.createWithInviteCode({
        name, creator_id: participant.id, ruleset: VERSION, bop, size: { width: 17, height: 17 }
    });

    const memberHome = (await memberPage('/')).text;
    const data = memberHome.match(/<script type="application\/json" id="my-games-data">([^<]*)<\/script>/);
    expect(data).not.toBeNull();
    expect(JSON.parse(data[1])).toEqual([expect.objectContaining({ name, inviteCode: game.inviteCode })]);
    expect(memberHome).not.toContain('href="/admin"');
    expect(memberHome).toMatch(/<form action="\/auth\/logout" method="post">\s*<input type="hidden" name="_csrf" value="[a-f0-9]{64}">/);
    const adminHome = (await adminPage('/')).text;
    expect(adminHome).toContain('href="/admin"');
    expect(adminHome).not.toContain(game.inviteCode);
    expect((await memberPage('/auth/logout', 'POST', {}, false)).status).toBe(403);
    expect(await memberPage('/auth/logout', 'POST', {})).toMatchObject({ status: 302, location: '/login' });
});


test('personal archives and revision-checked deletion preserve membership and clean up game plans', async () => {
    const password = 'integration-test-password';
    const [host, guest, administrator] = await Promise.all([
        createUser('cleanup-owner@example.test', password),
        createUser('cleanup-guest@example.test', password),
        createUser('cleanup-admin@example.test', password, true)
    ]);
    const owner = client(), other = client(), admin = client();
    await Promise.all([signIn(owner, host.email), signIn(other, guest.email), signIn(admin, administrator.email)]);
    const plans = require('../models/BopPlan');

    async function create(name, mode = 'standard') {
        const response = await owner('/game', 'POST', { name, mode, confirmSandbox: true });
        expect(response.status).toBe(302);
        const id = response.location.split('=').at(-1);
        const game = await Game.findById(id).lean();
        return { id, code: game.inviteCode, path: '/game/' + id };
    }

    const unused = await create('Unused lobby');
    expect((await owner(unused.path, 'DELETE', { confirm: true, revision: 0 }, false)).status).toBe(403);
    expect((await owner(unused.path, 'DELETE', { revision: 0 })).status).toBe(400);
    expect((await other(unused.path, 'DELETE', { confirm: true, revision: 0 })).status).toBe(403);
    expect((await other(unused.path + '/archive', 'PATCH', { archived: true })).status).toBe(404);
    expect((await owner(unused.path, 'DELETE', { confirm: true, revision: 0 })).status).toBe(204);
    expect((await owner('/play?game=' + unused.id)).location).toBe('/join?error=nonexistent');
    expect((await other('/join?game=' + unused.code)).text).toContain('No game was found for this invitation.');
    expect((await other('/game/player', 'POST', { gameId: unused.code })).location).toContain('nonexistent');

    const sandbox = await create('Private sandbox', 'sandbox');
    expect((await owner('/game/user')).json()).toContainEqual(expect.objectContaining({ _id: sandbox.id, deleteKind: 'sandbox' }));
    expect((await owner(sandbox.path + '/start', 'PATCH', { revision: 0 })).status).toBe(204);
    expect((await owner(sandbox.path, 'DELETE', { confirm: true, revision: 0 })).status).toBe(409);
    await plans.create({ game: sandbox.id, owner: host.id, plans: [{ id: 'disposable' }] });
    expect((await owner(sandbox.path, 'DELETE', { confirm: true, revision: 1 })).status).toBe(204);
    expect(await plans.exists({ game: sandbox.id })).toBe(false);

    const shared = await create('Shared timed campaign');
    const raced = await Promise.all([
        other('/game/player', 'POST', { gameId: shared.code, displayName: 'Joining account' }),
        owner(shared.path, 'DELETE', { confirm: true, revision: 0 })
    ]);
    // Either the join commits first and prevents removal, or the delete prevents the join.
    if (raced[1].status === 204) {
        expect(raced[0].location).not.toBe('/play?game=' + shared.id);
    } else {
        expect([403, 409]).toContain(raced[1].status);
        expect(raced[0].location).toBe('/play?game=' + shared.id);
    }

    const active = await create('Shared active game');
    await other('/game/player', 'POST', { gameId: active.code, displayName: 'Guest' });
    expect((await owner(active.path + '/start', 'PATCH', { revision: 1 })).status).toBe(204);
    const before = (await Game.findById(active.id).lean()).bop;
    await plans.create({ game: active.id, owner: host.id, plans: [{ id: 'retained' }] });
    expect((await owner(active.path, 'DELETE', { confirm: true, revision: 2 })).status).toBe(403);
    expect((await owner(active.path + '/archive', 'PATCH', { archived: true }, false)).status).toBe(403);
    expect((await owner(active.path + '/archive', 'PATCH', { archived: true })).status).toBe(204);
    const signedInAgain = client();
    await signIn(signedInAgain, host.email);
    const item = entry => entry._id === active.id;
    expect((await signedInAgain('/game/user')).json().find(item)).toMatchObject({ archived: true, deleteKind: null });
    expect((await other('/game/user')).json().find(item)).toMatchObject({ archived: false });
    expect((await signedInAgain(active.path)).status).toBe(200);
    expect((await Game.findById(active.id).lean()).bop).toEqual(before);
    expect(await plans.exists({ game: active.id })).toBe(true);
    await Game.updateOne({ _id: active.id }, { $set: { 'bop.nextRoundAt': Date.now() - 1000 } });
    await require('../libs/bop/store').reconcileDueGames();
    expect((await Game.findById(active.id).lean()).bop.roundNumber).toBe(1);
    expect((await signedInAgain(active.path + '/archive', 'PATCH', { archived: false })).status).toBe(204);
    expect((await signedInAgain('/game/user')).json().find(item)).toMatchObject({ archived: false });

    expect((await admin(active.path, 'DELETE', { confirm: true, revision: 3, reason: 'Cleanup' })).status).toBe(403);
    expect((await admin('/admin/games/' + active.id + '/observe', 'POST', {})).status).toBe(302);
    expect((await admin(active.path, 'DELETE', { confirm: true, revision: 4 })).status).toBe(400);
    expect((await admin(active.path, 'DELETE', { confirm: true, revision: 3, reason: 'Cleanup' })).status).toBe(409);
    expect((await admin(active.path, 'DELETE', { confirm: true, revision: 4, reason: 'Cleanup' })).status).toBe(204);
    expect((await owner(active.path + '/plans')).status).toBe(404);
    expect(await plans.exists({ game: active.id })).toBe(false);

    const interrupted = await create('Interrupted cleanup');
    await plans.create({ game: interrupted.id, owner: host.id, plans: [{ id: 'leftover' }] });
    await Game.updateOne({ _id: interrupted.id }, { $set: { deletion: { by: host.id } } });
    expect((await signedInAgain('/play?game=' + interrupted.id)).location).toBe('/join?error=nonexistent');
    expect((await signedInAgain('/game/user')).json().some(entry => entry._id === interrupted.id)).toBe(false);
    await require('../libs/bop/game_cleanup').reconcileDeletedGames();
    await require('../libs/bop/game_cleanup').reconcileDeletedGames();
    expect(await Game.exists({ _id: interrupted.id, deletion: { $exists: true } })).toBe(false);
    expect(await plans.exists({ game: interrupted.id })).toBe(false);
});

test('sandbox grants change only the chosen AP reserve and require controller authorization and a revision', async () => {
    const [tester, otherAccount] = await Promise.all([
        createUser('grant-controller@example.test', 'integration-test-password'),
        createUser('grant-outsider@example.test', 'integration-test-password')
    ]);
    const owner = client(), other = client();
    await Promise.all([signIn(owner, tester.email), signIn(other, otherAccount.email)]);
    const created = await owner('/game', 'POST', { name: 'AP exercise', mode: 'sandbox', confirmSandbox: true });
    const id = created.location.split('=').at(-1);
    const game = '/game/' + id;
    const endpoint = game + '/sandbox';
    expect((await owner(game + '/start', 'PATCH', { revision: 0 })).status).toBe(204);
    const before = (await owner(endpoint)).json();
    const actor = before.players[0];
    const body = { action: 'grantAp', target: actor._id, revision: before.revision, amount: 5, confirm: true, reason: 'Playtest' };
    expect((await other(endpoint + '/control', 'POST', body)).status).toBe(404);
    expect((await owner(endpoint + '/control', 'POST', body, false)).status).toBe(403);
    expect((await owner(endpoint + '/control', 'POST', { ...body, amount: 0 })).status).toBe(400);
    const writes = await Promise.all([1, 2].map(() => owner(endpoint + '/control', 'POST', body)));
    expect(writes.map(result => result.status).sort()).toEqual([200, 409]);
    const after = (await owner(endpoint)).json();
    expect(after.players[0]).toEqual({ ...actor, ap: actor.ap + 5 });
    expect(after.players.slice(1)).toEqual(before.players.slice(1));
    const event = (await Game.findById(id).lean()).bop.audit.at(-1);
    expect(event).toMatchObject({ actor: tester.id, action: 'sandbox:grantAp', details: { actorId: actor._id, amount: 5 } });
});
