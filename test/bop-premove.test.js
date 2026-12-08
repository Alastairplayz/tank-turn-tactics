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
    expect(opening.premoveView(queued.bop,queued.bop.players[0],closed).queue.orders[0].path).toEqual([tile(1,1)]);
    expect((await put(game,0,closed,[tile(1,1)],0,repeat)).bop.openingSequence).toBe(1);
    await expect(put(game,0,closed,[tile(0,2)],0)).rejects.toThrow(/changed/);
    const replaced = await put(game,0,closed,[tile(0,2),tile(0,3)],1);
    expect(replaced.bop.players[0]).toMatchObject({ap:0,wood:0,position:tile(1,2)});
    expect(bopGame(replaced,user(2))).not.toHaveProperty('premoves');
    expect(bopGame(replaced,null)).not.toHaveProperty('openingSequence');
    const persisted = await read(game,closed+minute);
    expect(persisted.bop.premoves[id].queue.id).not.toBe(queued.bop.premoves[id].queue.id);
    const cancelled = await transition(game.id,{clock:clock(closed+minute),openingWrite:true,
        apply:(state,now)=>opening.premove(state,state.players[0],{version:2,requestId:randomUUID()},now,true)});
    expect(cancelled.bop.premoves[id]).not.toHaveProperty('queue');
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
        expect(results[9].reason.message).toMatch(/changed/);
    } finally { failure.mockRestore(); }
    expect(Game.updateOne).toBe(original);
    const saved = (await read(game,opens+minute)).bop;
    expect(saved).toMatchObject({roundNumber:1,revision:2,lastOpeningWork:opens});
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
    const {bop} = await read(game,opens+minute);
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
    await changeTiming(game,opens,'open');
    const initial = (await read(game,opens+minute)).bop;
    expect(initial.players[0]).toMatchObject({position:tile(1,1),ap:1});
    expect(initial.roundNumber).toBe(1);
    await changeTiming(game,opens+minute,'duration',{minutes:5});
    await changeTiming(game,opens+2*minute,'close');
    await put(game,0,opens+3*minute,[tile(1,0)],3);
    await changeTiming(game,opens+4*minute,'open');
    const second = (await read(game,opens+5*minute)).bop;
    expect(second.players[0]).toMatchObject({position:tile(1,0),ap:0});
    expect(second.roundNumber).toBe(1);
    await changeTiming(game,opens+5*minute,'close');
    await put(game,0,opens+6*minute,[tile(0,0)],6);
    const paused = await transition(game.id,{clock:clock(opens+7*minute),action:'pause',
        apply:state=>adminCommand(state,{action:'pause',reason:'Pause fixture'},opens+7*minute,true)});
    expect(paused.bop.premoves[initial.players[0].id]).not.toHaveProperty('queue');
});

test('session-clock routes follow the first real opening and do not add active-time AP',async()=>{
    const game = await fixture({timing:'session'});
    await put(game,0,closed,[tile(1,1)]);
    const {bop} = await read(game,opens+12*minute);
    expect(bop.players[0]).toMatchObject({position:tile(1,1),ap:1});
    expect(bop.roundNumber).toBe(1);
    expect(bop.inbox[bop.players[0].id].find(item=>item.action==='premoveResult').outcome).toBe('success');
});

