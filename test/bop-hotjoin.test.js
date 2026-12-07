const Game = require('../models/GameModel');
const User = require('../models/UserModel');
const DB = require('./db_handler');
const { createUser } = require('../controllers/AuthController');
const { start } = require('../libs/bop/lifecycle');
const { transition } = require('../libs/bop/store');
const { exportGame,previewBackup,restoreBackup } = require('../libs/bop/backup');
const opening = require('../libs/bop/opening_work');
const council = require('../libs/bop/council');
const { bopGame } = require('../libs/game_dto');
const planner = require('../public/js/game-engine/bop-planner');
const { fixture, opens, closed, tile, put, read, changeTiming, clock, minute, user } = require('./bop-opening-fixture');

DB.setup();

const privateWrite = (game,now,apply) => transition(game.id,{clock:clock(now),openingWrite:true,apply});
const toggle = (game,now,enabled) => privateWrite(game,now,state=>opening.manage(state,{action:'hotjoinToggle',enabled},now));
const ask = (game,now,account,name) => privateWrite(game,now,state=>opening.requestLate(state,account.id,name,now));
const review = (game,now,id,action='hotjoinApprove') =>
    privateWrite(game,now,state=>opening.manage(state,{action,id},now));
const account = name => createUser(name+'@example.test','opening-test-password');

test('existing populated lobby starts with its original invitation, settings, map and roster after an opt-in',async()=>{
    const game = await fixture({lobby:true});
    await Game.updateOne({_id:game.id},{$set:{'bop.admission':{policy:'reviewed',pending:[],blocked:[]}}});
    const existing = await Game.findById(game.id).lean();
    expect(existing.bop).not.toHaveProperty('hotjoin');
    const prepared = await toggle(game,closed-1000,true);
    expect(prepared.bop.admission.policy).toBe('reviewed');
    const active = await transition(game.id,{clock:clock(closed),action:'start',apply:state=>{
        const positions = start(state,closed);
        return {details:{positions}};
    }});
    expect(active).toMatchObject({inviteCode:existing.inviteCode,_id:existing._id});
    expect(active.bop).toMatchObject({map:existing.bop.map,settings:existing.bop.settings,
        dailyClock:{schedule:existing.bop.dailyClock.schedule}, hotjoin:{enabled:true}});
    expect(active.bop.players.map(player=>player.id)).toEqual(existing.bop.players.map(player=>player.id));
    const actor = active.bop.players[0];
    const target = [tile(actor.position.x+1,actor.position.y),tile(actor.position.x-1,actor.position.y)]
        .find(point=>point.x>=0 && point.x<8 && !active.bop.players.some(player=>player.position.x===point.x && player.position.y===point.y));
    if (target) expect((await put(game,0,closed+minute,[target])).bop.premoves[actor.id].queue).toBeTruthy();
});

test('late approval deploys exactly once with daily AP and preserves pre-entry baselines and privacy',async()=>{
    const entrant = await account('approved');
    const game = await fixture();
    const before = await read(game,closed);
    const baseline = planner.baseline(bopGame(before,user(1)),'opening');
    expect(opening.ownLateStatus(before.bop,entrant.id)).toBe('closed');
    await expect(ask(game,closed,entrant,'New player')).rejects.toThrow(/closed/);
    await toggle(game,closed,true);
    const pending = await ask(game,closed+minute,entrant,'New player');
    const entry = pending.bop.hotjoin.entries[0];
    expect(opening.ownLateStatus(pending.bop,entrant.id)).toBe('requested');
    expect((await ask(game,closed+minute,entrant,'Another name')).bop.hotjoin.entries).toHaveLength(1);
    const reviewed = await review(game,closed+2*minute,entry.id);
    expect(opening.ownLateStatus(reviewed.bop,entrant.id)).toBe('approved');
    expect(bopGame(reviewed,user(2)).players).toHaveLength(3);
    expect(JSON.stringify(bopGame(reviewed,user(2)))).not.toContain('New player');
    expect(reviewed.bop.revision).toBe(0);
    await put(game,0,closed+3*minute,[tile(1,1)]);
    const batch = await Promise.all(Array.from({length:8},()=>read(game,opens)));
    expect(batch[0].bop.players[0].position).toEqual(tile(1,2));
    const {bop} = await read(game,opens+minute);
    const member = bop.players.find(player=>player.user===entrant.id);
    expect(member).toMatchObject({name:'New player',ap:2,hp:3,range:3,wood:0,metal:0,entered:{at:opens,round:1}});
    expect(bop.players[0].ap).toBe(1);
    expect(bop.players[1].ap).toBe(2);
    expect(bop.players.filter(player=>player.user===entrant.id)).toHaveLength(1);
    expect(bop.audit.map(event=>event.action)).toEqual(['rounds','hotjoin','move']);
    expect(bop.opening).toEqual(before.bop.opening);
    const participant = bopGame(batch[0],user(1));
    expect(planner.baseline(participant,'opening').players.map(player=>player._id)).toEqual(baseline.players.map(player=>player._id));
    expect(participant.publicLog.find(event=>event.action==='hotjoin')).toMatchObject({name:'New player',tile:member.position});
    expect(JSON.stringify(participant)).not.toContain(entrant.id);
    await expect(ask(game,opens+minute,entrant,'Another name')).rejects.toThrow(/unavailable/);
});

