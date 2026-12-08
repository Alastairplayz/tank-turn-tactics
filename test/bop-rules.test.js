const council = require('../libs/bop/council');
const template = require('../config/maps/riverlands-c.json');
const { makeMap, spawnCandidates, sampleSpawns } = require('../libs/bop/map');
const { newState, join, start, participant, settleRounds, accrueRounds } = require('../libs/bop/lifecycle');
const { perform, effectiveRange } = require('../libs/bop/actions');
const { adminCommand } = require('../libs/bop/admin');
const { bopGame } = require('../libs/game_dto');

const map = {
    width: 6, height: 5, terrainRows: ['.MRB..', '..F...', '.F....', '......', '......'],
    resourceSites: [{ x: 4, y: 1, resource: 'wood' }, { x: 0, y: 4, resource: 'metal' }]
};
const location = (x, y, buildBridge) => buildBridge === undefined ? { x, y } : { x, y, buildBridge };

function fixture(actorLocation = location(0, 0), targetLocation = location(5, 4), third = false) {
    const state = newState({ map, creator: 'a', name: 'A', minuteMode: true, settings: { maxRange: 3, upgradeCostStep: 0, factoryCollectionRange: 1 } });
    join(state, 'b', 'B');
    if (third) join(state, 'c', 'C');
    start(state, 0);
    const a = participant(state, 'a');
    const b = participant(state, 'b');
    a.position = actorLocation;
    b.position = targetLocation;
    if (third) participant(state, 'c').position = location(5, 3);
    return { state, a, b };
}

test('Riverlands has 16 operational neutral land factories and one two-tile crossing', () => {
    const config = makeMap();
    expect(config).toMatchObject({ width: 17, height: 17 });
    expect(config.factories).toHaveLength(16);
    expect(new Set(config.factories.map(site => site.x + ',' + site.y)).size).toBe(16);
    for (const resource of ['wood', 'metal']) expect(config.factories.filter(site => site.resource === resource)).toHaveLength(8);
    expect(config.factories.filter(site => site.resource === 'metal' && config.terrainRows[site.y][site.x] === '.')).toHaveLength(3);
    expect(config.factories.every(site => site.operational && !site.owner && site.stored === 0
        && ['.', 'F', 'M'].includes(config.terrainRows[site.y][site.x]))).toBe(true);
    const bridges = config.terrainRows.flatMap((row, y) => [...row].flatMap((tile, x) => tile === 'B' ? [location(x, y)] : []));
    expect(bridges).toEqual([location(9, 1), location(10, 1)]);
    config.terrainRows[1] = 'X';
    expect(makeMap().terrainRows[1]).toBe(template.terrainRows[1]);
});

test('custom maps, randomized eligible spawns, observer separation and clear capacity checks', () => {
    const custom = { width: 18, height: 18, terrainRows: Array(18).fill('.'.repeat(18)), resourceSites: [] };
    expect(makeMap(custom)).toMatchObject({ width: 18, height: 18 });
    expect(() => makeMap({ ...custom, terrainRows: ['..'] })).toThrow(/rectangular/);
    expect(() => makeMap({ ...map, resourceSites: [{ x: 2, y: 0, resource: 'wood' }] })).toThrow(/land/);
    const state = newState({ creator: 'admin', observer: true, minuteMode: true });
    expect(state.players).toHaveLength(0);
    expect(() => join(state, 'admin', 'Admin')).toThrow(/observer/);
    expect(() => start(state, 0)).toThrow(/two/);
    for (let i = 0; i < 25; i++) join(state, String(i), 'Player ' + i);
    start(state, 0);
    const eligible = spawnCandidates(state.map);
    const spawns = state.players.map(player => player.position);
    expect(new Set(spawns.map(tile => JSON.stringify(tile))).size).toBe(25);
    expect(eligible).toEqual(expect.arrayContaining(spawns));
    expect(sampleSpawns(state.map, 2, (i, end) => end - 1)).not.toEqual(sampleSpawns(state.map, 2, i => i));
    expect(() => start(state, 0)).toThrow(/started/);
    expect(() => join(state, 'late', 'Late')).toThrow(/started/);
    const tiny = newState({ creator: 'a', name: 'A', map: { width: 2, height: 2, terrainRows: ['.R', 'RR'] } });
    expect(() => join(tiny, 'b', 'B')).toThrow(/too few eligible/);
});

