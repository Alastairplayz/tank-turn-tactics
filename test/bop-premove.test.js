const { randomUUID } = require('crypto');
const Game = require('../models/GameModel');
const DB = require('./db_handler');
const { adminCommand } = require('../libs/bop/admin');
const { transition } = require('../libs/bop/store');
const opening = require('../libs/bop/opening_work');
const { performAs } = require('../libs/bop/actions');
const { bopGame } = require('../libs/game_dto');
const { fixture, opens, closed, tile, put, read, changeTiming, clock, minute, user, map } = require('./bop-opening-fixture');

DB.setup();

test('existing saved states queue and replace without spending or exposing a campaign revision', async()=>{
    const game = await fixture();
    const repeat = randomUUID();
    const queued = await put(game,0,closed,[tile(1,1)],0,repeat);
    expect(queued.bop).toMatchObject({revision:0,openingSequence:1});
    const id = queued.bop.players[0].id;
    expect(opening.premoveView(queued.bop,queued.bop.players[0],closed).order.path).toEqual([tile(1,1)]);
    expect((await put(game,0,closed,[tile(1,1)],0,repeat)).bop.openingSequence).toBe(1);
    await expect(put(game,0,closed,[tile(0,2)],0)).rejects.toThrow(/changed/);
    const replaced = await put(game,0,closed,[tile(0,2),tile(0,3)],1);
    expect(replaced.bop.players[0]).toMatchObject({ap:0,wood:0,position:tile(1,2)});
    expect(bopGame(replaced,user(2))).not.toHaveProperty('premoves');
    expect(bopGame(replaced,null)).not.toHaveProperty('openingSequence');
    const persisted = await read(game,closed+minute);
    expect(persisted.bop.premoves[id].order.id).not.toBe(queued.bop.premoves[id].order.id);
    const cancelled = await transition(game.id,{clock:clock(closed+minute),openingWrite:true,
        apply:(state,now)=>opening.premove(state,state.players[0],{version:2,requestId:randomUUID()},now,true)});
    expect(cancelled.bop.premoves[id]).not.toHaveProperty('order');
    expect(cancelled.bop.revision).toBe(0);
});

test('daily credit and opening are atomic across contention, retries and replay',async()=>{
    const game = await fixture();
    const who = (await put(game,0,closed,[tile(1,1),tile(1,0)])).bop.players[0];
    const original = Game.updateOne;
    const failure = jest.spyOn(Game,'updateOne').mockImplementationOnce(()=>Promise.resolve({modifiedCount:0}));
    const attempt = () => transition(game.id,{clock:clock(opens),revision:0,actor:user(1),action:'heal',
        apply:state=>performAs(state,state.players[0],{action:'heal'},opens)});
    try {
        const results = await Promise.allSettled([...Array.from({length:8},()=>read(game,opens)),attempt(),
            transition(game.id,{clock:clock(opens),openingWrite:true,apply:(state,now)=>opening.premove(state,
                state.players[0],{version:1,requestId:randomUUID()},now,true)})]);
        expect(results[8].reason.message).toMatch(/changed/);
        expect(results[9].reason.message).toMatch(/closed/);
    } finally { failure.mockRestore(); }
    expect(Game.updateOne).toBe(original);
    const saved = (await read(game,opens+minute)).bop;
    expect(saved).toMatchObject({roundNumber:1,revision:1,lastOpeningWork:opens});
    expect(saved.players[0]).toMatchObject({position:tile(1,0),ap:0});
    expect(saved.players[1].ap).toBe(2);
    expect(saved.audit.filter(event=>event.action === 'move')).toHaveLength(1);
    expect(saved.inbox[who.id].filter(event=>event.action === 'premoveResult')).toHaveLength(1);
    expect(saved.inbox[saved.players[1].id].some(event=>event.action === 'premoveResult')).toBe(false);
    expect((await read(game,opens+86400000)).bop.players[0].ap).toBe(2);
});

test('conflicting routes arbitrate whole movements and a failed bridge leaves terrain and reserves intact',async()=>{
    const water = {...map,terrainRows:[...map.terrainRows]};
    water.terrainRows[1] = '.R......';
    const game = await fixture({adjMap:water});
    await put(game,0,closed,[{...tile(1,1),buildBridge:true},tile(1,0)]);
    await put(game,1,closed,[tile(2,1),tile(3,1)]);
    await put(game,2,closed,[tile(3,1)]);
    const {bop} = await read(game,opens);
    expect(bop.map.terrainRows[1][1]).toBe('R');
    expect(bop.players[0]).toMatchObject({position:tile(1,2),ap:2,wood:0});
    expect(bop.players.filter(actor=>actor.position.x===3 && actor.position.y===1)).toHaveLength(1);
    expect(bop.audit.filter(event=>event.action==='move')).toHaveLength(1);
    expect(bop.players.slice(1).filter(actor=>actor.ap===2)).toHaveLength(1);
});

test('missed openings expire routes while normal clock catch-up persists and never reruns them',async()=>{
    const game = await fixture();
    const queued = await put(game,0,closed,[tile(1,1)]);
    const who = queued.bop.players[0].id;
    const state = (await read(game,opens+86400000+minute)).bop;
    expect(state.roundNumber).toBe(2);
    expect(state.players[0]).toMatchObject({position:tile(1,2),ap:4});
    expect(state.inbox[who].find(event=>event.action==='premoveResult').reason).toMatch(/ended/);
    expect(state.audit.some(event=>event.action==='move')).toBe(false);
});

