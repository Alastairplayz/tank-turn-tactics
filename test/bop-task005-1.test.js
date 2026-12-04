const { INDUSTRY_VERSION, factoryKey } = require('../public/js/game-engine/bop-rules');
const { newState, join, start, accrueRounds, settleRounds } = require('../libs/bop/lifecycle');
const { performAs } = require('../libs/bop/actions');
const { adminCommand } = require('../libs/bop/admin');
const { sandboxControl } = require('../libs/bop/setup');
const { bopGame } = require('../libs/game_dto');
const { validateSchedule } = require('../libs/bop/session_clock');
const { makeMap, spawnCandidates } = require('../libs/bop/map');
const { inRange } = require('../public/js/game-engine/range-rules');
const planner = require('../public/js/game-engine/bop-planner');

const time = Date.parse('2026-12-05T11:00:00Z');
const site = (x,y,resource) => ({ x,y,resource });
const map = { width: 9, height: 9, terrainRows: Array(9).fill('.........'),
    resourceSites: [site(3,3,'wood'),site(5,4,'metal'),site(4,3,'metal')] };
function setup(options = {}) {
    const state = newState({ creator:'a', name:'A', mode:'sandbox', clockMode:'manual',
        economyVersion:INDUSTRY_VERSION, map, ...options });
    join(state,'b','B');
    join(state,'c','C');
    start(state,time);
    state.players[0].position = { x:0,y:3 };
    state.players[1].position = { x:1,y:1 };
    state.players[2].position = { x:0,y:2 };
    return state;
}
const collect = (state, actor, target = state.map.factories[0]) => performAs(state, actor, { action:'collectFactory', target });

test('neutral allowances are personal, Euclidean, available in round zero and never accumulate', () => {
    const state = setup();
    const [a,b,c] = state.players;
    expect(state.settings).toMatchObject({ production:2, neutralAllowance:1, factoryCollectionRange:3, startingAp:1, apIncome:1, startingWood:0, startingMetal:0 });
    expect(() => collect(state,c)).toThrow(/radius/);
    collect(state,a);
    collect(state,b);
    expect([a.wood,b.wood,c.wood,a.ap]).toEqual([1,1,0,1]);
    expect(state.map.factories[0].owner).toBeNull();
    a.position = { x:0,y:0 };
    a.position = { x:0,y:3 };
    expect(() => collect(state,a)).toThrow(/allowance/);
    accrueRounds(state,5);
    collect(state,a);
    expect(() => collect(state,a)).toThrow(/allowance/);
    expect(a.wood).toBe(2);
    a.position = { x:4,y:4 };
    b.position = { x:5,y:6 };
    collect(state,a,state.map.factories[1]);
    collect(state,b,state.map.factories[1]);
    expect([a.metal,b.metal]).toEqual([1,1]);
});

test('bulk collection skips ineligible sites and validates all reserves before mutating', () => {
    const state = setup({ settings:{ neutralAllowance:2 } });
    const a = state.players[0];
    a.position = { x:4,y:4 };
    a.metal = Number.MAX_SAFE_INTEGER;
    expect(() => performAs(state,a,{ action:'collectAllFactories' })).toThrow(/integer/);
    expect(state.industry.claims).toEqual({});
    expect(a.wood).toBe(0);
    a.metal = 0;
    for (let i=0;i<2;i++) performAs(state,a,{ action:'collectAllFactories' });
    expect([a.wood,a.metal,a.ap]).toEqual([2,4,1]);
    expect(() => performAs(state,a,{ action:'collectAllFactories' })).toThrow(/allowance/);
    expect(() => setup({ settings:{ neutralAllowance:11 } })).toThrow(/neutralAllowance/);
});

test('capture through a path pays remotely at the boundary and ownership changes cannot refresh claims', () => {
    const state = setup();
    const [a,b] = state.players;
    const [wood,,metal] = state.map.factories;
    a.position = { x:2,y:3 };
    a.ap = 10;
    collect(state,a,wood);
    performAs(state,a,{ action:'move', path:[{x:3,y:3},{x:4,y:3},{x:5,y:3}] });
    expect([wood.owner,metal.owner,a.wood,a.metal]).toEqual([a.id,a.id,1,0]);
    a.position = { x:8,y:8 };
    accrueRounds(state,2);
    expect([a.wood,a.metal,a.ap]).toEqual([5,4,9]);
    adminCommand(state,{ action:'correction', kind:'factory', tile:wood, operational:true, owner:null,
        confirm:true, reason:'Test release' },time);
    a.position = { x:2,y:3 };
    expect(() => collect(state,a,wood)).toThrow(/allowance/);
    collect(state,b,wood);
    adminCommand(state,{ action:'correction', kind:'factory', tile:wood, operational:false, owner:null,
        confirm:true, reason:'Test disabled' },time);
    adminCommand(state,{ action:'correction', kind:'factory', tile:wood, operational:true, owner:null,
        confirm:true, reason:'Test rebuilt and released' },time);
    expect(() => collect(state,b,wood)).toThrow(/allowance/);
    expect(state.industry.paid[factoryKey(wood)]).toBe(a.id);
});

