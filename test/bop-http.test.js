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
        const form = data instanceof URLSearchParams;
        if (form && useToken && token) data.set('_csrf', token);
        const binary = Buffer.isBuffer(data);
        const body = data === undefined ? '' : binary ? data : form ? data.toString() : JSON.stringify(data);
        const headers = { Cookie: [...cookies].map(([name, value]) => name + '=' + value).join('; ') };
        if (body) {
            headers['Content-Type'] = binary ? 'image/png' : form ? 'application/x-www-form-urlencoded' : 'application/json';
            headers['Content-Length'] = Buffer.byteLength(body);
        }
        if (!form && useToken && token) headers['X-CSRF-Token'] = token;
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
                    resolve({ status: response.statusCode, location: response.headers.location, headers:response.headers, text, json: () => JSON.parse(text) });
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
    expect((await observer(adminUrl)).status).toBe(200);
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
    const revision = (await a(endpoint)).json().revision;
    expect((await a(endpoint + '/action', 'POST', {action:'heal'})).status).toBe(409);
    expect((await a(endpoint + '/action', 'POST', { revision, action: 'attack', target: separate.players[0].id, amount: 1 })).status).toBe(400);
    expect((await a(endpoint + '/action', 'POST', { revision, action: 'transfer', target: bobPlayer.id, resource: 'ap', amount: -1 })).status).toBe(400);
    expect((await a(endpoint + '/action', 'POST', { revision, action: 'transfer', target: bobPlayer.id, resource: 'ap', amount: 2 })).status).toBe(200);
    const log = (await a(endpoint)).json().publicLog;
    expect(log).toEqual([]);
    expect((await a(endpoint)).json().activity[0]).toMatchObject({ action: 'transfer', other: bobPlayer.id, amounts: { ap: 2 } });
    expect((await observer(adminUrl + '/history')).json().filter(event => event.action === 'transfer')).toHaveLength(1);

    const adminParticipantGame = await observer('/game', 'POST', { name: 'Participating administrator', displayName: 'Observer account' });
    const participantId = adminParticipantGame.location.split('=').at(-1);
    expect((await observer('/admin/games/' + participantId + '/observe', 'POST')).status).toBe(403);
    expect((await observer('/admin/games/' + participantId + '/history')).status).toBe(200);
    expect((await observer('/admin/games/' + participantId + '/control', 'POST', { action: 'pause', reason: 'Attempt' })).status).toBe(409);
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
    expect((await observer(standard.base+'/setup','PATCH',{revision:l.revision,customize:true})).status).toBe(403);
    expect((await observer(observed+'/control','POST',{action:'setup',revision:l.revision,reason:'Observer settings',confirm:true,
        setup:{customize:true,duration:{value:24,unit:'hours'},settings:{apIncome:2}}})).status).toBe(200);
    expect((await owner(standard.base+'/start','PATCH',{revision:l.revision})).status).toBe(409);
    const latest=(await owner(standard.base)).json();
    const simultaneous=await Promise.all([
        owner(standard.base+'/start','PATCH',{revision:latest.revision}),
        observer(observed+'/control','POST',{action:'setup',revision:latest.revision,reason:'Observer settings',
            confirm:true,setup:{settings:{apIncome:3}}})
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
    expect(await plans.exists({ game: sandbox.id })).toBeNull();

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
    expect(await plans.exists({ game: active.id })).not.toBeNull();
    await Game.updateOne({ _id: active.id }, { $set: { 'bop.nextRoundAt': Date.now() - 1000 } });
    await require('../libs/bop/store').reconcileDueGames();
    expect((await Game.findById(active.id).lean()).bop.roundNumber).toBe(1);
    expect((await signedInAgain(active.path + '/archive', 'PATCH', { archived: false })).status).toBe(204);
    expect((await signedInAgain('/game/user')).json().find(item)).toMatchObject({ archived: false });

    expect((await admin(active.path, 'DELETE', { confirm: true, revision: 3, reason: 'Cleanup' })).status).toBe(403);
    expect((await admin('/admin/games/' + active.id + '/observe', 'POST', {})).status).toBe(302);
    expect((await admin(active.path,'DELETE',{ confirm:true,revision:4,reason:'Cleanup' })).status).toBe(403);
    const adminDelete={administration:true,confirm:true,gameName:(await owner(active.path)).json().name,reason:'Cleanup'};
    expect((await admin(active.path,'DELETE',{...adminDelete,reason:'',revision:4})).status).toBe(400);
    expect((await admin(active.path,'DELETE',{...adminDelete,revision:3})).status).toBe(409);
    expect((await admin(active.path,'DELETE',{...adminDelete,revision:4})).status).toBe(204);
    expect((await owner(active.path + '/plans')).status).toBe(404);
    expect(await plans.exists({ game: active.id })).toBeNull();

    const interrupted = await create('Interrupted cleanup');
    await plans.create({ game: interrupted.id, owner: host.id, plans: [{ id: 'leftover' }] });
    await Game.updateOne({ _id: interrupted.id }, { $set: { deletion: { by: host.id } } });
    expect((await signedInAgain('/play?game=' + interrupted.id)).location).toBe('/join?error=nonexistent');
    expect((await signedInAgain('/game/user')).json().some(entry => entry._id === interrupted.id)).toBe(false);
    await require('../libs/bop/game_cleanup').reconcileDeletedGames();
    await require('../libs/bop/game_cleanup').reconcileDeletedGames();
    expect(await Game.exists({ _id: interrupted.id, deletion: { $exists: true } })).toBeNull();
    expect(await plans.exists({ game: interrupted.id })).toBeNull();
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

test('private combat, private transfers, read state and protected recovery work for three accounts', async () => {
    const password = 'integration-test-password';
    const [alice, bob, carol, observer] = await Promise.all(['a', 'b', 'c', 'observer'].map(name =>
        createUser('task005-' + name + '@example.test', password, name === 'observer')));
    const [a, b, c, admin] = [client(), client(), client(), client()];
    await Promise.all([[a, alice], [b, bob], [c, carol], [admin, observer]].map(([request, user]) => signIn(request, user.email)));
    const state = newState({ creator: alice.id, name: 'Alice', mode: 'custom',
        settings: { startingAp: 20, startingWood: 3, startingMetal: 3 },
        map: { width: 6, height: 6, terrainRows: Array(6).fill('......') } });
    join(state, bob.id, 'Bob');
    join(state, carol.id, 'Carol');
    start(state, Date.now());
    const [aa, bb, cc] = state.players;
    aa.position = { x: 0, y: 0 };
    bb.position = { x: 2, y: 0 };
    cc.position = { x: 5, y: 5 };
    state.forts = [{ x: 2, y: 0, durability: 1 }];
    state.observers = [observer.id];
    // Older records have public announcements; only the authorized private view may retain the relationship.
    state.audit.push({ version: 0, round: 0, timestamp: 1234567, actor: alice.id, action: 'attack',
        details: { target: bb.id, hpLost: 1 }, public: { target: bb.id, defeated: false } },
    { version: 0, round: 0, timestamp: 1234568, actor: alice.id, action: 'transferBundle',
        details: { target: bb.id, amounts: { ap: 1 } }, public: { target: bb.id } });
    const game = await Game.createWithInviteCode({ name: 'Private combat drill', creator_id: alice.id, ruleset: VERSION,
        size: { width: 6, height: 6 }, hasStarted: true, startedAt: new Date(state.startedAt), bop: state });
    const endpoint = '/game/' + game.id;
    const observerUrl = '/admin/games/' + game.id;
    const attack = (revision, amount) => a(endpoint + '/action', 'POST', { action: 'attack', target: bb.id, revision, amount });
    expect((await attack(0, 2)).status).toBe(200);
    expect((await a(endpoint + '/action', 'POST', { action: 'transfer', target: bb.id, revision: 1, resource: 'ap', amount: 1 })).status).toBe(200);
    const transfer = { action: 'transferBundle', target: bb.id, revision: 2, amounts: { ap: 2, wood: 1, metal: 1 } };
    expect((await Promise.all([a(endpoint + '/action', 'POST', transfer), a(endpoint + '/action', 'POST', transfer)]))
        .map(result => result.status).sort()).toEqual([200, 409]);
    expect((await attack(3, 2)).status).toBe(200);
    const viewA = (await a(endpoint)).json(), viewB = (await b(endpoint)).json(), viewC = (await c(endpoint)).json();
    expect(viewA.activity.filter(item => item.action === 'attack')).toContainEqual(expect.objectContaining({ other: bb.id, damageInflicted: 2, defeated: true }));
    expect(viewB.notifications).toEqual([
        expect.objectContaining({ action: 'attack', other: aa.id, damage: 2, defeated: true, unread: true }),
        expect.objectContaining({ action: 'transfer', other: aa.id, amounts: { ap: 2, wood: 1, metal: 1 } }),
        expect.objectContaining({ action: 'transfer', other: aa.id, amounts: { ap: 1 } }),
        expect.objectContaining({ action: 'attack', other: aa.id, damage: 1, absorbed: 1 })
    ]);
    expect(viewC.publicLog).toEqual([]);
    expect(viewC.activity).toEqual([]);
    expect(viewC.notifications).toEqual([]);
    expect(viewC.players.find(item => item._id === bb.id)).toMatchObject({ alive: false, position: bb.position });
    expect(viewC.players.find(item => item._id === aa.id)).not.toHaveProperty('ap');
    const rendered = (await c('/play?game=' + game.id)).text;
    expect(rendered).not.toContain('1234567');
    expect(rendered).not.toContain('"action":"attack"');
    const initial = require('../public/js/game-engine/bop-planner').baseline(viewC);
    expect(initial.events).toEqual([]);
    expect(initial.players.find(item => item._id === aa.id).stats.ap.kind).toBe('unknown');
    expect((await admin(observerUrl + '/history')).json().map(item => item.action)).toEqual([
        'attack', 'transferBundle', 'attack', 'transfer', 'transferBundle', 'attack'
    ]);

    const notice = viewB.notifications[0];
    expect((await c(endpoint + '/notifications', 'PATCH', { id: notice.id })).status).toBe(409);
    expect((await b(endpoint + '/notifications', 'PATCH', { id: notice.id }, false)).status).toBe(403);
    expect((await b(endpoint + '/notifications', 'PATCH', { id: notice.id })).json()[0].unread).toBe(false);
    const reconnected = client();
    await signIn(reconnected, bob.email);
    expect((await reconnected('/game/user')).json().find(item => item._id === game.id).unread).toBe(3);
    expect((await reconnected(endpoint)).json().revision).toBe(4);
    expect((await c('/game/user')).json().find(item => item._id === game.id).unread).toBe(0);

    const plan = await c(endpoint + '/plans', 'POST', { name: 'Saved recovery baseline', notes: '',
        baseline: initial, commands: [] });
    expect(plan.status).toBe(201);
    const previousKey = process.env.BOP_BACKUP_KEY;
    process.env.BOP_BACKUP_KEY = 'disposable-test-backup-key';
    try {
        expect((await a(endpoint + '/backup')).status).toBe(403);
        expect((await c(observerUrl + '/backup')).status).toBe(403);
        const downloaded = await admin(observerUrl + '/backup');
        expect(downloaded.status).toBe(200);
        const backup = downloaded.json();
        expect(backup.payload).toMatchObject({ schemaVersion: 1, sourceRevision: 4, sourceId: game.id });
        expect(downloaded.text).not.toContain('disposable-test-backup-key');
        expect(downloaded.text).not.toContain('"hash"');
        expect((await c('/backup/recover', 'POST', { backup })).status).toBe(403);
        const tampered = JSON.parse(downloaded.text);
        tampered.payload.state.players[0].ap = 999;
        expect((await admin('/backup/recover', 'POST', { backup: tampered })).status).toBe(400);
        expect((await admin('/backup/recover', 'POST', { backup }, false)).status).toBe(403);
        const preview = (await admin('/backup/recover', 'POST', { backup })).json();
        expect(preview).toMatchObject({ revision: 4, recoverAs: 'paused', plans: 1 });
        const restored = await admin('/backup/recover', 'POST', { backup,confirm:true,sourceRevision:4,reason:'Recovery fixture' });
        expect(restored.status).toBe(201);
        const recoveredUrl = restored.json().url;
        const recoveredId = recoveredUrl.split('/').at(-1);
        expect(recoveredId).not.toBe(game.id);
        const recoveredEndpoint = '/game/' + recoveredId;
        expect((await b(recoveredEndpoint)).json()).toMatchObject({ revision: 4, status: 'paused', nextRoundAt: null,
            notifications: (await b(endpoint)).json().notifications });
        expect((await c(recoveredEndpoint + '/plans')).json()[0]).toMatchObject({ name: 'Saved recovery baseline' });
        expect((await admin(recoveredUrl + '/control', 'POST', { action: 'resume', reason: 'Recovery drill', revision: 4, confirm:true })).status).toBe(200);
        expect((await b(recoveredEndpoint)).json()).toMatchObject({ roundNumber: 0, status: 'active' });
        expect((await b(endpoint)).json()).toMatchObject({ roundNumber: 0, status: 'active', revision: 4 });
    } finally {
        if (previousKey === undefined) delete process.env.BOP_BACKUP_KEY;
        else process.env.BOP_BACKUP_KEY = previousKey;
    }

    expect((await admin(observerUrl + '/control', 'POST', { action: 'terminate', reason: 'Drill complete', confirm: true, revision: 3 })).status).toBe(409);
    expect((await a(observerUrl + '/control', 'POST', { action: 'terminate', reason: 'Drill complete', confirm: true, revision: 4 })).status).toBe(403);
    expect((await admin(observerUrl + '/control', 'POST', { action: 'terminate', reason: 'Drill complete', gameName:'Private combat drill', confirm: true, revision: 4 })).status).toBe(200);
    expect((await b(endpoint)).json()).toMatchObject({ winner: null, status: 'terminated', termination: { reason: 'Drill complete' }, nextRoundAt: null });
    expect((await c(endpoint + '/plans')).json()).toHaveLength(1);
    expect((await c(endpoint + '/plans', 'POST', { name: 'No edits', notes: '', baseline: initial, commands: [] })).status).toBe(409);
    expect((await attack(5, 1)).status).toBe(409);

    const lobby = await admin('/game', 'POST', { name: 'Terminate before starting', observer: true });
    const lobbyUrl = lobby.location;
    expect((await admin(lobbyUrl + '/control', 'POST', { action: 'terminate', reason: 'Not enough people', gameName:'Terminate before starting', confirm: true, revision: 0 })).status).toBe(200);
    const lobbyId = lobbyUrl.split('/').at(-1);
    expect(await Game.findById(lobbyId).lean()).toMatchObject({ hasStarted: false, startedAt: null, bop: { status: 'terminated', startedAt: null } });
    expect((await admin(lobbyUrl)).text).toContain('Terminated');
});

test('scheduled play survives persisted catch-up and locks competitive timing for both roles', async () => {
    const { transition } = require('../libs/bop/store');
    const clock = require('../libs/bop/session_clock');
    const [host, guest, observer] = await Promise.all(['host', 'guest', 'observer'].map(name =>
        createUser('session-' + name + '@example.test', 'integration-test-password', name === 'observer')));
    const [owner, player, admin] = [client(), client(), client()];
    await Promise.all([[owner, host], [player, guest], [admin, observer]].map(([request, account]) => signIn(request, account.email)));
    const future = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0,10);
    const [firstDate, nextDate] = [future(3),future(4)];
    const body = { zone:'Asia/Singapore', duration:120, weekly:[], once:[
        { start:firstDate + 'T19:00' }, { start:nextDate + 'T19:00' }
    ] };
    const create = await owner('/game', 'POST', { name: 'Scheduled fixture', mode: 'custom', clockMode: 'session',
        duration: { value: 30, unit: 'minutes' }, sessionSchedule: body });
    expect(create.status).toBe(302);
    const id = create.location.split('=').at(-1);
    const endpoint = '/game/' + id;
    const observerUrl = '/admin/games/' + id;
    const stored = await Game.findById(id).lean();
    await player('/game/player', 'POST', { gameId: stored.inviteCode, displayName: 'Guest' });
    await admin(observerUrl + '/observe', 'POST', {});
    expect((await player(endpoint + '/setup', 'PATCH', { revision: 2, sessionSchedule: body })).status).toBe(403);
    expect((await admin(observerUrl+'/control','POST',{action:'setup',revision:2,reason:'Schedule edit',
        confirm:true,setup:{sessionSchedule:{...body,duration:90}}})).status).toBe(200);
    expect((await owner(endpoint + '/setup', 'PATCH', { revision: 2, sessionSchedule: body })).status).toBe(409);
    expect((await owner(endpoint + '/setup', 'PATCH', { revision: 3, sessionSchedule: body })).status).toBe(200);
    const beginning = clock.resolveLocal(firstDate + 'T18:30', body.zone);
    // Hold the wall clock constant in the disposable database, then race two fresh reads after both windows.
    await transition(id, { revision: 4, clock: () => beginning, action: 'start', apply: state => { start(state, beginning); } });
    const ending = clock.resolveLocal(nextDate + 'T22:00', body.zone);
    const settled = await Promise.all([1, 2, 3].map(() => transition(id, { clock: () => ending })));
    expect(settled.map(game => game.bop.roundNumber)).toEqual([8, 8, 8]);
    expect(settled[0].bop.players.map(actor => actor.ap)).toEqual([9, 9]);
    expect(settled[0].bop.audit.filter(entry => entry.action === 'rounds')).toHaveLength(1);
    const latest = settled[0].bop.revision;
    expect((await owner(endpoint + '/setup', 'PATCH', { revision: latest, sessionSchedule: body })).status).toBe(409);
    expect((await admin(endpoint + '/setup', 'PATCH', { revision: latest, clockMode: 'timed' })).status).toBe(403);
    expect((await admin(observerUrl + '/control', 'POST', { action: 'settings', reason: 'Attempt',
        revision: latest, confirm:true, settings: { roundInterval: 25 } })).status).toBe(409);
    expect((await owner(endpoint + '/action', 'POST', { action: 'upgrade', revision: latest })).status).toBe(409);
    expect((await admin(observerUrl + '/control', 'POST', { action: 'pause', reason: 'Pause fixture', revision: latest, confirm:true })).status).toBe(200);
    expect((await admin(endpoint + '/setup', 'PATCH', { revision: latest + 1, sessionSchedule: body })).status).toBe(403);
});

test('sandbox controller and ordinary invitees receive different combat scope; collection commits once', async () => {
    const [owner, targetAccount, thirdAccount] = await Promise.all(['owner', 'target', 'third'].map(name =>
        createUser('stock-' + name + '@example.test', 'integration-test-password')));
    const [controller, target, third] = [client(), client(), client()];
    await Promise.all([[controller, owner], [target, targetAccount], [third, thirdAccount]].map(([request, account]) =>
        signIn(request, account.email)));
    const create = await controller('/game', 'POST', { name: 'Sandbox industry', mode: 'sandbox', confirmSandbox: true });
    const id = create.location.split('=').at(-1);
    const path = '/game/' + id;
    const box = path + '/sandbox';
    const original = await Game.findById(id).lean();
    for (const request of [target, third]) await request('/game/player', 'POST', { gameId: original.inviteCode, sandboxAcknowledged: true });
    const lobby = (await controller(box)).json();
    expect((await controller(path + '/start', 'PATCH', { revision: lobby.revision })).status).toBe(204);
    const game = await Game.findById(id).lean();
    const players = game.bop.players;
    // Deterministic non-overlapping positions and eligible stock for an atomic API race.
    const positions = [{ x: 2, y: 1 }, { x: 16, y: 16 }, { x: 15, y: 16 }, { x: 14, y: 16 }, { x: 2, y: 2 }, { x: 10, y: 16 }];
    players.forEach((player, index) => { player.position = positions[index]; });
    players[0].ap = 10;
    const captured = game.bop.map.factories.filter(site => site.y === 1 && [1, 3].includes(site.x));
    expect(captured).toHaveLength(2);
    await Game.updateOne({ _id: id }, { $set: { 'bop.players': players, 'bop.map.factories': game.bop.map.factories } });
    const collect = { action: 'collectAllFactories', revision: game.bop.revision, actor: players[0].id };
    expect((await Promise.all([controller(box + '/action', 'POST', collect), controller(box + '/action', 'POST', collect)]))
        .map(item => item.status).sort()).toEqual([200, 409]);
    const collected = (await controller(box)).json();
    expect(collected.players[0]).toMatchObject({ wood: 1, metal: 1 });
    expect(collected.industry.claims[players[0].id]).toEqual({ '1,1': 1, '3,1': 1 });
    const hit = { action: 'attack', actor: players[0].id, target: players[4].id, amount: 1, revision: collected.revision };
    expect((await controller(box + '/action', 'POST', hit)).status).toBe(200);
    expect((await controller(box)).json().interventions.at(-1)).toMatchObject({ action: 'attack', actingId: players[0].id });
    expect((await target(path)).json().notifications[0]).toMatchObject({ action: 'attack', other: players[0].id, damage: 1 });
    const unrelated = (await third(path)).json();
    expect(unrelated.publicLog).toEqual([]);
    expect(unrelated.notifications).toEqual([]);
    expect(unrelated.factories.every(site => !Object.hasOwn(site, 'stored'))).toBe(true);
    expect(Object.keys(unrelated.industry.claims)).toEqual([players[5].id]);
    expect(JSON.stringify(unrelated.industry)).not.toContain(players[0].id);
    expect(unrelated.players[0]).not.toHaveProperty('shield');
    expect((await third(box)).status).toBe(404);

    const thirdRead = (await third(path)).json();
    const baseline = require('../public/js/game-engine/bop-planner').baseline(thirdRead);
    const saved = await third(path + '/plans', 'POST', { name: 'Private entitlement baseline', notes: '', baseline, commands: [] });
    expect(saved.status).toBe(201);
    expect(Object.keys(saved.json().baseline.industry.claims)).toEqual([players[5].id]);
    const prev = process.env.BOP_BACKUP_KEY;
    process.env.BOP_BACKUP_KEY = 'isolated-industrial-backup';
    try {
        const exported = await controller(path + '/backup');
        expect(exported.status).toBe(200);
        const backup = exported.json();
        const restored = await controller('/backup/recover', 'POST', {
            backup, confirm: true, sourceRevision: backup.payload.sourceRevision
        });
        expect(restored.status).toBe(201);
        const recoveredPath = '/game/' + restored.json().url.split('=').at(-1);
        const copy = (await controller(recoveredPath + '/sandbox')).json();
        const current = (await controller(box)).json();
        expect(copy).toMatchObject({ economyVersion: 2, status: 'paused', industry: current.industry });
        expect((await third(recoveredPath + '/plans')).json()).toHaveLength(1);
        const resumed = await controller(recoveredPath + '/sandbox/control', 'POST', {
            action:'resume', reason:'Recovery test', confirm:true, revision:copy.revision
        });
        expect(resumed.status).toBe(200);
        expect((await controller(recoveredPath + '/sandbox/action', 'POST', {
            action:'collectFactory', actor:players[0].id, target:{ x:1,y:1 }, revision:resumed.json().revision
        })).status).toBe(400);
        expect((await controller(path + '/backup')).status).toBe(200);
    } finally {
        if (prev === undefined) delete process.env.BOP_BACKUP_KEY;
        else process.env.BOP_BACKUP_KEY = prev;
    }
});


test('flagship presets start and reset deterministic controller-only states through auditable actions', async () => {
    const [owner, stranger] = await Promise.all(['owner','outsider'].map(role =>
        createUser('flagship-' + role + '@example.test','integration-test-password')));
    const control = client(), ordinary = client();
    await Promise.all([signIn(control, owner.email), signIn(ordinary, stranger.email)]);
    const invalid = { name:'Invalid demo', mode:'sandbox', confirmSandbox:true, demonstration:'unknown-scenario' };
    expect((await control('/game','POST',invalid)).status).toBe(400);
    expect((await control('/game','POST',{ ...invalid, mode:'standard', demonstration:'opening' })).status).toBe(400);
    for (const demonstration of ['opening','industrial','offensive','political','endgame']) {
        const created = await control('/game','POST', { name:'Flagship ' + demonstration, mode:'sandbox', confirmSandbox:true, demonstration });
        expect(created.status).toBe(302);
        const id = created.location.split('=').at(-1);
        const path = '/game/' + id;
        const sandbox = path + '/sandbox';
        const lobby = (await control(sandbox)).json();
        await ordinary('/game/player','POST',{ gameId:lobby.inviteCode, sandboxAcknowledged:true });
        expect((await ordinary(path)).status).toBe(404);
        expect((await ordinary(sandbox)).status).toBe(404);
        expect((await ordinary('/rules/'+id)).status).toBe(404);
        expect((await control(path + '/setup','PATCH',{revision:0,settings:{ production:9 }})).status).toBe(409);
        expect((await control(path + '/start','PATCH',{revision:0})).status).toBe(204);
        const initial = (await control(sandbox)).json();
        expect(initial.demonstration).toMatchObject({ name:demonstration,version:1 });
        expect(initial.players).toHaveLength(20);
        expect(initial.players.every(player=>player.fictional)).toBe(true);
        expect(new Set(initial.players.map(player => JSON.stringify(player.position))).size).toBe(20);
        expect((await control('/rules/'+id)).text).toContain('Settings revision');
        if (demonstration === 'industrial') {
            expect(initial.factories.filter(site=>site.owner)).toHaveLength(2);
            expect(initial.factories.some(site=>!site.operational)).toBe(true);
            expect(initial.forts).toHaveLength(1);
            expect(initial.terrainRows[0][9]).toBe('B');
            expect(initial.roundNumber).toBe(1);
        }
        if (demonstration === 'political') expect(initial.council.session.proposals[0].bill).toBe('embargo');
        if (demonstration === 'endgame') expect(initial.council.collective.closes).toBe(3);
        const state = view => ({ board:view.terrainRows,factories:view.factories,forts:view.forts,round:view.roundNumber,players:view.players,industry:view.industry });
        let current = initial;
        for (let attempt=0;attempt<2;attempt++) {
            if (demonstration === 'offensive') {
                const [lead, ally, rival, second] = current.players;
                const orders = [
                    { actor:ally._id,action:'transferBundle',target:lead._id,amounts:{ap:1} },
                    { actor:second._id,action:'transferBundle',target:lead._id,amounts:{ap:1} },
                    { actor:lead._id,action:'attack',target:rival._id,amount:2 }
                ];
                for (const order of orders) {
                    const result = await control(sandbox+'/action','POST',{...order,revision:current.revision});
                    expect(result.status).toBe(200);
                    current=result.json();
                }
                expect(current.players[2].hp).toBe(1);
            }
            const reset = await control(sandbox+'/control','POST',{ action:'reset',confirm:true,reason:'Repeat drill',revision:current.revision });
            expect(reset.status).toBe(200);
            current = reset.json();
            expect(state(current)).toEqual(state(initial));
            expect(current.epoch).toBe(attempt+2);
        }
    }
});

test('public onboarding preserves the original video and distinguishes defaults from game rules', async () => {
    const visitor = client();
    const page = await visitor('/how-to-play');
    expect(page.text).toContain('<main class="area">');
    expect(page.text).toContain('Council and legislation');
    expect(page.text).toContain('<summary>Optional reference videos</summary>');
    expect(page.text.indexOf('Battlefield and orders')).toBeLessThan(page.text.indexOf('Optional reference videos'));
    expect(page.text).toContain('MMjpej5Bcpo');
    expect(page.text).toContain('aOYbR-Q_4Hs');
    expect(page.text).toContain('href="/rules"');
    const rules = await visitor('/rules');
    expect(rules.status).toBe(200);
    expect(rules.text).toContain('Standard rules reference');
    expect(rules.text).toContain('within 3 tiles');
});

test('built-in Standard maps keep default rules, require lobby authority and use revision-checked saves', async () => {
    const [host, member] = await Promise.all(['map-host','map-member'].map(name => createUser(name+'@example.test','integration-test-password')));
    const owner = client(), other = client();
    await Promise.all([signIn(owner,host.email), signIn(other,member.email)]);
    const create = data => owner('/game','POST',{name:'Preset review',mode:'standard',...data});
    expect((await create({ mapPreset:'unlisted' })).status).toBe(400);
    const template = require('../config/maps/twinford.json');
    expect((await create({ map:template })).status).toBe(400);
    expect((await create({ map:template,mapPreset:'twinford' })).status).toBe(400);
    const created = await create({ mapPreset:'twinford' });
    expect(created.status).toBe(302);
    const path = '/game/' + created.location.split('=').at(-1);
    const initial = (await owner(path)).json();
    expect(initial).toMatchObject({ mapPreset:'twinford', size:{width:15,height:15}, settings:{baseRange:3,production:2},
        terrainRows:template.terrainRows, council:{policy:{ enabled:true }} });
    await other('/game/player','POST',{gameId:initial.inviteCode,displayName:'Fictional member'});
    const current = (await owner(path)).json();
    const patch = { mapPreset:'longwater',revision:current.revision };
    expect((await other(path + '/setup','PATCH',patch)).status).toBe(403);
    expect((await owner(path + '/setup','PATCH',{ ...patch, revision:initial.revision })).status).toBe(409);
    expect((await owner(path + '/setup','PATCH',patch)).status).toBe(200);
    const updated = (await owner(path)).json();
    expect(updated.mapPreset).toBe('longwater');
    expect(updated.settings).toEqual(initial.settings);
    expect(updated.players).toHaveLength(2);
    expect((await owner(path + '/start','PATCH',{revision:updated.revision})).status).toBe(204);
    expect((await owner(path + '/setup','PATCH',{ ...patch, revision:updated.revision+1 })).status).toBe(409);
});

test('private ballots remain revision-neutral, sealed across recovery and isolated to the eligible actor', async () => {
    const council = require('../libs/bop/council');
    const { accrueRounds } = require('../libs/bop/lifecycle');
    const { eliminate } = require('../libs/bop/actions');
    const priorKey = process.env.BOP_BACKUP_KEY;
    process.env.BOP_BACKUP_KEY = 'disposable-council-backup';
    try {
        const people = await Promise.all(Array.from({length:5},(_,index) => createUser('council-'+index+'@example.test','integration-test-password')));
        const observer = await createUser('council-observer@example.test','integration-test-password',true);
        const browsers = people.map(() => client());
        const staff = client();
        await Promise.all([...people.map((user,index) => signIn(browsers[index],user.email)), signIn(staff,observer.email)]);
        const state = newState({ mode:'custom', creator:people[0].id, name:'Survivor A', economyVersion:2 });
        people.slice(1).forEach((user,index) => join(state,user.id,'Fictional '+index));
        council.initialize(state,council.policy({},true));
        start(state,Date.now());
        state.observers.push(observer.id);
        state.players.slice(2).forEach(actor => eliminate(state,actor));
        accrueRounds(state,1);
        state.players[0].position = {x:0,y:0};
        state.players[1].position = {x:0,y:1};
        state.council.drop = { id:99,arrival:1,expires:4,tile:{x:0,y:0},reward:{ap:3} };
        const game = await Game.createWithInviteCode({ name:'Council recovery',creator_id:people[0].id,ruleset:VERSION,
            size:{width:17,height:17}, hasStarted:true,startedAt:new Date(state.startedAt),bop:state });
        const path = '/game/'+game.id;
        const councilPath = path + '/council';
        const ownVote = { action:'juryVote', closes:2,choice:state.players[0].id,revision:0 };
        expect((await browsers[0](councilPath,'POST',ownVote)).status).toBe(409);
        expect((await browsers[2](councilPath,'POST',ownVote,false)).status).toBe(403);
        expect((await staff(councilPath)).status).toBe(404);
        const submitted = await Promise.all(browsers.slice(2).map(browser => browser(councilPath,'POST',ownVote)));
        expect(submitted.map(response => response.status)).toEqual([200,200,200]);
        expect(submitted[0].json()).toMatchObject({revision:0,council:{jury:{own:ownVote.choice}}});
        expect((await browsers[1](path)).json().council.jury).not.toHaveProperty('own');
        const html = await staff('/admin/games/'+game.id);
        expect(html.status).toBe(200);
        expect(html.text).not.toContain('"secret"');
        expect(html.text).not.toContain('"sequence"');
        expect((await staff('/admin/games/'+game.id+'/history')).json()).toEqual([]);
        const file = (await staff('/admin/games/'+game.id+'/backup')).json();
        expect(file.payload.state.council).toHaveProperty('seal');
        expect(file.payload.state.council).not.toHaveProperty('secret');
        expect(file.payload.state.council).not.toHaveProperty('seed');
        await staff('/backup/recover');
        const restored = await staff('/backup/recover','POST',{backup:file,confirm:true,sourceRevision:0,reason:'Sealed ballot recovery'});
        expect(restored.status).toBe(201);
        const id = restored.json().url.split('/').at(-1);
        const copy = await Game.findById(id).lean();
        expect(copy.bop.status).toBe('paused');
        expect(copy.bop.council.secret.jury).toEqual(Object.fromEntries(state.players.slice(2).map(actor => [actor.id,ownVote.choice])));
        const control = '/admin/games/'+id+'/control';
        expect((await staff(control,'POST',{action:'resume',reason:'Restore drill',revision:0,confirm:true})).status).toBe(200);
        const advances = await Promise.all([staff(control,'POST',{action:'forceRound',reason:'Round drill',revision:1,confirm:true}),
            staff(control,'POST',{action:'forceRound',reason:'Round drill',revision:1,confirm:true})]);
        expect(advances.map(response => response.status).sort()).toEqual([200,409]);
        const after = await Game.findById(id).lean();
        expect(after.bop.roundNumber).toBe(2);
        expect(after.bop.council.results.filter(event => event.type === 'jury')).toEqual([
            {type:'jury',round:1,awards:[]},
            {type:'jury',round:2,awards:[{actor:ownVote.choice,amount:1}]}
        ]);
        const claims = await Promise.all(browsers.slice(0,2).map(browser =>
            browser(path+'/action','POST',{ action:'collectDrop',drop:99,revision:0 })));
        expect(claims.map(response => response.status).sort()).toEqual([200,409]);
        const outsider = (await browsers[2](path)).json();
        expect(outsider.council.drop.claimed).toBe(true);
        expect(outsider.publicLog).toEqual([]);
        expect(outsider.notifications).toEqual([expect.objectContaining({action:'dropCollected'})]);
        expect(outsider.notifications[0]).not.toHaveProperty('other');
        expect(outsider.notifications[0]).not.toHaveProperty('amounts');
        const claimant = claims.find(response => response.status === 200).json();
        expect(claimant.notifications).toEqual(expect.arrayContaining([expect.objectContaining({action:'collectDrop',amounts:{ap:3}})]));
    } finally {
        if (priorKey === undefined) delete process.env.BOP_BACKUP_KEY;
        else process.env.BOP_BACKUP_KEY = priorKey;
    }
});

test('security workspace supports reviewed moderation, revokes active sessions, and projects only account metadata', async () => {
    const OperatorEvent = require('../models/OperatorEvent');
    const SitePolicy = require('../models/SitePolicy');
    const User = require('../models/UserModel');
    const password = 'integration-test-password';
    const [admin,player] = await Promise.all([createUser('security-admin@example.test',password,true),
        createUser('security-player@example.test',password)]);
    const staff=client(), member=client(), fresh=client();
    await Promise.all([signIn(staff,admin.email),signIn(member,player.email),signIn(fresh,player.email)]);
    const url='/admin/security';
    expect((await member(url+'/accounts')).status).toBe(403);
    const initial=(await staff(url+'/accounts?limit=1')).json();
    expect(initial).toMatchObject({counts:{total:2,enabled:2,admins:1},limit:1});
    expect(initial.accounts[0]).not.toHaveProperty('hash');
    expect(initial.accounts[0]).not.toHaveProperty('salt');
    expect(initial.accounts[0].lastLoginAt).toBeTruthy();
    expect((await staff(url+'/accounts?limit=101')).status).toBe(400);
    const target=url+'/accounts/'+player.id;
    const suspend={action:'suspend',until:new Date(Date.now()+60000).toISOString(),reason:'Local exercise',confirm:true};
    expect((await staff(target,'POST',suspend)).status).toBe(403);
    expect((await staff(url+'/reauthenticate','POST',{password:'incorrect control'})).status).toBe(403);
    expect((await staff(url+'/reauthenticate','POST',{password})).status).toBe(204);
    expect((await staff(target,'POST',suspend,false)).status).toBe(403);
    expect((await staff(target,'POST',{...suspend,confirm:false})).status).toBe(400);
    expect((await staff(target,'POST',suspend)).status).toBe(204);
    expect((await member('/game/user')).status).toBe(401);
    expect((await fresh('/user/portrait')).status).toBe(401);
    await User.updateOne({_id:player.id},{$set:{suspendedUntil:new Date(Date.now()-1000)}});
    expect((await member('/game/user')).status).toBe(401);
    const afterExpiry=client();
    await signIn(afterExpiry,player.email);
    expect((await afterExpiry('/game/user')).status).toBe(200);
    expect((await staff(target,'POST',{action:'ban',reason:'Ban fixture',confirm:true})).status).toBe(204);
    expect((await afterExpiry('/game/user')).status).toBe(401);
    expect((await staff(target,'POST',{action:'enable',reason:'End fixture',confirm:true})).status).toBe(204);
    expect((await afterExpiry('/game/user')).status).toBe(401);
    expect((await staff(url+'/accounts/'+admin.id,'POST',{action:'ban',reason:'Blocked',confirm:true})).status).toBe(404);
    expect((await staff(url+'/registration','POST',{enabled:false,reason:'Closed fixture',confirm:true})).status).toBe(204);
    const newPlayer=client();
    await newPlayer('/register');
    expect((await newPlayer('/auth/register','POST',{email:'pending@example.test',password})).status).toBe(403);
    expect((await staff(url+'/registration','POST',{enabled:true,reason:'Open fixture',confirm:true})).status).toBe(204);
    expect((await SitePolicy.findById('public')).registrationEnabled).toBe(true);
    expect((await newPlayer('/auth/register','POST',{email:'pending@example.test',password})).status).toBe(302);
    expect(await OperatorEvent.countDocuments({subject:player.id,status:'applied'})).toBe(3);
});

test('native registration form changes actual signups and records automatic audits without granting moderation step-up', async () => {
    const SitePolicy = require('../models/SitePolicy');
    const OperatorEvent = require('../models/OperatorEvent');
    const password = 'integration-test-password';
    await SitePolicy.create({ _id: 'public', registrationEnabled: false });
    const [admin, player] = await Promise.all([
        createUser('form-admin@example.test', password, true),
        createUser('form-player@example.test', password)
    ]);
    const staff = client(), member = client(), guest = client();
    await Promise.all([signIn(staff, admin.email), signIn(member, player.email), guest('/register')]);
    const page = '/admin/security';
    const action = page + '/registration';
    const form = (enabled, input = password) => new URLSearchParams({ enabled, password: input });
    const signup = email => guest('/auth/register', 'POST', { email, password });

    expect((await staff(page)).text).toContain('Open registration</button>');
    expect((await signup('first-form-signup@example.test')).status).toBe(403);
    expect((await guest(action, 'POST', form(true))).status).toBe(401);
    expect((await member(action, 'POST', form(true))).status).toBe(403);
    expect((await staff(action, 'POST', form(true), false)).status).toBe(403);
    const failure = await staff(action, 'POST', form(true, 'incorrect password'));
    expect(failure.status).toBe(403);
    expect(failure.text).toContain('Password verification failed.');
    expect(failure.text).not.toContain('incorrect password');
    expect(await OperatorEvent.countDocuments({ action:'registrationPolicy' })).toBe(0);

    const opened = await staff(action, 'POST', form(true));
    expect(opened).toMatchObject({ status:303, location:page+'?registration=changed' });
    expect((await staff(opened.location)).text).toContain('Close registration</button>');
    expect((await signup('first-form-signup@example.test')).status).toBe(302);
    const moderation = { action:'revoke', confirm:true, reason:'Independent moderation step-up' };
    expect((await staff(page+'/accounts/'+player.id, 'POST', moderation)).status).toBe(403);

    const closed = await staff(action, 'POST', form(false));
    expect(closed).toMatchObject({ status:303, location:page+'?registration=changed' });
    expect((await staff(closed.location)).text).toContain('Open registration</button>');
    expect((await signup('closed-form-signup@example.test')).status).toBe(403);

    const events = await OperatorEvent.find({ action:'registrationPolicy' }).sort({ _id:1 }).lean();
    expect(events.map(event => ({ ...event, actor:String(event.actor) }))).toMatchObject([
        { actor: String(admin.id), subject:'public', status:'applied', reason:'Administrator opened registration',
            outcome:{ before:false, after:true } },
        { actor: String(admin.id), subject:'public', status:'applied', reason:'Administrator closed registration',
            outcome:{ before:true, after:false } }
    ]);
});

test('reviewed admission uses host and admin authority with a revision and blocks rejoining after removal', async () => {
    const [host,guest,admin] = await Promise.all(['admission-host','admission-guest','admission-admin']
        .map((name,index)=>createUser(name+'@example.test','integration-test-password',index===2)));
    const owner=client(), member=client(), staff=client();
    await Promise.all([signIn(owner,host.email),signIn(member,guest.email),signIn(staff,admin.email)]);
    const created=await owner('/game','POST',{name:'Reviewed roster'});
    const id=created.location.split('=').at(-1);
    const path='/game/'+id;
    const lobby=(await owner(path)).json();
    const action={action:'policy',policy:'reviewed',confirm:true,reason:'Review roster',revision:lobby.revision};
    expect((await member(path+'/admission','POST',action)).status).toBe(404);
    expect((await owner(path+'/admission','POST',action)).status).toBe(200);
    const join=()=>member('/game/player','POST',{gameId:lobby.inviteCode,displayName:'Competitor'});
    expect((await join()).location).toContain('error=pending');
    expect((await member(path)).status).toBe(404);
    const adminPath='/admin/games/'+id+'/admission';
    let revision=(await staff(adminPath)).json().revision;
    expect((await staff(adminPath,'POST',{...action,action:'accept',target:guest.id,revision})).status).toBe(200);
    expect((await member(path)).status).toBe(200);
    revision=(await owner(path+'/admission')).json().revision;
    expect((await owner(path+'/admission','POST',{...action,action:'remove',target:guest.id,revision:revision-1})).status).toBe(409);
    expect((await owner(path+'/admission','POST',{...action,action:'remove',target:guest.id,revision})).status).toBe(200);
    expect((await join()).location).toContain('error=blocked');
    expect((await member(path)).status).toBe(404);
});

test('participating administrator opens a separate workspace and named shutdown is durable while ordinary play stays scoped', async () => {
    const OperatorEvent=require('../models/OperatorEvent');
    const [admin,other]=await Promise.all(['playing-admin','playing-member'].map((name,index)=>
        createUser(name+'@example.test','integration-test-password',index===0)));
    const staff=client(), member=client();
    await Promise.all([signIn(staff,admin.email),signIn(member,other.email)]);
    const created=await staff('/game','POST',{name:'Privileged shutdown'});
    const id=created.location.split('=').at(-1), path='/game/'+id, adminPath='/admin/games/'+id;
    const lobby=(await staff(path)).json();
    await member('/game/player','POST',{gameId:lobby.inviteCode,displayName:'Second'});
    let revision=(await staff(path)).json().revision;
    expect((await staff(path+'/start','PATCH',{revision})).status).toBe(204);
    revision++;
    expect((await member(adminPath)).status).toBe(403);
    expect((await staff(adminPath)).text).toContain('Game Administration');
    expect((await staff(path)).json().players.find(p=>p.name==='Second')).not.toHaveProperty('ap');
    const shutdown={action:'terminate',reason:'Fictional campaign closed',revision,confirm:true,gameName:'Privileged shutdown'};
    expect((await staff(adminPath+'/control','POST',{...shutdown,gameName:'Wrong'})).status).toBe(400);
    expect((await staff(adminPath+'/control','POST',{...shutdown,revision:revision-1})).status).toBe(409);
    expect((await staff(adminPath+'/control','POST',shutdown)).status).toBe(200);
    expect((await member(path)).json()).toMatchObject({status:'terminated',nextRoundAt:null});
    expect((await staff(adminPath+'/control','POST',{...shutdown,revision:revision+1,action:'forceRound'})).status).toBe(409);
    expect((await staff(path,'DELETE',{...shutdown,revision:revision+1,administration:true})).status).toBe(204);
    expect(await OperatorEvent.countDocuments({subject:id,status:'applied',action:{$in:['game:terminate','game:delete']}})).toBe(2);
});

test('fictional sandbox controllers can save plans in a separate owned scope across reset', async () => {
    const planner = require('../public/js/game-engine/bop-planner');
    const [controller,outside]=await Promise.all(['sandbox-plan-owner','sandbox-plan-outsider'].map(name=>
        createUser(name+'@example.test','integration-test-password')));
    const owner=client(), other=client();
    await Promise.all([signIn(owner,controller.email),signIn(other,outside.email)]);
    const created=await owner('/game','POST',{name:'Fictional drills',mode:'sandbox',confirmSandbox:true});
    const id=created.location.split('=').at(-1), path='/game/'+id, sandbox=path+'/sandbox', plans=sandbox+'/plans';
    const lobby=(await owner(sandbox)).json();
    expect(lobby.council.policy).toMatchObject({enabled:true,events:true,collective:true});
    expect((await owner(path+'/start','PATCH',{revision:lobby.revision})).status).toBe(204);
    const state=(await owner(sandbox)).json();
    const baseline=planner.baseline(state,'snapshot',state.players[0]._id);
    const post=await owner(plans,'POST',{name:'Fictional plan',notes:'',baseline,commands:[{type:'advance'}]});
    expect(post.status).toBe(201);
    const saved=post.json();
    expect((await owner(path+'/plans')).status).toBe(404);
    expect((await other(plans)).status).toBe(404);
    expect((await other(plans+'/'+saved.id)).status).toBe(404);
    expect((await owner(sandbox)).json().revision).toBe(state.revision);
    const reset=(await owner(sandbox+'/control','POST',{action:'reset',reason:'Next test epoch',confirm:true,revision:state.revision})).json();
    expect(reset.epoch).toBe(state.epoch+1);
    expect((await owner(plans+'/'+saved.id)).json().baseline.epoch).toBe(state.epoch);
    expect((await owner(plans,'POST',{name:'Invalid epoch',notes:'',baseline:{...baseline,epoch:999},commands:[]})).status).toBe(400);
});

test('daily campaign host and participating admin share revisioned timing without leaking ballot or plan data', async () => {
    const { transition } = require('../libs/bop/store');
    const { eliminate } = require('../libs/bop/actions');
    const OperatorEvent = require('../models/OperatorEvent');
    const [host,staff,juror] = await Promise.all(['daily-host','daily-staff','daily-juror'].map((name,index)=>
        createUser(name+'@example.test','integration-test-password',index===1)));
    const [owner,admin,member]=[client(),client(),client()];
    await Promise.all([[owner,host],[admin,staff],[member,juror]].map(([request,account])=>signIn(request,account.email)));
    const config={mode:'manual',apTime:'00:00',schedule:{zone:'UTC',duration:60,weekly:[],once:[]}};
    const created=await owner('/game','POST',{name:'Daily shared commissioning',mode:'custom',clockMode:'daily',dailyConfig:config,settings:{apIncome:2}});
    expect(created.status).toBe(302);
    const id=created.location.split('=').at(-1), path='/game/'+id, adminPath='/admin/games/'+id;
    const code=(await owner(path)).json().inviteCode;
    await admin('/game/player','POST',{gameId:code,displayName:'Staff player'});
    await member('/game/player','POST',{gameId:code,displayName:'Juror'});
    let latest=(await owner(path)).json();
    expect((await owner(path+'/start','PATCH',{revision:latest.revision})).status).toBe(204);
    latest=(await owner(path)).json();
    expect(latest.roundNumber).toBe(0);
    expect(latest.players.find(actor=>actor.user_id===host.id).ap).toBe(0);
    expect((await member(path+'/timing')).status).toBe(404);
    expect((await owner(adminPath+'/timing')).status).toBe(403);
    expect((await admin(adminPath+'/timing')).json().revision).toBe(latest.revision);
    const open={operation:'open',reason:'Start session',revision:latest.revision,confirm:true};
    expect((await owner(path+'/timing','POST',open,false)).status).toBe(403);
    const both=await Promise.all([owner(path+'/timing','POST',open),admin(adminPath+'/timing','POST',open)]);
    expect(both.map(result=>result.status).sort()).toEqual([200,409]);
    latest=(await owner(path)).json();
    expect(latest.roundNumber).toBe(1);
    expect(latest.players.find(actor=>actor.user_id===host.id).ap).toBe(2);
    const closed=await admin(adminPath+'/timing','POST',{...open,operation:'close',revision:latest.revision});
    expect(closed.status).toBe(200);
    expect(closed.json().clock.open).toBe(false);
    expect(await OperatorEvent.countDocuments({subject:id,action:'game:campaignTiming',status:'applied'})).toBeGreaterThan(0);
    expect((await owner(path+'/action','POST',{action:'upgrade',revision:closed.json().revision})).status).toBe(409);
    await transition(id,{apply:state=>{
        state.council.rules={awardRatio:1,minorJurors:1};
        eliminate(state,state.players.find(actor=>actor.user===juror.id));
        return {};
    },action:'test:eliminate'});
    latest=(await member(path)).json();
    expect(latest.notifications).toEqual(expect.arrayContaining([expect.objectContaining({action:'juryOpened'})]));
    const ballot={action:'juryVote',choice:(await owner(path)).json().players.find(actor=>actor.user_id===host.id)._id,
        closes:latest.council.jury.closes,revision:latest.revision};
    expect((await owner(path+'/council','POST',ballot)).status).toBe(409);
    expect((await member(path+'/council','POST',ballot)).json().council.jury.own).toBe(ballot.choice);
    expect((await admin(path+'/council')).json().council.jury).not.toHaveProperty('own');

    const previous=process.env.BOP_BACKUP_KEY;
    process.env.BOP_BACKUP_KEY='disposable-daily-backup-verification';
    try {
        const download=await admin(adminPath+'/backup');
        expect(download.status).toBe(200);
        const backup=download.json();
        const restored=await admin('/backup/recover','POST',{backup,confirm:true,sourceRevision:latest.revision,reason:'Daily recovery verification'});
        expect(restored.status).toBe(201);
        const recovered=restored.json().url;
        const recoveredId=recovered.split('/').at(-1);
        const resume=await admin(recovered+'/control','POST',{action:'resume',confirm:true,reason:'Verify the restored date ledger',revision:latest.revision});
        expect(resume.status).toBe(200);
        const fresh=(await member('/game/'+recoveredId)).json();
        expect(fresh.roundNumber).toBe(1);
        expect(fresh.daily.lastCreditDate).toBe(latest.daily.lastCreditDate);
        expect(fresh.council.jury.own).toBe(ballot.choice);
        expect(fresh.daily.open).toBe(false);
    } finally {
        if (previous === undefined) delete process.env.BOP_BACKUP_KEY;
        else process.env.BOP_BACKUP_KEY=previous;
    }
});

test('order intent returns the original scoped receipt across retries and a stale revision cannot spend again', async ()=>{
    const {randomUUID}=require('crypto');
    const {transition}=require('../libs/bop/store');
    const [host,member]=await Promise.all(['receipt-host','receipt-member'].map(name=>createUser(name+'@example.test','integration-test-password')));
    const a=client(),b=client();
    await signIn(a,host.email);
    await signIn(b,member.email);
    const opening=await a('/game','POST',{name:'Receipt campaign'});
    const id=opening.location.split('=').at(-1);
    const url='/game/'+id;
    const lobby=(await a(url)).json();
    await b('/game/player','POST',{gameId:lobby.inviteCode,displayName:'Member'});
    await a(url+'/start','PATCH',{revision:(await a(url)).json().revision});
    const arranged=await transition(id,{action:'test-arrangement',apply:state=>{
        state.players[0].position={x:0,y:0};
        state.players[0].ap=10;
        state.players[1].position={x:1,y:0};
    }});
    const pending={action:'transferBundle',target:arranged.bop.players[1].id,amounts:{ap:2},revision:arranged.bop.revision,orderId:randomUUID()};
    const results=await Promise.all([a(url+'/action','POST',pending),a(url+'/action','POST',pending)]);
    expect(results.map(response=>response.status)).toEqual([200,200]);
    expect(results[0].json().orderReceipt).toEqual(results[1].json().orderReceipt);
    const fresh=(await a(url)).json();
    expect(fresh.players.find(actor=>actor.user_id===host.id).ap).toBe(8);
    expect(fresh.recentOrders.map(receipt=>receipt.id)).toEqual([pending.orderId]);
    expect((await b(url)).json().recentOrders).toEqual([]);
    expect((await a(url+'/action','POST',{...pending,revision:fresh.revision,amounts:{ap:3}})).status).toBe(409);
    expect((await a(url+'/action','POST',{...pending,orderId:randomUUID()})).status).toBe(409);
});
test('existing lobby offers private late admission and Live queues without recreating its public state', async () => {
    const { configuration } = require('../libs/bop/daily_clock');
    const { randomUUID } = require('crypto');
    const [host,player,applicant,other,admin] = await Promise.all(['old-host','old-player','applicant','other-applicant','approval-admin']
        .map((name,index)=>createUser(name+'@example.test','integration-test-password',index===4)));
    const [owner,peer,guest,outsider,staff] = [client(),client(),client(),client(),client()];
    await Promise.all([[owner,host],[peer,player],[guest,applicant],[outsider,other],[staff,admin]].map(([browser,user])=>signIn(browser,user.email)));
    const initial = newState({mode:'custom',creator:host.id,name:'Existing host',clockMode:'daily',economyVersion:2,
        dailyClock:configuration({mode:'manual',apTime:'21:00',schedule:{zone:'Asia/Singapore',duration:60,weekly:[],once:[]}},Date.now())});
    join(initial,player.id,'Existing participant');
    const game = await Game.createWithInviteCode({name:'Saved lobby',creator_id:host.id,ruleset:VERSION,bop:initial,
        size:{width:initial.map.width,height:initial.map.height}});
    const path='/game/'+game.id, adminPath='/admin/games/'+game.id, admission=path+'/admission';
    const invitation='/join?game='+game.inviteCode;
    const apply = async (browser,url,input) => {
        const view=(await browser(url)).json();
        return browser(url,'POST',{...input,revision:view.revision,version:view.hotjoin.version});
    };
    expect((await owner(admission)).json().hotjoin).toMatchObject({supported:true,enabled:false,entries:[]});
    expect((await peer(admission)).status).toBe(404);
    expect((await apply(staff,adminPath+'/admission',{action:'hotjoinToggle',enabled:true})).status).toBe(200);
    const stateBeforeStart=(await owner(path)).json();
    expect(stateBeforeStart).toMatchObject({inviteCode:game.inviteCode,settings:initial.settings,terrainRows:initial.map.terrainRows});
    expect((await owner(path+'/start','PATCH',{revision:stateBeforeStart.revision})).status).toBe(204);

    const coords = [{x:1,y:1},{x:6,y:6}];
    await Game.updateOne({_id:game.id},{$set:{'bop.players.0.position':coords[0],'bop.players.1.position':coords[1]}});
    const first = (await owner(path)).json();
    const request={version:0,requestId:randomUUID(),orders:[{action:'move',path:[{x:1,y:2}]}]};
    expect((await owner(path+'/premove','PUT',{...request,actor:initial.players[1].id})).status).toBe(400);
    expect((await owner(path+'/premove','PUT',request,false)).status).toBe(403);
    expect((await owner(path+'/premove','PUT',{...request,orders:[{action:'move',path:[{x:1,y:2,extra:true}]}]})).status).toBe(400);
    const queued=(await owner(path+'/premove','PUT',request)).json();
    expect(queued.queue.orders[0].path).toEqual(request.orders[0].path);
    expect((await owner(path+'/premove','PUT',request)).json().queue.id).toBe(queued.queue.id);
    expect((await peer(path+'/premove')).json()).toMatchObject({version:0,queue:null});
    expect((await staff(path+'/premove')).status).toBe(404);
    expect((await owner(path)).json().revision).toBe(first.revision);
    const adminHtml=(await staff(adminPath)).text;
    expect(adminHtml).not.toContain(queued.queue.id);
    expect(adminHtml).not.toContain('openingSequence');
    expect((await peer('/play?game='+game.id)).text).not.toContain(queued.queue.id);
    expect((await peer(path+'/plans')).json()).toEqual([]);

    expect((await guest(path)).status).toBe(404);
    expect((await guest('/game/player','POST',{gameId:game.inviteCode,displayName:'Applicant one'})).location).toMatch(/error=late/);
    expect((await guest(invitation+'&error=late')).text).toContain('awaiting review');
    expect((await outsider(invitation)).text).not.toContain('Applicant one');
    let view=(await owner(admission)).json();
    const id=view.hotjoin.entries[0].id;
    const approval={action:'hotjoinApprove',id,revision:view.revision,version:view.hotjoin.version};
    expect((await peer(admission,'POST',approval)).status).toBe(404);
    expect((await owner(admission,'POST',approval)).status).toBe(200);
    expect((await owner(admission,'POST',approval)).status).toBe(409);
    expect((await guest(path+'/premove')).status).toBe(404);
    expect((await guest(path+'/plans')).status).toBe(404);
    expect((await guest(path+'/intelligence')).status).toBe(404);
    expect((await guest(invitation+'&error=late')).text).toContain('request is approved');
    expect((await outsider('/game/player','POST',{gameId:game.inviteCode,lateAction:'cancel',entryId:id})).location).toMatch(/error=late/);
    expect((await outsider('/game/player','POST',{gameId:game.inviteCode,displayName:'Applicant two'})).location).toMatch(/error=late/);
    const ownId = (await owner(admission)).json().hotjoin.entries.find(item=>item.name==='Applicant two').id;
    expect((await outsider('/game/player','POST',{gameId:game.inviteCode,lateAction:'cancel',entryId:ownId})).location).toMatch(/error=withdrawn/);
    expect((await owner(admission)).json().hotjoin.entries.map(item=>item.id)).toEqual([id]);
    expect((await peer(path)).text).not.toContain('Applicant one');

    view=(await owner(path+'/timing')).json();
    const open=await owner(path+'/timing','POST',{operation:'open',revision:view.revision});
    expect(open.status).toBe(200);
    expect((await guest(invitation+'&error=late')).location).toBe('/play?game='+game.id);
    expect((await guest(path)).json().players.find(actor=>actor.user_id===applicant.id).ap).toBe(1);
    const deployed=(await owner(path)).json().players.find(actor=>actor.name==='Applicant one');
    expect((await owner(path+'/intelligence/'+deployed._id,'PUT',{version:0,values:{ap:{kind:'unknown'}}})).status).toBe(200);
    expect((await guest(path+'/intelligence')).json().records).toEqual([]);
    const grace=(await owner(path+'/premove')).json();
    expect((await owner(path)).json().players.find(actor=>actor.user_id===host.id).position).toEqual(coords[0]);
    const now=jest.spyOn(Date,'now').mockReturnValue(grace.queue.dueAt);
    let after;
    try { after=(await owner(path)).json(); } finally { now.mockRestore(); }
    expect(after.players.find(actor=>actor.user_id===host.id).position).toEqual({x:1,y:2});
    expect(after.roundNumber).toBe(1);
    expect(after.publicLog.filter(item=>item.action==='hotjoin')).toHaveLength(1);
    expect((await owner(path+'/premove','DELETE',{version:queued.version,requestId:randomUUID()})).status).toBe(409);
});

test('attacks pass through participants in existing concurrent campaigns, after start or resume, and in sandbox', async()=>{
    const {configuration} = require('../libs/bop/daily_clock');
    const {adminCommand} = require('../libs/bop/admin');
    const accounts = await Promise.all(['host','middle','target','admin'].map((role,index)=>
        createUser('transparent-'+role+'@example.test','integration-test-password',index===3)));
    const [host,middle,target,staff] = accounts.map(()=>client());
    await Promise.all([host,middle,target,staff].map((browser,index)=>signIn(browser,accounts[index].email)));
    const now = Date.now();
    const daily = mode=>configuration({mode,apTime:'21:00',schedule:{zone:'Asia/Singapore',duration:60,weekly:[],once:[]}},now);
    async function existing(name,status,mode='always') {
        const map={width:8,height:8,terrainRows:Array(8).fill('........')};
        const state=newState({mode:'custom',creator:accounts[0].id,name:'Host',map,clockMode:'daily',economyVersion:2,dailyClock:daily(mode)});
        join(state,accounts[1].id,'Middle');
        join(state,accounts[2].id,'Target');
        if (status!=='lobby') {
            start(state,now);
            state.players.forEach((player,index)=>Object.assign(player,{position:{x:index+1,y:1},ap:6}));
            if (status==='paused') adminCommand(state,{action:'pause',reason:'Saved paused fixture'},now,true);
        }
        return Game.createWithInviteCode({name,creator_id:accounts[0].id,ruleset:VERSION,bop:state,size:map,
            hasStarted:status!=='lobby',startedAt:status==='lobby'?undefined:new Date(now)});
    }
    const attack = async (game,browser=host,prefix='/game/'+game.id,actor) => {
        const before=await Game.findById(game.id).lean();
        const [attacker,bystander,victim]=before.bop.players;
        const request={action:'attack',amount:1,target:victim.id,revision:before.bop.revision,...(actor?{actor:attacker.id}:{})};
        const response=await browser(prefix+'/action','POST',request);
        expect(response.status).toBe(200);
        const after=await Game.findById(game.id).lean();
        expect(after.inviteCode).toBe(game.inviteCode);
        for (const field of ['map','settings','startedAt','roundNumber','dailyClock','hotjoin']) expect(after.bop[field]).toEqual(before.bop[field]);
        expect(after.bop.players[0]).toEqual({...attacker,ap:attacker.ap-before.bop.settings.attackCost});
        expect(after.bop.players[1]).toEqual(bystander);
        expect(after.bop.players[2]).toEqual({...victim,hp:victim.hp-before.bop.settings.attackDamage});
        return response.json();
    };
    const [first,second,lobby,paused,closed] = await Promise.all([
        existing('First campaign','active'),existing('Second campaign','active'),existing('Populated lobby','lobby'),
        existing('Paused campaign','paused'),existing('Closed military session','active','manual')
    ]);
    const live=await Promise.all([attack(first),attack(second)]);
    expect(live[0].activity.at(-1)).toMatchObject({action:'attack',damageInflicted:1});
    expect((await target('/game/'+first.id)).json().activity.at(-1)).toMatchObject({action:'attack',damageTaken:1});
    const witness=(await middle('/game/'+first.id)).json();
    expect(witness.activity.some(event=>event.action==='attack')).toBe(false);
    expect(witness.publicLog.some(event=>event.action==='attack')).toBe(false);
    expect(witness.notifications.some(event=>event.action==='attack')).toBe(false);
    expect((await host('/rules/'+first.id)).text).toContain('Attacks can pass through other units; only the selected target takes damage.');
    const order=game=>({action:'attack',amount:1,target:game.bop.players[2].id,revision:0});
    expect((await host('/game/'+closed.id+'/action','POST',order(closed))).status).toBe(409);
    expect((await host('/game/'+paused.id+'/action','POST',order(paused))).status).toBe(409);
    expect((await staff('/admin/games/'+paused.id+'/control','POST',{
        action:'resume',revision:0,confirm:true,reason:'Resume saved campaign'
    })).status).toBe(200);
    await attack(paused);
    expect((await host('/game/'+lobby.id+'/start','PATCH',{revision:0})).status).toBe(204);
    const placed=await Game.findById(lobby.id).lean();
    expect(placed.bop.players.map(player=>[player.id,player.user,player.name])).toEqual(lobby.bop.players.map(player=>[player.id,player.user,player.name]));
    expect(placed.bop.map).toEqual(lobby.bop.map);
    expect(placed.bop.settings).toEqual(lobby.bop.settings);
    const box=await host('/game','POST',{mode:'sandbox',name:'Attack drill',confirmSandbox:true});
    const id=box.location.split('=').at(-1), sandbox='/game/'+id+'/sandbox';
    const setup=(await host(sandbox)).json();
    expect((await host('/game/'+id+'/start','PATCH',{revision:setup.revision})).status).toBe(204);
    for (const game of [lobby,await Game.findById(id)]) {
        const update={'bop.players.0.ap':6};
        for (let index=0;index<game.bop.players.length;index++) update['bop.players.'+index+'.position']={x:index+1,y:1};
        await Game.updateOne({_id:game.id},{$set:update});
    }
    await attack(lobby);
    await attack(await Game.findById(id),host,sandbox,true);
});

async function moderationGame({name,creator,display,guest,guestName,lobby=false}) {
    const { configuration } = require('../libs/bop/daily_clock');
    const now = Date.now();
    const state = newState({mode:'custom',creator:creator.id,name:display,clockMode:'daily',economyVersion:2,
        map:{width:8,height:8,terrainRows:Array(8).fill('........')},
        dailyClock:configuration({mode:'manual',apTime:'21:00',schedule:{zone:'Asia/Singapore',duration:60,weekly:[],once:[]}},now)});
    join(state,guest.id,guestName);
    if (!lobby) {
        start(state,now);
        state.players[0].position={x:1,y:1};
        state.players[1].position={x:2,y:2};
    }
    return Game.createWithInviteCode({name,creator_id:creator.id,ruleset:VERSION,bop:state,hasStarted:!lobby,
        startedAt:lobby?undefined:new Date(now),size:{width:8,height:8}});
}

test('intelligence is private, revision safe and independent of campaign state and saved plans', async()=>{
    const planner = require('../public/js/game-engine/bop-planner');
    const [owner,peer,observer] = await Promise.all(['intel-owner','intel-peer','intel-observer']
        .map((name,index)=>createUser(name+'@example.test','integration-test-password',index===2)));
    const a=client(),b=client(),staff=client(),device=client(),anonymous=client();
    await Promise.all([[a,owner],[device,owner],[b,peer],[staff,observer]].map(([browser,user])=>signIn(browser,user.email)));
    const fixture={creator:owner,display:'Owner',guest:peer,guestName:'Peer'};
    const [game,other,lobby]=await Promise.all([
        moderationGame({...fixture,name:'Existing closed campaign'}),
        moderationGame({...fixture,name:'Separate campaign'}),
        moderationGame({...fixture,name:'Existing lobby',lobby:true})
    ]);
    const path='/game/'+game.id;
    const url=path+'/intelligence';
    const target=game.bop.players[1].id;
    const save=(browser,version,values,csrf=true)=>browser(url+'/'+target,'PUT',{version,values},csrf);
    const initial=(await a(path)).json();
    expect(initial.daily.open).toBe(false);
    expect(initial.players[1]).not.toHaveProperty('hp');
    expect((await a(url)).json()).toMatchObject({round:0,records:[]});
    expect((await anonymous(url)).status).toBe(401);
    expect((await staff(url)).status).toBe(404);
    expect((await a('/game/'+lobby.id+'/intelligence')).status).toBe(404);
    expect((await a(url+'/'+other.bop.players[1].id,'PUT',{version:0,values:{}})).status).toBe(404);
    expect((await save(a,0,{ap:{kind:'exact',value:4}},false)).status).toBe(403);
    for (const invalid of [{hp:{kind:'exact',value:0}},{range:{kind:'exact',value:99}},
        {ap:{kind:'interval',min:5,max:3}},{wood:{kind:'exact',value:1.5}},
        {hp:{kind:'unknown',value:1}},{metal:{kind:'unknown',source:'observed'}},{shield:{kind:'unknown'}},
        {ap:4},null]) expect((await save(a,0,invalid)).status).toBe(400);
    const values={hp:{kind:'exact',value:2},ap:{kind:'interval',min:3,max:6},range:{kind:'exact',value:3},wood:{kind:'unknown'}};
    const created=await save(a,0,values);
    expect(created.status).toBe(200);
    expect(created.json()).toMatchObject({target,version:1,round:0,values,updatedAt:expect.any(String)});
    const read=await device(url);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.json().records).toEqual([created.json()]);
    expect((await b(url)).json().records).toEqual([]);
    expect((await a('/game/'+other.id+'/intelligence')).json().records).toEqual([]);
    expect((await a(path)).json()).toMatchObject({revision:initial.revision,players:initial.players});
    const original={schemaVersion:2,name:'Existing scenario',notes:'',baseline:planner.baseline(initial),commands:[{type:'advance'}],parent:null};
    const saved=(await a(path+'/plans','POST',original)).json();
    const commands=[...saved.commands,{type:'importIntelligence',entries:[{target,round:0,values}]}];
    const updated=await a(path+'/plans/'+saved.id,'PUT',{...original,baseline:saved.baseline,commands,revision:saved.revision});
    expect(updated.status).toBe(200);
    expect(updated.json()).toMatchObject({checkpoint:2,baseline:saved.baseline,commands});
    expect((await a(url)).json().records).toEqual([created.json()]);

    await staff('/admin/security/reauthenticate','POST',{password:'integration-test-password'});
    expect((await staff('/admin/security/games/'+game.id+'/players/'+target+'/name','POST',{
        operation:'rename',name:'Renamed peer',expectedName:'Peer',revision:initial.revision,confirm:true
    })).status).toBe(200);
    expect((await a(url)).json().records).toEqual([created.json()]);
    await Game.updateOne({_id:game.id},{$set:{'bop.roundNumber':1}});
    const concurrent=await Promise.all([save(a,1,{hp:values.hp,metal:{kind:'exact',value:7}}),
        save(device,1,{hp:values.hp,metal:{kind:'exact',value:9}})]);
    expect(concurrent.map(result=>result.status).sort()).toEqual([200,409]);
    const winning=concurrent.find(result=>result.status===200).json();
    expect(winning).toMatchObject({round:1,fieldUpdates:{hp:created.json().fieldUpdates.hp,metal:{round:1}}});
    expect((await a(url)).json().records).toEqual([winning]);
    expect((await a(url+'/'+initial.players[0]._id,'PUT',{version:0,values:{ap:{kind:'exact',value:42}}})).status).toBe(200);
    expect((await save(a,2,{})).json()).toMatchObject({target,version:3,values:{}});
    expect((await save(device,0,values)).status).toBe(409);
    expect((await a(url)).json().records.find(record=>record.target===initial.players[0]._id).values.ap.value).toBe(42);
    expect((await a('/auth/logout','POST',{})).status).toBe(302);
    expect((await a(url)).status).toBe(401);
    await signIn(a,owner.email);
    expect((await a(url)).json().records).toHaveLength(2);

    // A juror keeps their pre-existing Planning access, with neither read nor write access to private intelligence.
    await Game.updateOne({_id:game.id},{$set:{'bop.players.0.hp':0}});
    expect((await a(url)).status).toBe(404);
    expect((await save(a,3,values)).status).toBe(404);
    expect((await a(path+'/plans/'+saved.id)).status).toBe(200);
});

