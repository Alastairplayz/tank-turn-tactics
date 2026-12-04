const { TIMED_DEFAULTS, durationMinutes } = require('../libs/bop/settings');
const { newState, join, start, settleRounds, intervalMs, accrueRounds } = require('../libs/bop/lifecycle');
const { lobbySettings, addFictional, sandboxControl } = require('../libs/bop/setup');
const { adminCommand } = require('../libs/bop/admin');
const { performAs } = require('../libs/bop/actions');
const { trace } = require('../public/js/game-engine/bop-path');
const planner = require('../public/js/game-engine/bop-planner');
const { bopGame, sandboxGame } = require('../libs/game_dto');

const position = (x,y,buildBridge=false) => ({ x,y,buildBridge });
const arena = { width:5,height:5,terrainRows:['.....','..R..','.....','.....','.....'],
    resourceSites:[{ x:1,y:0,resource:'wood' }] };
const time = 1000;
const copy = value => JSON.parse(JSON.stringify(value));
function sandbox(clockMode='manual') {
    const state=newState({mode:'sandbox',clockMode,creator:'controller',controllerOnly:true,map:arena});
    addFictional(state,'A');addFictional(state,'B');addFictional(state,'C');addFictional(state,'D');
    return state;
}
function command(state,action,input={},now=time) {
    return sandboxControl(state,{...input,action,confirm:true,reason:'Local test'},now);
}
function publicGame(state,key) {
    return bopGame({_id:'isolated',name:'Test',ruleset:'bop-002',hasStarted:true,bop:state},key);
}

test('minute timing is explicit, legacy units and paused remaining are preserved', () => {
    const standard = newState({mode:'standard', creator:'a', name:'A', minuteMode:true, map:arena});
    const quick = newState({mode:'custom', creator:'a', name:'A', settings:{roundInterval:1},map:arena});
    const oldHour = newState({creator:'a',name:'A',map:arena});
    const oldMinute = newState({creator:'a',name:'A',minuteMode:true,map:arena});
    for(const state of [standard,quick,oldHour,oldMinute]) { join(state,'b','B');start(state,time); }
    expect(standard.settings).toEqual(TIMED_DEFAULTS);
    expect(standard.nextRoundAt-time).toBe(86400000);
    expect(quick.nextRoundAt-time).toBe(60000);
    expect(oldHour.nextRoundAt-time).toBe(86400000);
    expect(oldMinute.nextRoundAt-time).toBe(1440000);
    expect(durationMinutes({value:24,unit:'hours'})).toBe(1440);
    expect(durationMinutes({value:30,unit:'days'})).toBe(43200);
    for(const invalid of [0,-1,1.5,43201,Number.MAX_SAFE_INTEGER,'1']) {
        expect(()=>durationMinutes({value:invalid,unit:'minutes'})).toThrow(/duration/);
    }
    oldMinute.pending={roundInterval:5,apIncome:2};
    const boundary=oldMinute.nextRoundAt;
    expect(settleRounds(oldMinute,boundary)).toBe(true);
    expect(oldMinute.nextRoundAt-boundary).toBe(300000);
    adminCommand(oldHour,{action:'pause',reason:'Test'},time+10);
    expect(oldHour.remainingMs).toBe(86400000-10);
    adminCommand(oldHour,{action:'resume',reason:'Test'},time+100);
    expect(oldHour.nextRoundAt).toBe(time+86400000+90);
});