test('movement validates the whole weighted path and builds or destroys bridges atomically', () => {
    const { state, a } = fixture(location(0, 0), location(3, 1));
    const move = path => perform(state, 'a', { action: 'move', path });
    a.ap = 10;
    a.wood = 4;
    const snapshot = JSON.stringify(state);
    const invalid = [
        [location(1, 0), location(2, 1)], [location(1, 0), location(6, 0)],
        [location(0, 1), location(1, 1), location(2, 1), location(3, 1)],
        [location(1, 0), location(2.5, 0)], [location(1, 0, true)], [location(1, 0, 'true')], []
    ];
    invalid.forEach(path => {
        expect(() => move(path)).toThrow();
        expect(JSON.stringify(state)).toBe(snapshot);
    });
    a.ap = 1;
    expect(() => move([location(1, 0)])).toThrow(/AP/);
    a.ap = 3;
    a.wood = 1;
    expect(() => move([location(1, 0), location(2, 0, true)])).toThrow(/WOOD/);
    expect(a.position).toEqual(location(0, 0));
    expect(state.map.terrainRows[0][2]).toBe('R');

    a.wood = 2;
    move([location(1, 0), location(2, 0, true)]);
    expect(a).toMatchObject({ position: location(2, 0), ap: 0, wood: 0 });
    expect(state.map.terrainRows[0][2]).toBe('B');
    a.ap = 2;
    perform(state, 'a', { action: 'demolishBridge', target: location(3, 0) });
    expect(state.map.terrainRows[0][3]).toBe('R');
    perform(state, 'a', { action: 'demolishBridge' });
    expect(state.map.terrainRows[0][2]).toBe('R');
    expect(a.ap).toBe(0);
});

test('attack requires AP, spends declared overkill, and fortification absorbs exactly one', () => {
    const clear = fixture(location(0, 0), location(2, 0));
    clear.a.ap = 6;
    clear.b.ap = 8;
    perform(clear.state, 'a', { action: 'attack', target: clear.b.id, amount: 3 });
    expect(clear.b).toMatchObject({ hp: 0, ap: 0 });
    expect(clear.a.ap).toBe(3);
    expect(clear.state).toMatchObject({ winner: clear.a.id, status: 'finished' });

    const { state, a, b } = fixture(location(0, 1), location(2, 1), true);
    b.wood = 5;
    perform(state, 'b', { action: 'buildFort' });
    expect(b).toMatchObject({ wood: 0, ap: 1 });
    a.ap = 10;
    expect(() => perform(state, 'a', { action: 'attack', target: b.id, amount: 0 })).toThrow(/positive/);
    perform(state, 'a', { action: 'attack', target: b.id, amount: 3 });
    expect(b.hp).toBe(1);
    expect(state.forts).toHaveLength(0);
    perform(state, 'a', { action: 'attack', target: b.id, amount: 4 });
    expect(b.hp).toBe(0);
    expect(a.ap).toBe(3);
});

