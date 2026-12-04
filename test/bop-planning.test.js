const planner = require('../public/js/game-engine/bop-planner');
const estimates = require('../public/js/game-engine/bop-estimates');
const rules = require('../public/js/game-engine/bop-rules');
const pathfinder = require('../public/js/game-engine/bop-path');
const { DEFAULTS } = require('../libs/bop/settings');
const { perform } = require('../libs/bop/actions');
const { bopGame } = require('../libs/game_dto');
const { validatePlan } = require('../libs/bop/plan_validation');

const [A, B, C] = ['a', 'b', 'c'].map(char => char.repeat(24));
const tile = (x,y) => ({ x,y });
const rows = ['.M...R', '......', '......', '......'];
const dto = (pending = {}, overrides = {}) => ({
    size: { width: 6, height: 4 }, terrainRows: rows, factories: [], forts: [], loot: [],
    status: 'active', roundNumber: 4, revision: 6, settingsVersion: 1, settings: { ...DEFAULTS, ...overrides }, pending,
    players: [{ _id: A, user_id: 'alice', name: 'Alice', position: tile(0,0), alive: true, hp: 3, ap: 10, wood: 2, metal: 1, range: 2 },
        { _id: B, name: 'Bob', position: tile(2,0), alive: true }, { _id: C, name: 'Charlie', position: tile(5,1), alive: true }]
});
const exact = value => ({ kind: 'exact', value });
const interval = (min,max) => ({ kind: 'interval', min, max });
const unknown = { kind: 'unknown' };
const set = (actor, field, value) => ({ type: 'estimate', actor, field, value });
const obtain = (state, command) => {
    const result = planner.run(state, command);
    if (result.error) throw new Error(result.error);
    return result.state;
};
const reserves = (state, actor, field) => planner.find(state, actor).stats[field];
const bound = (state, actor, field) => estimates.bounds(reserves(state, actor, field));

test('snapshot respects independent assumed defaults, observed own data, and estimate validation', () => {
    const initial = planner.baseline(dto({}, { startingHp: 2, baseRange: 3 }));
    expect(reserves(initial, B, 'hp')).toMatchObject({ value: 2, source: 'assumed' });
    expect(reserves(initial, B, 'range')).toMatchObject({ value: 3, source: 'assumed' });
    expect(reserves(initial, B, 'ap')).toMatchObject({ kind: 'unknown' });
    expect(reserves(initial, A, 'ap')).toMatchObject({ value: 10, source: 'observed' });
    const first = obtain(initial, set(B, 'ap', interval(6,10)));
    expect(bound(first, B, 'ap')).toEqual([6,10]);
    expect(obtain(first, set(B, 'ap', interval(8,8))).players[1].stats.ap).toMatchObject({ kind: 'exact', value: 8 });
    const zero = obtain(first, set(B, 'ap', exact(0)));
    expect(bound(zero, B, 'ap')).toEqual([0,0]);
    expect(bound(obtain(zero, set(B, 'ap', unknown)), B, 'ap')).toBeNull();
    for (const invalid of [interval(10,6), interval(-1,6), interval(0,1.5), interval(1, Number.MAX_SAFE_INTEGER + 1), { kind: 'exact' }]) {
        expect(planner.run(first, set(B, 'ap', invalid)).error).toMatch(/AP/);
    }
    expect(planner.run(first, set(B, 'hp', interval(0,2))).error).toMatch(/HP/);
    expect(bound(first, B, 'range')).toEqual([3,3]);
    expect(obtain(first, set(B, 'ap', interval(6,10)))).toBe(first);
});