test('a delayed wake settles elapsed AP before executing at the actual time', async()=>{
    const game = await fixture({apTime:'21:30'});
    await read(game,opens);
    const tomorrow = opens+86400000;
    await Game.updateOne({_id:game.id},{$set:{'bop.players.0.ap':0}});
    const queued = await put(game,0,tomorrow-minute,[tile(1,1)]);
    const {bop} = await read(game,tomorrow+45*minute);
    expect(bop.players[0]).toMatchObject({position:tile(1,1),ap:1});
    expect(bop.inbox[queued.bop.players[0].id].find(item=>item.action==='premoveResult')).toMatchObject({
        outcome:'success',timestamp:tomorrow+45*minute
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
    const {bop} = await read(game,opens+minute);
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
    expect(bop.premoves[bop.players[0].id].queue.orders[0].path).toEqual([tile(1,1)]);
    const settled = await changeTiming(game,at+minute,'automatic');
    expect(settled.bop.premoves[bop.players[0].id].queue).toBeTruthy();
    const configured = await changeTiming(game,at+2*minute,'configure',{
        config:{mode:'always',apTime:'21:00',schedule:{zone:'Asia/Singapore',duration:60,once:[],weekly:[]}}
    });
    expect(configured.bop.players[0].position).toEqual(tile(1,2));
    expect((await read(game,at+3*minute)).bop.players[0].position).toEqual(tile(1,1));
    expect(configured.bop.roundNumber).toBe(1);
});

const twoOrders = (game,now,orders,version=0) => transition(game.id,{clock:clock(now),openingWrite:true,apply:state=>
    opening.premove(state,state.players[0],{version,requestId:randomUUID(),orders},now)});

test('Move then Attack waits for grace and a full cooldown after a delayed scheduler wake',async()=>{
    const game=await fixture();
    const initial=(await read(game,closed)).bop;
    const move={action:'move',path:[tile(1,1)]};
    const attack={action:'attack',target:initial.players[1].id,amount:1};
    await expect(twoOrders(game,closed,[move,attack,attack])).rejects.toThrow(/one or two/);
    await expect(twoOrders(game,closed,[{...attack,amount:1.5}])).rejects.toThrow(/positive/);
    await expect(twoOrders(game,closed,[{...attack,actor:initial.players[0].id}])).rejects.toThrow(/fields/);
    const queued=await twoOrders(game,closed,[move,attack]);
    expect(queued.bop.premoves[initial.players[0].id].queue.orders[1].from).toEqual(tile(1,1));
    const before=await read(game,opens+minute-1);
    expect(before.bop.players[0]).toMatchObject({ap:2,position:tile(1,2)});
    expect(before.bop.automationCheckAt).toBe(opens+minute);
    const delayed=opens+5*minute;
    const now=jest.spyOn(Date,'now').mockReturnValue(delayed);
    try { await require('../libs/bop/store').reconcileDueGames(); } finally { now.mockRestore(); }
    const first=await read(game,delayed);
    expect(first.bop.players[0]).toMatchObject({ap:1,position:tile(1,1)});
    expect(first.bop.automationCheckAt).toBe(delayed+2*minute);
    expect(first.bop.players[1].hp).toBe(3);
    expect((await read(game,delayed+2*minute-1)).bop.players[1].hp).toBe(3);
    await Promise.all(Array.from({length:6},()=>read(game,delayed+2*minute)));
    const result=await read(game,delayed+2*minute);
    expect(result.bop.players[1].hp).toBe(2);
    expect(result.bop.audit.filter(item=>item.action==='attack')).toHaveLength(1);
    expect(bopGame(result,user(3)).publicLog.some(item=>item.action==='attack')).toBe(false);
    expect(bopGame(result,user(3)).activity.some(item=>item.action==='attack')).toBe(false);
    expect(result.bop).not.toHaveProperty('automationCheckAt');
});

test('a persisted queued attack passes through a unit and the dependent Move waits for normal cooldown',async()=>{
    const game=await fixture();
    const {bop}=await read(game,closed);
    const [actor,intervening,target]=bop.players;
    const at=opens+minute;
    await twoOrders(game,closed,[{action:'attack',target:target.id,amount:1},{action:'move',path:[tile(1,1)]}]);
    const persisted=await Game.findById(game.id).lean();
    const original=persisted.bop.premoves[actor.id].queue;
    expect(original.orders[0]).toMatchObject({target:target.id,from:actor.position});
    const now=jest.spyOn(Date,'now').mockReturnValue(at);
    try { await Promise.all([require('../libs/bop/store').reconcileDueGames(),read(game,at),read(game,at)]); }
    finally { now.mockRestore(); }
    const first=await read(game,at);
    expect(first.bop.players[0]).toMatchObject({ap:2-bop.settings.attackCost,position:actor.position});
    expect(first.bop.players[1].hp).toBe(intervening.hp);
    expect(first.bop.players[2].hp).toBe(target.hp-bop.settings.attackDamage);
    expect(first.bop.premoves[actor.id].queue).toMatchObject({id:original.id,index:1,orders:original.orders});
    expect(first.bop.audit.filter(item=>item.action==='attack')).toHaveLength(1);
    expect(bopGame(first,user(2)).activity.some(item=>item.action==='attack')).toBe(false);
    expect(bopGame(first,user(3)).activity.some(item=>item.action==='attack')).toBe(true);
    expect((await read(game,at+2*minute-1)).bop.players[0].position).toEqual(actor.position);
    const complete=await read(game,at+2*minute);
    expect(complete.bop.players[0]).toMatchObject({ap:0,position:tile(1,1)});
    expect(complete.bop.premoves[actor.id]).not.toHaveProperty('queue');
});

test('an unaffordable queued attack discards its dependent Move without spending AP',async()=>{
    const game=await fixture();
    const {bop}=await read(game,closed);
    await twoOrders(game,closed,[{action:'attack',target:bop.players[2].id,amount:3},
        {action:'move',path:[tile(1,1)]}]);
    const result=(await read(game,opens+minute)).bop;
    expect(result.players[0]).toMatchObject({ap:2,position:tile(1,2)});
    expect(result.players[2].hp).toBe(3);
    expect(result.premoves[bop.players[0].id]).not.toHaveProperty('queue');
    expect(result.inbox[bop.players[0].id].find(item=>item.action==='premoveResult'))
        .toMatchObject({orderAction:'attack',outcome:'failed',reason:expect.stringMatching(/AP/)});
});

test('invalid Live orders preserve automation, successful Live orders clear it, and open cancellation is private',async()=>{
    const game=await fixture({dailyMode:'manual'});
    const {bop}=await read(game,closed);
    const id=bop.players[0].id;
    await twoOrders(game,closed,[{action:'move',path:[tile(1,1)]}]);
    await changeTiming(game,opens,'open');
    const manual=(action,now)=>transition(game.id,{clock:clock(now),action:action.action,apply:state=>{
        const result=performAs(state,state.players[0],action,now);
        opening.manualTakeover(state,state.players[0],now);
        return result;
    }});
    await expect(manual({action:'move',path:[tile(0,0)]},opens+1)).rejects.toThrow();
    expect((await read(game,opens+1)).bop.premoves[id].queue).toBeTruthy();
    await manual({action:'move',path:[tile(1,1)]},opens+2);
    expect((await read(game,opens+minute)).bop.premoves[id]).not.toHaveProperty('queue');
    await changeTiming(game,opens+2*minute,'close');
    const closedAgain=await read(game,opens+2*minute);
    await twoOrders(game,opens+2*minute,[{action:'move',path:[tile(1,0)]}],closedAgain.bop.premoves[id].version);
    const reopened=await changeTiming(game,opens+3*minute,'open');
    const cancelled=await transition(game.id,{clock:clock(opens+3*minute+1),openingWrite:true,apply:state=>opening.premove(
        state,state.players[0],{version:reopened.bop.premoves[id].version,requestId:randomUUID()},opens+3*minute+1,true)});
    expect(cancelled.bop.revision).toBe(reopened.bop.revision);
    expect(cancelled.bop.inbox[id].at(-1)).toMatchObject({outcome:'cancelled',privateOnly:true});
    expect((await read(game,opens+4*minute)).bop.players[0].position).toEqual(tile(1,1));
});

test.each([
    ['Attack then Move', target=>[{action:'attack',target,amount:1},{action:'move',path:[tile(1,1)]}]],
    ['Attack then Attack', target=>[{action:'attack',target,amount:1},{action:'attack',target,amount:1}]],
    ['Move then Move', ()=>[{action:'move',path:[tile(1,1)]},{action:'move',path:[tile(1,0)]}]]
])('%s commits each order once and respects matched origins',async(_,makeOrders)=>{
    const game=await fixture();
    const before=await read(game,closed);
    await twoOrders(game,closed,makeOrders(before.bop.players[1].id));
    const first=await read(game,opens+minute);
    expect(first.bop.audit.filter(item=>['move','attack'].includes(item.action))).toHaveLength(1);
    expect((await read(game,opens+3*minute-1)).bop.audit.filter(item=>['move','attack'].includes(item.action))).toHaveLength(1);
    expect((await read(game,opens+3*minute)).bop.audit.filter(item=>['move','attack'].includes(item.action))).toHaveLength(2);
});

test('closing during cooldown expires only the remaining order and does not affect an executed move',async()=>{
    const game=await fixture({dailyMode:'manual'});
    await twoOrders(game,closed,[{action:'move',path:[tile(1,1)]},{action:'move',path:[tile(1,0)]}]);
    await changeTiming(game,opens,'open');
    await read(game,opens+minute);
    const stopped=await changeTiming(game,opens+2*minute,'close');
    expect(stopped.bop.players[0]).toMatchObject({position:tile(1,1),ap:1});
    expect(stopped.bop.inbox[stopped.bop.players[0].id].filter(item=>item.action==='premoveResult').map(item=>item.outcome))
        .toEqual(['success','expired']);
    await changeTiming(game,opens+4*minute,'open');
    expect((await read(game,opens+7*minute)).bop.players[0].position).toEqual(tile(1,1));
});

test('a moved target is hit at its current tile with the normal shield and elimination effects',async()=>{
    const game=await fixture();
    const before=await read(game,closed);
    const victim=before.bop.players[1].id;
    await Game.updateOne({_id:game.id},{$set:{'bop.players.0.ap':3}});
    await twoOrders(game,closed,[{action:'attack',target:victim,amount:4},{action:'attack',target:victim,amount:1}]);
    await read(game,opens);
    await Game.updateOne({_id:game.id},{$set:{'bop.players.1.position':tile(2,1),'bop.forts':[{x:2,y:1,durability:1}]}});
    const first=await read(game,opens+minute);
    expect(first.bop.players[1].hp).toBe(0);
    expect(first.bop.forts).toHaveLength(0);
    expect(first.bop.players[0].ap).toBe(1);
    const end=await read(game,opens+3*minute);
    expect(end.bop.players[0].ap).toBe(1);
    expect(end.bop.audit.filter(item=>item.action==='attack')).toHaveLength(1);
    expect(end.bop.revision).toBe(first.bop.revision);
    expect(end.bop.inbox[end.bop.players[0].id].at(-1)).toMatchObject({outcome:'failed',privateOnly:true});
});