test('account search uses literal per-member names before pagination and keeps the directory private', async()=>{
    const [admin,host,first,second,none] = await Promise.all(['search-admin','search-host','search-first','search-second','search-alone']
        .map((name,index)=>createUser(name+'@example.test','integration-test-password',index===0)));
    const staff=client(), owner=client();
    await Promise.all([signIn(staff,admin.email),signIn(owner,host.email)]);
    const lobby=await moderationGame({name:'Existing lobby',creator:host,display:'Unrelated host',guest:first,guestName:'A+B [L]',lobby:true});
    const active=await moderationGame({name:'Active match',creator:second,display:'a+b [l]',guest:first,guestName:'Juror alias'});
    await Game.updateOne({_id:active.id},{$set:{'bop.players.1.hp':0}});
    const deleted=await moderationGame({name:'Deleted staging',creator:host,display:'Unique excluded',guest:none,guestName:'Staged alias',lobby:true});
    await Game.updateOne({_id:deleted.id},{$set:{deletion:{by:admin.id,reason:'Fixture',holdUntil:new Date(Date.now()+60000)}}});
    const url='/admin/security/accounts';
    expect((await owner(url)).status).toBe(403);
    expect((await owner(url+'/'+first.id+'/games')).status).toBe(403);
    const query='?role=player&status=enabled&sort=email&limit=1&q='+encodeURIComponent('A+B [L]');
    const one=(await staff(url+query)).json();
    const two=(await staff(url+query+'&page=2')).json();
    expect(one.matched).toBe(2);
    expect(two.matched).toBe(2);
    expect([one.accounts[0].id,two.accounts[0].id]).toEqual([first.id,second.id]);
    expect(one.accounts[0].campaigns.preview.map(item=>[item.status,item.displayName])).toEqual([['active','Juror alias'],['lobby','A+B [L]']]);
    const games=(await staff(url+'/'+first.id+'/games')).json();
    expect(games).toMatchObject([
        {id:active.id,actorId:active.bop.players[1].id,displayName:'Juror alias'},
        {id:lobby.id,actorId:lobby.bop.players[1].id,displayName:'A+B [L]'}
    ]);
    expect((await staff(url+'?q=Juror')).json().matched).toBe(1);
    expect((await staff(url+'?q=search-alone')).json().accounts[0].campaigns.total).toBe(0);
    expect((await staff(url+'?q=Unique%20excluded')).json().matched).toBe(0);
    expect((await owner('/game/'+lobby.id)).text).not.toContain(first.email);
});