test.each([
    ['straight through multiple living units',location(3,2),[location(1,2),location(2,2)],false],
    ['diagonally through a living unit',location(2,2),[location(1,1)],false],
    ['through a defeated unit',location(3,0),[location(1,0)],true]
])('attack reaches only its target %s', (_label, target, occupants, defeated) => {
    const {state,a,b} = fixture(location(0,occupants.length>1 ? target.y : 0),target);
    const intervening = occupants.map((position,index)=>({ ...structuredClone(b), id:'intervening-'+index,
        user:'other-'+index,position,hp:defeated ? 0 : 3,ap:7,wood:2,metal:3 }));
    state.players.push(...intervening);
    a.range = 3;
    const snapshot = structuredClone(intervening);
    const hp = b.hp;
    a.ap = 0;
    const attack = {action:'attack',target:b.id,amount:1};
    expect(()=>perform(state,'a',attack)).toThrow(/AP/);
    a.ap = 6;
    expect(()=>perform(state,'a',{...attack,target:a.id})).toThrow(/another living/);
    if (defeated) expect(()=>perform(state,'a',{...attack,target:intervening[0].id})).toThrow(/another living/);
    else if (occupants.length>1) expect(()=>perform(state,'a',{action:'move',path:[occupants[0]]})).toThrow(/occupies/i);
    council.initialize(state,council.policy({events:false},true));
    state.council.active = {bill:'disarm',expires:1};
    expect(()=>perform(state,'a',attack)).toThrow(/out of range/);
    delete state.council.active;
    perform(state,'a',attack);
    expect(a.ap).toBe(6-state.settings.attackCost);
    expect(b.hp).toBe(hp-state.settings.attackDamage);
    expect(intervening).toEqual(snapshot);
});

test('heal and range caps apply and mountain reach increases Give reach', () => {
    const { state, a, b } = fixture(location(1, 0), location(4, 0));
    a.ap = 6;
    a.metal = 4;
    a.hp = 2;
    expect(effectiveRange(state, a)).toBe(3);
    perform(state, 'a', { action: 'upgrade' });
    expect(a).toMatchObject({ ap: 4, range: 3 });
    expect(effectiveRange(state, a)).toBe(4);
    expect(() => perform(state, 'a', { action: 'upgrade' })).toThrow(/cap/);
    perform(state, 'a', { action: 'heal' });
    expect(a).toMatchObject({ hp: 3, metal: 2, ap: 3 });
    expect(() => perform(state, 'a', { action: 'heal' })).toThrow(/cap/);
    perform(state, 'a', { action: 'transfer', target: b.id, amount: 1, resource: 'ap' });
    expect(() => perform(state, 'a', { action: 'transfer', target: a.id, amount: 1, resource: 'ap' })).toThrow(/another/);
    perform(state, 'a', { action: 'attack', target: b.id, amount: 1 });
    perform(state, 'a', { action: 'move', path: [location(0, 0)] });
    expect(effectiveRange(state, a)).toBe(3);
});

test('factory stock, capture, collection, destruction, rebuilding and death loot', () => {
    const { state, a, b } = fixture(location(3, 1), location(5, 1), true);
    const [factory, neutral] = state.map.factories;
    factory.owner = b.id;
    factory.stored = 1;
    a.ap = 10;
    perform(state, 'a', { action: 'move', path: [location(4, 1)] });
    expect(factory).toMatchObject({ owner: a.id, stored: 1 });
    expect(() => perform(state, 'b', { action: 'collectFactory', target: factory })).toThrow(/owned/);
    expect(settleRounds(state, state.nextRoundAt)).toBe(true);
    expect(factory.stored).toBe(2);
    expect(neutral.stored).toBe(0);
    settleRounds(state, state.nextRoundAt);
    expect(factory.stored).toBe(2);
    perform(state, 'a', { action: 'collectFactory' });
    expect(a.wood).toBe(2);
    expect(factory.stored).toBe(0);
    perform(state, 'a', { action: 'demolishFactory' });
    expect(factory).toMatchObject({ operational: false, owner: null, stored: 0 });
    settleRounds(state, state.nextRoundAt);
    expect(factory.stored).toBe(0);
    a.wood = 3;
    a.metal = 2;
    perform(state, 'a', { action: 'rebuildFactory' });
    expect(a).toMatchObject({ wood: 0, metal: 1 });
    expect(factory).toMatchObject({ operational: true, owner: a.id, stored: 0 });
    settleRounds(state, state.nextRoundAt);
    expect(factory.stored).toBe(1);
    b.ap = 3;
    perform(state, 'b', { action: 'attack', target: a.id, amount: 3 });
    expect(a).toMatchObject({ hp: 0, ap: 0, wood: 0, metal: 0 });
    expect(b.ap).toBe(0);
    expect(factory).toMatchObject({ owner: null, stored: 1 });
    expect(state.loot).toEqual([{ x: 4, y: 1, wood: 0, metal: 1 }]);
    settleRounds(state, state.nextRoundAt);
    expect(a.ap).toBe(0);
    perform(state, 'b', { action: 'move', path: [location(4, 1)] });
    perform(state, 'b', { action: 'collectLoot' });
    expect(b.metal).toBe(1);
    expect(() => perform(state, 'b', { action: 'collectLoot' })).toThrow(/No loot/);
});