test('rounds, credits, absolute edits, and forecast are replayable without applying any action', () => {
    const initial = planner.baseline(dto());
    const steps = [set(A,'ap',interval(6,10)), { type:'advance' },
        { type:'transferBundle', actor:A, target:B, amounts:{ ap:3 }, confirm:true },
        set(B,'ap',exact(2)), { type:'transferBundle', actor:B, target:A, amounts:{ ap:2 }, confirm:true }, { type:'advance' }];
    const plan = planner.replay(initial, steps);
    expect(bound(plan,A,'ap')).toEqual([7,11]);
    expect(reserves(plan,C,'ap')).toMatchObject({ kind:'unknown', knownDelta:2 });
    expect(bound(plan,B,'ap')).toEqual([1,1]);
    expect(planner.replay(initial, steps.slice(0,3)).players[1].stats.ap).toMatchObject({ kind:'unknown', knownDelta:4 });
    expect(planner.replay(initial, steps.slice(0,1)).round).toBe(4);
    const base = planner.replay(initial, [steps[0]]);
    const forecast = planner.run(base, { type:'transferBundle', actor:A, target:B, amounts:{ap:12} }, true);
    expect(forecast.forecast).toEqual({ possible:6, guaranteed:10 });
    expect(base.round).toBe(4);
    expect(base.events).toHaveLength(1);
    const changed = obtain(planner.replay(planner.baseline(dto({apIncome:2})), [steps[0]]), {type:'advance'});
    expect(bound(changed,A,'ap')).toEqual([8,12]);
    expect(changed.settings.apIncome).toBe(2);
    expect(estimates.forecast(unknown, 12, 4, 1)).toBeNull();
    expect(estimates.forecast(interval(6,10), 12, 4, 0)).toEqual({ possible:null, guaranteed:null });
});

test('conditional bundle narrows all costs in a single transition or changes nothing', () => {
    const start = planner.replay(planner.baseline(dto()), [
        set(A,'ap',interval(6,10)), set(A,'wood',interval(2,5)), set(B,'ap',interval(1,3))
    ]);
    const send = { type:'transferBundle', actor:A, target:B, amounts:{ ap:8, wood:3 } };
    const preview = planner.run(start, send, true);
    expect(preview.classification).toBe('conditional');
    expect(preview.assumptions.map(item => item.field)).toEqual(['ap','wood']);
    expect(planner.run(start, send).error).toMatch(/Confirm/);
    const after = obtain(start, { ...send, confirm:true });
    expect(bound(after,A,'ap')).toEqual([0,2]);
    expect(bound(after,A,'wood')).toEqual([0,2]);
    expect(bound(after,B,'ap')).toEqual([9,11]);
    expect(reserves(after,B,'wood')).toMatchObject({ kind:'unknown', knownDelta:3 });
    expect(bound(start,A,'ap')).toEqual([6,10]);
    const impossible = planner.run(start, { ...send, confirm:true, amounts:{ ap:8, wood:6 } });
    expect(impossible.classification).toBe('unaffordable');
    expect(bound(start,A,'wood')).toEqual([2,5]);
    const guaranteed = obtain(start, { ...send, amounts:{ ap:4 } });
    expect(bound(guaranteed,A,'ap')).toEqual([2,6]);
    const future = obtain(obtain(start, {type:'advance'}), {type:'advance'});
    expect(bound(future,A,'ap')).toEqual([8,12]);
    expect(planner.run(future, { ...send, amounts:{ap:12} }).error).toMatch(/Confirm/);
});