test('portrait moderation checks displayed versions and reauthentication, including concurrent reupload', async()=>{
    const User = require('../models/UserModel');
    const OperatorEvent = require('../models/OperatorEvent');
    const [admin,protectedAdmin,host,player] = await Promise.all(['portrait-admin','portrait-protected','portrait-host','portrait-player']
        .map((name,index)=>createUser(name+'@example.test','integration-test-password',index<2)));
    const staff=client(), owner=client(), member=client(), protectedUser=client();
    await Promise.all([[staff,admin],[owner,host],[member,player],[protectedUser,protectedAdmin]].map(([browser,account])=>signIn(browser,account.email)));
    const png=await require('sharp')({create:{width:20,height:20,channels:3,background:'#a35534'}}).png().toBuffer();
    const profile=async browser=>{
        const view=(await browser('/user/portrait')).json();
        return {...view,version:new URL(view.url,'https://local.example').searchParams.get('v')};
    };
    const upload=async browser=>{
        expect((await browser('/user/portrait','PUT',png)).status).toBe(204);
        return profile(browser);
    };
    const before=await upload(member);
    await upload(protectedUser);
    const lobby=await moderationGame({name:'Portrait lobby',creator:host,display:'Host',guest:player,guestName:'Lobby name',lobby:true});
    const live=await moderationGame({name:'Portrait live',creator:host,display:'Host',guest:player,guestName:'Live name'});
    const image=game=>'/game/'+game.id+'/portrait/'+game.bop.players[1].id+'?v='+before.version;
    const accountPath='/admin/security/accounts/'+player.id;
    const thumbnail=accountPath+'/portrait?v='+before.version;
    const preview=await staff(thumbnail);
    expect(preview.status).toBe(200);
    expect(preview.headers['content-type']).toBe('image/webp');
    expect(Number(preview.headers['content-length'])).toBeGreaterThan(20);
    expect((await owner(thumbnail)).status).toBe(403);
    const remove={action:'removePortrait',confirm:true,version:before.version};
    expect((await staff(accountPath,'POST',remove)).status).toBe(403);
    expect((await owner(accountPath,'POST',remove)).status).toBe(403);
    expect((await staff('/admin/security/reauthenticate','POST',{password:'incorrect password'})).status).toBe(403);
    const verify=()=>staff('/admin/security/reauthenticate','POST',{password:'integration-test-password'});
    expect((await verify()).status).toBe(204);
    const jump=jest.spyOn(Date,'now').mockReturnValue(Date.now()+301000);
    try { expect((await staff(accountPath,'POST',remove)).status).toBe(403); } finally { jump.mockRestore(); }
    expect((await verify()).status).toBe(204);
    expect((await staff(accountPath,'POST',remove,false)).status).toBe(403);
    expect((await staff('/admin/security/accounts/'+protectedAdmin.id,'POST',remove)).status).toBe(404);

    const update=User.updateOne.bind(User);
    const race=jest.spyOn(User,'updateOne').mockImplementationOnce(async(...args)=>{
        await upload(member);
        return update(...args);
    });
    try { expect((await staff(accountPath,'POST',remove)).status).toBe(409); } finally { race.mockRestore(); }
    const replacement=await profile(member);
    const replacementThumbnail=thumbnail.replace(before.version,replacement.version);
    expect(replacement.version).not.toBe(before.version);
    expect((await staff(accountPath,'POST',remove)).status).toBe(409);
    expect((await member(replacement.url)).status).toBe(200);
    const currentView=(await owner('/game/'+live.id)).json();
    expect(currentView.players[1].portrait).toContain(replacement.version);
    const removed=await staff(accountPath,'POST',{...remove,version:replacement.version});
    expect(removed.json()).toEqual({outcome:'removed'});
    expect(removed.headers['cache-control']).toBe('no-store');
    expect((await staff(accountPath,'POST',{...remove,version:replacement.version})).json()).toEqual({outcome:'alreadyAbsent'});
    expect((await member(replacement.url)).status).toBe(404);
    expect((await staff(replacementThumbnail)).status).toBe(404);
    for (const game of [lobby,live]) {
        expect((await owner(image(game).replace(before.version,replacement.version))).status).toBe(404);
        const view=(await owner('/game/'+game.id)).json();
        expect(view.revision).toBe(0);
        expect(view.players[1]).not.toHaveProperty('portrait');
    }
    expect((await upload(member)).url).toBeTruthy();
    const events=await OperatorEvent.find({ action:'account:removePortrait' }).lean();
    expect(events.filter(event=>event.status==='rejected')).toHaveLength(3);
    expect(events.filter(event=>event.status==='applied').map(event=>event.outcome.outcome)).toEqual(['removed','alreadyAbsent']);
    expect(JSON.stringify(events)).not.toMatch(/raster|integration-test-password/);
});