test('manual accrual and exceptional timed advancement use the same AP and factory accounting', () => {
    const manual = sandbox();
    start(manual,time);
    const timed = copy(manual);
    timed.clockMode='timed';
    timed.nextRoundAt=time+intervalMs(timed);
    for(const state of [manual,timed]){
        state.map.factories[0].owner=state.players[0].id;
        state.pending={apIncome:2,production:2};
        state.players.at(-1).hp=0;state.players.at(-1).ap=0;
    }
    expect(manual.nextRoundAt).toBeNull();
    expect(settleRounds(manual,Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(()=>command(manual,'advance',{count:0})).toThrow(/500/);
    command(manual,'advance',{count:3},time);
    expect(settleRounds(timed,time+3*intervalMs(timed))).toBe(true);
    expect(manual.players.map(p=>p.ap)).toEqual([7,7,7,0]);
    expect(manual.players.map(p=>p.ap)).toEqual(timed.players.map(p=>p.ap));
    expect(manual.map.factories[0].stored).toBe(2);
    expect(manual.map.factories).toEqual(timed.map.factories);
    expect(settleRounds(timed,time+3*intervalMs(timed))).toBe(false);
    const forced=adminCommand(timed,{action:'forceRound',confirm:true,reason:'Exception'},time+3*intervalMs(timed)+50);
    expect(forced.details).toMatchObject({from:4,to:4,reason:'Exception'});
    expect(timed.nextRoundAt).toBe(time+4*intervalMs(timed)+50);
    expect(timed.players[0].ap).toBe(9);
    command(manual,'clock',{clockMode:'timed',duration:{value:1,unit:'minutes'}},time+10);
    expect(manual.nextRoundAt).toBe(time+60010);
    command(manual,'clock',{clockMode:'manual'},time+20);
    expect(manual.nextRoundAt).toBeNull();
});

test('lobby edits and manual deployment reject invalid maps and preserve distinct fictional identities', () => {
    const state=sandbox();
    const [a,b]=state.players;
    expect(new Set(state.players.map(p=>p.id)).size).toBe(4);
    expect(state.players.every(p=>p.user===null&&p.fictional)).toBe(true);
    command(state,'spawn',{target:a.id,tile:{x:0,y:0}});
    expect(()=>command(state,'spawn',{target:b.id,tile:{x:0,y:0}})).toThrow(/unoccupied/);
    expect(()=>command(state,'spawn',{target:b.id,tile:{x:1,y:0}})).toThrow(/unoccupied/);
    expect(()=>lobbySettings(state,{map:{width:2,height:2,terrainRows:['.R','RR']}})).toThrow(/roster/);
    lobbySettings(state,{duration:{value:5,unit:'minutes'},settings:{startingAp:2}});
    start(state,time);
    expect(state.players[0].position).toEqual({x:0,y:0});
    expect(state.players.every(p=>p.ap===2)).toBe(true);
    expect(()=>command(state,'addActor',{name:'New'})).toThrow(/locked/);
    expect(()=>lobbySettings(state,{settings:{apIncome:3}})).toThrow(/locked/);
});

test('manual loops, bridges and captures are applied in exact order by live and planner', () => {
    const state=newState({mode:'custom',creator:'a',name:'A',map:arena,settings:{startingAp:12}});
    join(state,'b','B');start(state,time);
    const [a,b]=state.players;
    a.position={x:0,y:0};b.position={x:4,y:4};a.wood=2;
    const path=[position(1,0),position(0,0),position(0,1),position(1,1),position(2,1,true),
        position(1,1),position(2,1),position(1,1),position(0,1),position(0,0)];
    const view=publicGame(state,'a');
    const preview=trace(view,a.position,path,a);
    expect(preview.ap).toBe(10);
    expect(preview.wood).toBe(2);
    expect(preview.costs[6].terrain).toBe('B');
    expect(preview.captures[0]).toMatchObject({x:1,y:0});
    const original=JSON.stringify(state);
    const snap=planner.baseline(view);
    const projected=planner.run(snap,{type:'move',actor:a.id,path}).state;
    expect(JSON.stringify(state)).toBe(original);
    expect(projected.players[0].stats.ap.value).toBe(2);
    expect(projected.factories[0].owner).toBe(a.id);
    expect(()=>performAs(state,a,{action:'move',path:[position(1,0),position(2,1)]})).toThrow(/orthogonally/);
    expect(JSON.stringify(state)).toBe(original);
    const live=performAs(state,a,{action:'move',path});
    expect(live.details.path).toHaveLength(10);
    expect(state.map.factories[0].owner).toBe(a.id);
    expect(a.position).toEqual({x:0,y:0});
    expect([a.ap,a.wood]).toEqual([2,0]);
});

test('sandbox executes move, transfer, move, upgrade, collection and reset without touching real membership', () => {
    const state=sandbox();
    start(state,time);
    const [a,b,c,d]=state.players;
    const opening=copy(state.sandboxOpening);
    a.position={x:0,y:0};b.position={x:0,y:2};c.position={x:4,y:4};d.position={x:4,y:0};
    b.ap=3;
    performAs(state,a,{action:'move',path:[position(0,1)]});
    performAs(state,b,{action:'transferBundle',target:a.id,amounts:{ap:3}});
    performAs(state,a,{action:'move',path:[position(0,0),position(1,0),position(2,0)]});
    expect(a.ap).toBe(0);
    expect(state.map.factories[0].owner).toBe(a.id);
    command(state,'advance',{count:4});
    performAs(state,a,{action:'upgrade'});
    expect(a.range).toBe(4);
    performAs(state,a,{action:'collectFactory',target:{x:1,y:0}});
    expect(a.wood).toBe(2);
    command(state,'reserves',{target:a.id,values:{ap:2}});
    performAs(state,a,{action:'attack',target:d.id,amount:1});
    expect(d.hp).toBe(2);
    expect(a.ap).toBe(1);
    expect(()=>command(state,'reserves',{target:a.id,values:{hp:99}})).toThrow(/HP|hp/);
    expect(()=>command(state,'reserves',{target:a.id,values:{hp:0}})).toThrow(/elimination/);
    command(state,'reserves',{target:c.id,values:{hp:0},eliminate:true});
    command(state,'reserves',{target:d.id,values:{hp:0},eliminate:true});
    command(state,'reserves',{target:b.id,values:{hp:0},eliminate:true});
    expect(state.status).toBe('finished');
    expect(()=>accrueRounds(state,1)).toThrow(/active/);
    expect(sandboxGame({_id:'x',bop:state},'controller').players[0].ap).toBe(a.ap);
    command(state,'reset',{},time+50);
    expect(state.players).toEqual(opening.players);
    expect(state.map).toEqual(opening.map);
    expect(state).toMatchObject({epoch:2,roundNumber:0,status:'active',nextRoundAt:null});
});

test('grouped intelligence validates together, preserves exact zero and replays as one command', () => {
    const state=newState({mode:'custom',creator:'a',name:'A',map:arena});
    join(state,'b','B');start(state,time);
    const base=planner.baseline(publicGame(state,'a'));
    const actor=base.players[1]._id;
    const cmd={type:'estimates',actor,values:{ap:{kind:'interval',min:6,max:10},wood:{kind:'exact',value:0},
        metal:{kind:'unknown'},hp:{kind:'interval',min:1,max:3}}};
    const broken={...cmd,values:{...cmd.values,hp:{kind:'exact',value:0}}};
    expect(planner.run(base,broken).error).toMatch(/HP/);
    expect(base.players[1].stats.ap.kind).toBe('unknown');
    const next=planner.replay(base,[cmd]);
    expect(next.events).toHaveLength(1);
    expect(next.players[1].stats).toMatchObject({ap:{min:6,max:10},wood:{kind:'exact',value:0},metal:{kind:'unknown'}});
    expect(next.checkpoint).toBe(1);
});