test('approval during an open session waits, disable suspends it, and entry uses only one AP credit per local day',async()=>{
    const entrant = await account('deferred');
    const game = await fixture({dailyMode:'manual',apTime:'23:00'});
    await toggle(game,closed,true);
    await changeTiming(game,opens,'open');
    const request = await ask(game,opens+minute,entrant,'New entrant');
    await review(game,opens+2*minute,request.bop.hotjoin.entries[0].id);
    expect((await read(game,opens+3*minute)).bop.players).toHaveLength(3);
    await toggle(game,opens+4*minute,false);
    await changeTiming(game,opens+5*minute,'close');
    const disabled = await changeTiming(game,opens+6*minute,'open');
    expect(disabled.bop.players).toHaveLength(3);
    expect(opening.ownLateStatus(disabled.bop,entrant.id)).toBe('suspended');
    const following = opens+86400000;
    await changeTiming(game,following-minute,'close');
    await toggle(game,following-1000,true);
    const active = await changeTiming(game,following,'open');
    expect(active.bop.players[3].ap).toBe(2);
    const after = await read(game,following+120*minute);
    expect(after.bop.players[3].ap).toBe(2);
    expect(after.bop.players[0].ap).toBe(4);
});

test('missed windows defer entry and defeated late actors do not accelerate original-roster victory',async()=>{
    const entrant = await account('missed');
    const game = await fixture({players:4});
    await toggle(game,closed,true);
    const request = await ask(game,closed+minute,entrant,'Applicant');
    await review(game,closed+2*minute,request.bop.hotjoin.entries[0].id);
    const missed = await read(game,opens+90*minute);
    expect(missed.bop.players).toHaveLength(4);
    const reopened = await read(game,opens+86400000+minute);
    expect(reopened.bop.players).toHaveLength(5);
    reopened.bop.players[4].hp = 0;
    const view = council.view(reopened.bop,reopened.bop.players[4]);
    expect(view.victory).toMatchObject({eliminated:0,requiredEliminations:2,survivors:4});
});

test('suspended and blocked accounts are denied and cramped maps defer approved entries safely',async()=>{
    const entrant = await account('cramped');
    const game = await fixture({players:2,adjMap:{width:3,height:3,terrainRows:['...','...','...']}});
    await Game.updateOne({_id:game.id},{$set:{'bop.players.0.position':tile(1,1),'bop.players.1.position':tile(0,0)}});
    await toggle(game,closed,true);
    await User.updateOne({_id:entrant.id},{$set:{accountStatus:'banned'}});
    await expect(ask(game,closed,entrant,'Cramped entry')).rejects.toThrow(/unavailable/);
    await User.updateOne({_id:entrant.id},{$set:{accountStatus:'enabled'}});
    const pending = await ask(game,closed,entrant,'Cramped entry');
    await review(game,closed,pending.bop.hotjoin.entries[0].id);
    const {bop} = await read(game,opens);
    expect(bop.players).toHaveLength(2);
    expect(opening.management(bop).entries[0].note).toMatch(/No safe/);
});

test('portable backup preserves deployed participants and strips executable entries and moves',async()=>{
    const [admin,first,second,entrant,pending] = await Promise.all(
        ['export-admin','export-first','export-second','export-entry','export-pending'].map(name=>
            createUser(name+'@example.test','opening-test-password',name==='export-admin')));
    process.env.BOP_BACKUP_KEY = 'isolated-opening-backup';
    const game = await fixture({creator:first.id,dailyMode:'manual',players:1,lobby:true});
    const {join} = require('../libs/bop/lifecycle');
    await transition(game.id,{clock:clock(closed),action:'start',apply:state=>{
        join(state,second.id,'Second');
        start(state,closed);
        state.players[0].position=tile(1,2);
        state.players[1].position=tile(2,2);
        return {};
    }});
    await toggle(game,closed,true);
    const asked = await ask(game,closed,entrant,'Deployed entrant');
    await review(game,closed,asked.bop.hotjoin.entries[0].id);
    const realNow = opens+10*minute;
    await changeTiming(game,realNow-3*minute,'open');
    await changeTiming(game,realNow-2*minute,'close');
    const askedAgain = await ask(game,realNow-minute,pending,'Pending entrant');
    await review(game,realNow-minute,askedAgain.bop.hotjoin.entries[0].id);
    await put(game,0,realNow-minute,[tile(1,1)]);
    const time = jest.spyOn(Date,'now').mockReturnValue(realNow);
    let envelope, recoveredPath;
    try {
        envelope = await exportGame(game.id,admin.id,'competitive',()=>{});
        const verified = await previewBackup(envelope,admin.id,true);
        recoveredPath = await restoreBackup(verified);
    } finally { time.mockRestore(); }
    expect(envelope.payload.state).not.toHaveProperty('premoves');
    expect(envelope.payload.state).not.toHaveProperty('hotjoin');
    expect(envelope.payload.state).not.toHaveProperty('openingSequence');
    expect(envelope.payload.state.initialRoster).toHaveLength(2);
    const recovered = await Game.findById(recoveredPath.split('/').at(-1)).lean();
    expect(recovered.bop.status).toBe('paused');
    expect(recovered.bop.players).toHaveLength(3);
    expect(recovered.bop.initialRoster).toHaveLength(2);
    expect(opening.management(recovered.bop).enabled).toBe(false);
    expect(recovered.bop).not.toHaveProperty('premoves');
});