test('viewer DTO hides opponent, enemy stock, distant forts and private audit from living and dead viewers', () => {
    const { state, a, b } = fixture(location(0, 0), location(5, 4));
    b.ap = 53;
    b.metal = 87;
    b.range = 3;
    state.map.factories[0].owner = b.id;
    state.map.factories[0].stored = 2;
    state.loot.push({ ...a.position, wood: 8, metal: 9 });
    state.forts.push({ x: 5, y: 4, durability: 1 }, { x: 1, y: 0, durability: 1 },
        { x: 2, y: 1, durability: 1 }, { x: 1, y: 1, durability: 1 });
    const privileged = adminCommand(state, { action: 'jury', target: b.id, amount: 1, reason: 'Private record' }, 0);
    state.audit.push({ action: 'jury', actor: 'admin', timestamp: 0, round: 0, ...privileged });
    const game = { bop: state };
    const view = bopGame(game, 'a');
    expect(Object.keys(view.players.find(player => player._id === b.id)).sort()).toEqual(
        ['_id', 'alive', 'color', 'name', 'position'].sort());
    expect(view.factories[0]).not.toHaveProperty('stored');
    expect(view.forts).toEqual([state.forts[1], state.forts[3]]);
    expect(view.loot[0]).toHaveProperty('metal', 9);
    expect(view.publicLog).toEqual([expect.objectContaining({ action: 'jury', target: b.id, amount: 1 })]);
    expect(JSON.stringify(view)).not.toContain('Private record');
    a.hp = 0;
    expect(bopGame(game, 'a').forts).toEqual([]);
    expect(bopGame(game, 'a').loot[0]).not.toHaveProperty('metal');
});


test.each(['transfer', 'transferBundle'])('Give reach for %s follows movement, upgrades and temporary laws through blockers', action => {
    const { state, a, b } = fixture(location(0, 0), location(3, 0), true);
    const blocker = participant(state, 'c');
    blocker.position = location(2, 0);
    a.ap = 30;
    a.wood = 3;
    const give = (resource = 'ap') => perform(state, 'a', action === 'transfer'
        ? { action, target: b.id, resource, amount: 1 }
        : { action, target: b.id, amounts: { [resource]: 1 } });
    const previous = b.ap;
    council.initialize(state, council.policy({ events: false }, true));
    expect(() => give()).toThrow(/out of range/);
    b.position = location(4, 0);
    perform(state, 'a', { action: 'move', path: [location(1, 0)] });
    expect(effectiveRange(state, a)).toBe(3);
    give();
    b.position = location(4, 1);
    expect(() => give()).toThrow(/out of range/);
    perform(state, 'a', { action: 'move', path: [location(0, 0)] });
    b.position = location(3, 0);
    expect(() => give()).toThrow(/out of range/);
    state.council.active = { bill: 'procurement', expires: state.roundNumber + 1 };
    give();
    accrueRounds(state, 1);
    expect(state.council.active).toBeUndefined();
    expect(() => give()).toThrow(/out of range/);
    perform(state, 'a', { action: 'upgrade' });
    expect(effectiveRange(state, a)).toBe(3);
    give();
    expect(b.ap).toBe(previous + 3 + state.settings.apIncome);
    state.council.active = { bill: 'disarm', expires: state.roundNumber + 1 };
    expect(() => give()).toThrow(/out of range/);
    accrueRounds(state, 1);
    expect(state.council.active).toBeUndefined();
    give();
    state.council.active = { bill: 'embargo', expires: state.roundNumber + 1 };
    const before = JSON.stringify(state);
    expect(() => give('wood')).toThrow(/embargo/);
    expect(JSON.stringify(state)).toBe(before);
});