test('conditional range and HP outcomes fork without changing enemy secrets or live state', () => {
    const game = dto();
    game.players[1].position = tile(3,0);
    const initial = planner.baseline(game);
    const steps = [set(A,'range',interval(2,4)), set(B,'hp',interval(1,3)), set(B,'wood',exact(2)),
        { type:'fort', tile:tile(3,0), value:0 }];
    const start = planner.replay(initial, steps);
    const shot = { type:'attack', actor:A, target:B, amount:1, confirm:true };
    expect(planner.run(start, shot, true).outcomes.map(item => item.id)).toEqual(['eliminate','survive']);
    const survives = obtain(start, { ...shot, outcome:'survive' });
    const killed = obtain(start, { ...shot, outcome:'eliminate' });
    expect(bound(survives,A,'range')).toEqual([3,4]);
    expect(bound(survives,B,'hp')).toEqual([1,2]);
    expect(bound(killed,B,'hp')).toEqual([0,0]);
    expect(bound(killed,B,'ap')).toEqual([0,0]);
    expect(killed.loot[0].wood.value).toBe(2);
    expect(start.players[1].alive).toBe(true);
    expect(game.players[1]).not.toHaveProperty('hp');
    expect(planner.run(initial, { ...shot, target:B }).error).toMatch(/range/);
    expect(planner.run(planner.replay(initial, steps.slice(0,3)), shot).error).toMatch(/unknown fortification/);
    expect(planner.run(start,{ type:'upgrade',actor:A }).error).toMatch(/exact starting range/);
    const mountain = obtain(start, { type:'position', actor:A, tile:tile(1,0) });
    expect(planner.effectiveBounds(mountain, planner.find(mountain,A))).toEqual([3,5]);
});

test('shot geometry handles blockers in either direction and excludes corner contact', () => {
    for (const [start,end,blocked] of [[tile(0,0),tile(4,0),tile(2,0)], [tile(0,0),tile(0,4),tile(0,2)],
        [tile(0,0),tile(4,4),tile(2,2)], [tile(0,0),tile(5,2),tile(2,1)]]) {
        expect(rules.crossesTile(start,end,blocked)).toBe(true);
        expect(rules.crossesTile(end,start,blocked)).toBe(true);
        expect(rules.shotBlocker([{alive:false,position:blocked}],start,end)).toBeUndefined();
        expect(rules.shotBlocker([{alive:true,position:blocked}],start,end)).toBeDefined();
    }
    expect(rules.crossesTile(tile(0,0),tile(3,3),tile(1,0))).toBe(false);
});

test('path solver preserves weighted route, waypoints, blockers, bridge choices and whole route cost', () => {
    const game = dto();
    const from = tile(0,0);
    const route = pathfinder.route(game, from, [tile(1,0),tile(2,1)]);
    expect(route.path.map(({x,y}) => ({x,y}))).toEqual([tile(1,0),tile(1,1),tile(2,1)]);
    expect(route.ap).toBe(4);
    expect(pathfinder.route(game,from,[tile(2,0)])).toBeNull();
    const bridge = pathfinder.route(game,from,[tile(5,0),tile(4,0),tile(5,0)],true);
    expect(bridge.path.filter(point => point.buildBridge)).toHaveLength(1);
    expect(bridge.wood).toBe(2);
});

test('new progressive prices and atomic live bundle preserve old fallback and public privacy', () => {
    const settings = { ...DEFAULTS };
    expect([2,3,4].map(range => rules.upgradePrice(settings,range))).toEqual([2,4,6]);
    expect(rules.upgradePrice({ upgradeCost:2, baseRange:2 }, 3)).toBe(2);
    expect(rules.collectionRange({})).toBe(1);
    expect(rules.collectionRange(settings)).toBe(2);
    const state = { status:'active', revision:0, map:{ width:6,height:4, terrainRows:rows,factories:[] }, settings,
        audit:[], loot:[], forts:[], players:[
            { id:A,user:'alice',position:tile(0,0),hp:3,ap:8,wood:5,metal:3,range:2 },
            { id:B,user:'bob',position:tile(2,0),hp:3,ap:1,wood:0,metal:0,range:2 },
            { id:C,user:'c',position:tile(1,0),hp:3,ap:1,wood:0,metal:0,range:2 }
        ] };
    expect(() => perform(state,'alice',{ action:'attack',target:B,amount:1 })).toThrow(/line of fire/);
    for (const amounts of [{ap:1,wood:6},{ap:0},{ap:-1},{ap:1.1},{wrong:1}]) {
        expect(() => perform(state,'alice',{ action:'transferBundle',target:B,amounts })).toThrow();
        expect(state.players[0]).toMatchObject({ ap:8,wood:5,metal:3 });
    }
    const event = perform(state,'alice',{ action:'transferBundle',target:B,amounts:{ap:2,wood:1,metal:1} });
    expect(state.players[0]).toMatchObject({ ap:6,wood:4,metal:2 });
    expect(state.players[1]).toMatchObject({ ap:3,wood:1,metal:1 });
    state.audit.push({ action:'transferBundle', actor:'alice',round:0,timestamp:0,...event });
    expect(bopGame({bop:state},'bob').activity[0].amounts).toEqual({ap:2,wood:1,metal:1});
    expect(bopGame({bop:state},'c').activity).toEqual([]);
    expect(bopGame({bop:state},'c').publicLog[0]).not.toHaveProperty('amounts');
});