test('adjacent session windows keep incumbent and applicant state until the next distinct opening',async()=>{
    const entrant = await account('adjacent');
    const dailySchedule = {zone:'Asia/Singapore',duration:30,weekly:[],once:[
        {start:'2026-12-08T21:00'},{start:'2026-12-08T21:30'},{start:'2026-12-08T22:10'}
    ]};
    const game = await fixture({timing:'session',dailySchedule});
    await toggle(game,closed,true);
    const requested = await ask(game,opens+minute,entrant,'Later arrival');
    await review(game,opens+2*minute,requested.bop.hotjoin.entries[0].id);
    expect((await read(game,opens+35*minute)).bop.players).toHaveLength(3);
    const {bop}=await read(game,opens+70*minute);
    expect(bop.players[3]).toMatchObject({ap:2,entered:{at:opens+70*minute}});
    expect(bop.roundNumber).toBe(6);
});

test('entry cancels a collective ballot with an outdated living electorate',async()=>{
    const entrant = await account('consent');
    const game = await fixture({dailyMode:'manual',players:4});
    await toggle(game,closed,true);
    await changeTiming(game,opens,'open');
    const {bop} = await changeTiming(game,opens+minute,'close');
    const living = bop.players.slice(0,2).map(actor=>actor.id);
    await Game.updateOne({_id:game.id},{$set:{
        'bop.players.2.hp':0,'bop.players.3.hp':0,
        'bop.council.collective':{electorate:living,closes:2},
        'bop.council.secret.collective':Object.fromEntries(living.map(id=>[id,true]))
    }});
    const requested = await ask(game,opens+2*minute,entrant,'New voter');
    await review(game,opens+3*minute,requested.bop.hotjoin.entries[0].id);
    const opened = await changeTiming(game,opens+4*minute,'open');
    expect(opened.bop).toMatchObject({status:'active',initialRoster:bop.players.map(actor=>actor.id)});
    expect(opened.bop.council).not.toHaveProperty('collective');
    expect(opened.bop.council.secret).not.toHaveProperty('collective');
    expect(council.view(opened.bop,opened.bop.players[4]).victory).toMatchObject({eliminated:2,survivors:3,requiredEliminations:2});
});

test('a late deployment blocks an incumbent route before any of its steps or costs commit',async()=>{
    const entrant = await account('collision');
    const game = await fixture();
    const onlySpawn = tile(1,5);
    const loot = Array.from({length:64},(_,index)=>({x:index%8,y:Math.floor(index/8),wood:1,metal:0}))
        .filter(point=>point.x!==onlySpawn.x || point.y!==onlySpawn.y);
    await Game.updateOne({_id:game.id},{$set:{'bop.loot':loot,'bop.players.0.ap':4}});
    const optedIn = await toggle(game,closed,true);
    const pending = await ask(game,closed+minute,entrant,'Opening collision');
    await review(game,closed+2*minute,pending.bop.hotjoin.entries[0].id);
    await put(game,0,closed+3*minute,[tile(1,3),tile(1,4),onlySpawn]);
    const [result,stale] = await Promise.allSettled([read(game,opens),
        transition(game.id,{clock:clock(opens),revision:optedIn.bop.revision,openingWrite:true,
            apply:state=>opening.manage(state,{action:'hotjoinToggle',enabled:false},opens)})]);
    expect(stale.reason.message).toMatch(/changed/);
    expect(result.value.bop.players).toHaveLength(4);
    const {bop} = await read(game,opens+minute);
    expect(bop.players[3]).toMatchObject({position:onlySpawn,ap:2});
    expect(bop.players[0]).toMatchObject({position:tile(1,2),ap:6});
    expect(bop.inbox[bop.players[0].id].find(item=>item.action==='premoveResult').reason).toMatch(/occupies/);
    expect(bop.audit.map(item=>item.action)).toEqual(['rounds','hotjoin']);
});