test('manual first opening credits once, non-credit reopens do not, and pause invalidates queues',async()=>{
    const game = await fixture({dailyMode:'manual'});
    await put(game,0,closed,[tile(1,1)]);
    const initial = (await changeTiming(game,opens,'open')).bop;
    expect(initial.players[0]).toMatchObject({position:tile(1,1),ap:1});
    expect(initial.roundNumber).toBe(1);
    await changeTiming(game,opens+minute,'duration',{minutes:5});
    await changeTiming(game,opens+2*minute,'close');
    await put(game,0,opens+3*minute,[tile(1,0)],2);
    const second = (await changeTiming(game,opens+4*minute,'open')).bop;
    expect(second.players[0]).toMatchObject({position:tile(1,0),ap:0});
    expect(second.roundNumber).toBe(1);
    await changeTiming(game,opens+5*minute,'close');
    await put(game,0,opens+6*minute,[tile(0,0)],4);
    const paused = await transition(game.id,{clock:clock(opens+7*minute),action:'pause',
        apply:state=>adminCommand(state,{action:'pause',reason:'Pause fixture'},opens+7*minute,true)});
    expect(paused.bop.premoves[initial.players[0].id]).not.toHaveProperty('order');
});

test('session-clock routes follow the first real opening and do not add active-time AP',async()=>{
    const game = await fixture({timing:'session'});
    await put(game,0,closed,[tile(1,1)]);
    const {bop} = await read(game,opens+12*minute);
    expect(bop.players[0]).toMatchObject({position:tile(1,2),ap:2});
    expect(bop.roundNumber).toBe(1);
    expect(bop.inbox[bop.players[0].id].find(item=>item.action==='premoveResult').reason).toMatch(/Insufficient AP/);
});

test('a later daily boundary cannot fund an earlier route after a delayed wake', async()=>{
    const game = await fixture({apTime:'21:30'});
    await read(game,opens);
    const tomorrow = opens+86400000;
    await Game.updateOne({_id:game.id},{$set:{'bop.players.0.ap':0}});
    const queued = await put(game,0,tomorrow-minute,[tile(1,1)]);
    const {bop} = await read(game,tomorrow+45*minute);
    expect(bop.players[0]).toMatchObject({position:tile(1,2),ap:2});
    expect(bop.inbox[queued.bop.players[0].id].find(item=>item.action==='premoveResult')).toMatchObject({
        reason:'Insufficient AP.',timestamp:tomorrow
    });
    expect(bop.roundNumber).toBe(2);
});

test('a bridge and factory capture have precisely the same effects as Live movement', async()=>{
    const water = {...map,terrainRows:[...map.terrainRows],resourceSites:[{x:1,y:0,resource:'wood'}]};
    water.terrainRows[1] = '.R......';
    const game = await fixture({adjMap:water});
    await Game.updateOne({_id:game.id},{$set:{'bop.players.0.wood':9,'bop.players.0.ap':9}});
    const path = [{...tile(1,1),buildBridge:true},tile(1,0)];
    const before = await read(game,closed);
    const { accrueRounds } = require('../libs/bop/lifecycle');
    accrueRounds(before.bop,1);
    const live = performAs(before.bop,before.bop.players[0],{action:'move',path},opens);
    await put(game,0,closed,path);
    const {bop} = await read(game,opens);
    expect(bop.players[0]).toEqual(before.bop.players[0]);
    expect(bop.map).toEqual(before.bop.map);
    expect(bop.audit.find(event=>event.action==='move').details).toEqual(live.details);
});

test('concurrent private ballot and queue preserve both private sequences and the public revision', async()=>{
    const game = await fixture({dailyMode:'manual'});
    await changeTiming(game,opens,'open');
    await changeTiming(game,opens+minute,'close');
    await Game.updateOne({_id:game.id},{$set:{'bop.players.2.hp':0,'bop.players.2.ap':0}});
    const at=opens+2*minute;
    const previous = (await read(game,at)).bop;
    const ballot = () => transition(game.id,{clock:clock(at),privateWrite:true,revision:previous.revision,apply:state=>{
        const { operate } = require('../libs/bop/council');
        return operate(state,state.players[2],{action:'juryVote',closes:state.council.jury.closes,choice:null});
    }});
    await Promise.all([ballot(),put(game,0,at,[tile(1,1)]),read(game,at)]);
    const {bop} = await read(game,at);
    expect(bop.revision).toBe(previous.revision);
    expect(bop.council.sequence).toBe(previous.council.sequence+1);
    expect(bop.openingSequence).toBe(1);
    expect(bop.council.secret.jury[bop.players[2].id]).toBeNull();
    expect(bop.premoves[bop.players[0].id].order.path).toEqual([tile(1,1)]);
    const settled = await changeTiming(game,at+minute,'automatic');
    expect(settled.bop.premoves[bop.players[0].id].order).toBeTruthy();
    const configured = await changeTiming(game,at+2*minute,'configure',{
        config:{mode:'always',apTime:'21:00',schedule:{zone:'Asia/Singapore',duration:60,once:[],weekly:[]}}
    });
    expect(configured.bop.players[0].position).toEqual(tile(1,1));
    expect(configured.bop.roundNumber).toBe(1);
});