test('validation migrates scalar estimates and rejects invalid interval and oversized commands', () => {
    const game = { bop: { players: dto().players.map((player,index) => ({
        id:player._id,user:index === 0 ? 'alice' : 'other',name:player.name,color:player.color
    })) } };
    const baseline = planner.baseline(dto());
    baseline.players[1].stats.ap = null;
    baseline.players[1].stats.hp = 3;
    const contents = { schemaVersion:1,name:'Review',notes:'',baseline,commands:[
        { ...set(B,'ap',interval(6,10)) }, {type:'advance'}
    ], parent:null };
    const valid = validatePlan(contents,game,'alice');
    expect(valid.schemaVersion).toBe(2);
    expect(valid.baseline.players[1].stats.ap.kind).toBe('unknown');
    expect(bound(planner.replay(valid.baseline,valid.commands),B,'ap')).toEqual([7,11]);
    expect(() => validatePlan({ ...contents, commands:[set(B,'ap',interval(10,6))] },game,'alice')).toThrow(/AP/);
    expect(() => validatePlan({ ...contents, commands:Array(501).fill({type:'advance'}) },game,'alice')).toThrow(/limits/);
});

test('scenario industry and defense use saved rates and cost rules without changing live state', () => {
    const game = dto({production:2});
    game.factories = [{...tile(1,1),resource:'metal',operational:true,owner:A,stored:0}];
    const initial = planner.baseline(game);
    const before = JSON.stringify(game);
    const commands = [
        {type:'advance'}, {type:'collectFactory',actor:A,tile:tile(1,1)},
        {type:'fort',tile:tile(0,0),value:0}, set(A,'wood',exact(5)),
        {type:'buildFort',actor:A},{type:'demolishFort',actor:A},
        {type:'move',actor:A,path:[tile(0,1),tile(1,1)]},{type:'demolishFactory',actor:A},
        set(A,'wood',exact(3)),{type:'rebuildFactory',actor:A},{type:'advance'}
    ];
    const factoryReady = planner.replay(initial,commands.slice(0,1));
    expect(factoryReady.factories[0].stock.value).toBe(2);
    expect(bound(planner.replay(initial,commands.slice(0,2)),A,'metal')).toEqual([3,3]);
    expect(planner.replay(initial,commands.slice(0,5)).forts['0,0']).toBe(1);
    const rebuilt = planner.replay(initial,commands);
    expect(rebuilt.factories[0]).toMatchObject({ operational:true,owner:A,stock:{value:2} });
    expect(bound(rebuilt,A,'wood')).toEqual([0,0]);
    expect(rebuilt.round).toBe(6);
    expect(JSON.stringify(game)).toBe(before);
});

test('multi-resource reachability considers the bridge option without inventing wood', () => {
    const world = { ...dto(), players:[], terrainRows:['.R.'], size:{width:3,height:1} };
    expect(pathfinder.affordable(world,tile(0,0),{ap:2,wood:0}).has('2,0')).toBe(false);
    expect(pathfinder.affordable(world,tile(0,0),{ap:2,wood:2}).has('2,0')).toBe(true);
    const route = pathfinder.route(world,tile(0,0),[tile(2,0)],true,new Map([['1,0',false]]));
    expect(route.ap).toBe(3);
    expect(route.wood).toBe(0);
});