test('administrator renames existing memberships through CAS without changing private work or saved labels', async()=>{
    const planner = require('../public/js/game-engine/bop-planner');
    const { randomUUID } = require('crypto');
    const [admin,host,player] = await Promise.all(['rename-admin','rename-host','rename-player']
        .map((name,index)=>createUser(name+'@example.test','integration-test-password',index===0)));
    const staff=client(), owner=client(), member=client();
    await Promise.all([[staff,admin],[owner,host],[member,player]].map(([browser,account])=>signIn(browser,account.email)));
    const live=await moderationGame({name:'Existing campaign',creator:host,display:'Host',guest:player,guestName:'Original active'});
    const lobby=await moderationGame({name:'Existing lobby',creator:host,display:'Host',guest:player,guestName:'Original lobby',lobby:true});
    const path=game=>'/admin/security/games/'+game.id+'/players/'+game.bop.players[1].id+'/name';
    const change={operation:'rename',name:'  Moderated <name>  ',expectedName:'Original lobby',revision:0,confirm:true};
    expect((await owner(path(lobby),'POST',change)).status).toBe(403);
    expect((await staff(path(lobby),'POST',change)).status).toBe(403);
    await staff('/admin/security/reauthenticate','POST',{password:'integration-test-password'});
    expect((await staff(path(lobby),'POST',{...change,name:'   '})).status).toBe(400);
    expect((await staff(path(lobby),'POST',change,false)).status).toBe(403);
    const decoded=(await staff(path(lobby),'POST',change)).json();
    expect(decoded).toMatchObject({name:'Moderated <name>',nameLocked:true,revision:1});
    expect((await member('/game/'+lobby.id+'/rename/Reversal','PATCH',{})).status).toBe(403);
    expect((await staff(path(lobby),'POST',change)).status).toBe(409);
    expect((await staff(path(lobby),'POST',{operation:'release',expectedName:decoded.name,revision:decoded.revision,confirm:true})).status).toBe(200);
    expect((await member('/game/'+lobby.id+'/rename/Allowed','PATCH',{})).status).toBe(204);

    const gamePath='/game/'+live.id;
    const planBody={schemaVersion:2,name:'Saved before moderation',notes:'',baseline:planner.baseline((await owner(gamePath)).json()),commands:[],parent:null};
    const saved=(await owner(gamePath+'/plans','POST',planBody)).json();
    const order={version:0,requestId:randomUUID(),orders:[{action:'attack',target:live.bop.players[1].id,amount:1}]};
    expect((await owner(gamePath+'/premove','PUT',order)).status).toBe(200);
    await Game.updateOne({_id:live.id},{$set:{'bop.players.1.hp':0,'bop.players.1.entered':{at:live.bop.startedAt,round:0,position:{x:2,y:2}},
        'bop.hotjoin':{enabled:true,entries:[{id:randomUUID(),status:'approved'}]},
        'bop.council':{sequence:2,policy:{enabled:false},secret:{jury:{test:'private'}}}}});
    const snapshot=await Game.findById(live.id).lean();
    const activeRename={...change,name:'Moderated juror',expectedName:'Original active'};
    expect((await staff(path(live).replace(live.bop.players[1].id,lobby.bop.players[1].id),'POST',activeRename)).status).toBe(404);
    const executed=(await staff(path(live),'POST',activeRename)).json();
    expect(executed).toMatchObject({name:'Moderated juror',revision:1});
    const actual=await Game.findById(live.id).lean();
    expect(actual.inviteCode).toBe(snapshot.inviteCode);
    for (const field of ['map','settings','dailyClock','premoves','hotjoin','council','opening']) expect(actual.bop[field]).toEqual(snapshot.bop[field]);
    expect(actual.bop.players[1]).toEqual({...snapshot.bop.players[1],name:'Moderated juror'});
    expect((await member(gamePath)).json().players[1].name).toBe('Moderated juror');
    const result=await owner(gamePath+'/plans/'+saved.id,'PUT',{...planBody,baseline:saved.baseline,revision:saved.revision,notes:'Still editable'});
    expect(result.status).toBe(200);
    expect(result.json().baseline.players[1].name).toBe('Original active');

    await Game.updateOne({_id:live.id},{$set:{'bop.status':'paused'}});
    expect((await staff(path(live),'POST',{...activeRename,name:'Paused name',expectedName:'Moderated juror',revision:1})).status).toBe(200);
    await Game.updateOne({_id:live.id},{$set:{'bop.status':'finished'}});
    expect((await staff(path(live),'POST',{...activeRename,expectedName:'Paused name',revision:2})).status).toBe(409);
    const protectedGame=await moderationGame({name:'Administrator participant',creator:host,display:'Host',guest:admin,guestName:'Protected',lobby:true});
    expect((await staff(path(protectedGame),'POST',{...change,expectedName:'Protected'})).status).toBe(404);
    const legacy=await Game.createWithInviteCode({name:'Legacy campaign',creator_id:host.id,size:{width:17,height:17}});
    expect((await staff(path(live).replace(live.id,legacy.id),'POST',activeRename)).status).toBe(404);

    const concurrent=await moderationGame({name:'Concurrent campaign',creator:host,display:'Host',guest:player,guestName:'Before race'});
    const orders=[{action:'move',path:[{x:1,y:2}]},{action:'attack',target:concurrent.bop.players[1].id,amount:1}];
    const [queued,renamed]=await Promise.all([
        owner('/game/'+concurrent.id+'/premove','PUT',{...order,requestId:randomUUID(),orders}),
        staff(path(concurrent),'POST',{...change,name:'After race',expectedName:'Before race'})
    ]);
    expect(queued.status).toBe(200);
    expect(renamed.status).toBe(200);
    const afterRace=await Game.findById(concurrent.id).lean();
    expect(afterRace.bop.players[1].name).toBe('After race');
    const currentQueue=(await owner('/game/'+concurrent.id+'/premove')).json().queue;
    expect(currentQueue.orders).toEqual(orders.map(item=>expect.objectContaining(item)));
});