test('clock modes use the same pending boundary income, and overflow is all-or-nothing', () => {
    const schedule = validateSchedule({ zone:'Asia/Singapore',duration:60,weekly:[],once:[{ start:'2026-12-05T19:00' }] },time);
    for (const clockMode of ['manual','timed','session']) {
        const state = setup({ clockMode, sessionSchedule:schedule, settings:{ roundInterval:10 } });
        const a = state.players[0];
        state.map.factories[0].owner = a.id;
        state.pending.production = 3;
        if (clockMode === 'manual') sandboxControl(state,{ action:'advance', count:3, confirm:true, reason:'Test' },time);
        else {
            expect(settleRounds(state,time+30*60000)).toBe(true);
            expect(settleRounds(state,time+30*60000)).toBe(false);
        }
        expect([a.wood,a.ap,state.roundNumber]).toEqual([9,4,3]);
        a.wood = Number.MAX_SAFE_INTEGER;
        state.pending.production = 1;
        expect(() => accrueRounds(state,1)).toThrow(/integer/);
        expect([a.ap,state.roundNumber,state.settings.production,state.pending.production]).toEqual([4,3,3,1]);
        state.status = 'paused';
        expect(() => accrueRounds(state,1)).toThrow(/active/);
    }
});

test('planner and sandbox reset preserve the version and private current-round entitlement', () => {
    const state = setup();
    const [a,b] = state.players;
    collect(state,a);
    collect(state,b);
    const view = bopGame({ bop:state },'a');
    expect(view.industry.claims).toEqual({ [a.id]:{'3,3':1} });
    expect(view.factories.every(factory => factory.stored === undefined)).toBe(true);
    const base = planner.baseline(view);
    const order = { type:'collectFactory', actor:a.id, tile:{ x:3,y:3 } };
    expect(planner.run(base,order).error).toMatch(/allowance/);
    expect(planner.run(base,{ ...order, actor:b.id }).error).toMatch(/unknown/);
    const advanced = planner.run(base,{ type:'advance' }).state;
    expect(planner.run(advanced,order).state.players[0].stats.wood.value).toBe(2);
    expect(a.wood).toBe(1);
    sandboxControl(state,{ action:'reset', reason:'Test reset',confirm:true },time+1);
    expect(state).toMatchObject({ economyVersion:2, epoch:2, industry:{ round:0,claims:{},paid:{} } });
});

test('shield follows the living tile occupant, absorbs damage first, and exposes only authorized HP', () => {
    const state = setup({ settings:{ startingWood:5 } });
    const [a,b] = state.players;
    a.position = { x:1,y:1 }; b.position = { x:1,y:3 }; b.ap = 5; a.ap = 3;
    performAs(state,a,{action:'buildFort'});
    expect(a.ap).toBe(3);
    expect(() => performAs(state,a,{action:'buildFort'})).toThrow(/unfortified/);
    expect(bopGame({bop:state},'a').players[0]).toMatchObject({ hp:3, shield:1 });
    expect(bopGame({bop:state},'b').players[0]).not.toHaveProperty('shield');
    performAs(state,a,{action:'move',path:[{x:2,y:1}]});
    expect(bopGame({bop:state},'a').players[0].shield).toBe(0);
    performAs(state,a,{action:'move',path:[{x:1,y:1}]});
    expect(bopGame({bop:state},'a').players[0].shield).toBe(1);
    performAs(state,b,{action:'attack',target:a.id,amount:1});
    expect(bopGame({bop:state},'a').players[0]).toMatchObject({ hp:3, shield:0 });
    state.forts.push({ ...a.position, durability:1 });
    performAs(state,b,{action:'attack',target:a.id,amount:2});
    expect(bopGame({bop:state},'a').players[0]).toMatchObject({ hp:2, shield:0 });
});

test('Riverlands C neutral access follows the approved geometric coverage',()=>{
    const arena = makeMap();
    const spawns = spawnCandidates(arena);
    const access = spawns.map(tile => ['wood','metal'].map(resource => arena.factories.some(site => site.resource === resource && inRange(tile,site,3))));
    expect([spawns.length, access.filter(([w,m])=>w||m).length, access.filter(([w])=>w).length,
        access.filter(([,m])=>m).length, access.filter(([w,m])=>w&&m).length]).toEqual([230,207,157,131,81]);
});
