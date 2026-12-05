const { presets, presetMap } = require('../libs/bop/presets');
const { key, sampleSpawns, spawnCandidates } = require('../libs/bop/map');
const { newState, join } = require('../libs/bop/lifecycle');
const { lobbySettings } = require('../libs/bop/setup');

test.each(presets)('$name geometry and seeded deployment', ({ id, max }) => {
    const map = presetMap(id);
    const walkable = new Set(map.terrainRows.flatMap((row, y) =>
        [...row].flatMap((tile, x) => tile === 'R' ? [] : [key({ x, y })])));
    const reached = new Set();
    const queue = [walkable.values().next().value];
    while (queue.length) {
        const tile = queue.pop();
        if (!walkable.has(tile) || reached.has(tile)) continue;
        reached.add(tile);
        const [x, y] = tile.split(',').map(Number);
        queue.push(key({ x: x-1, y }), key({ x: x+1, y }), key({ x, y: y-1 }), key({ x, y: y+1 }));
    }
    expect(reached.size).toBe(walkable.size);
    expect(map.factories.filter(site => site.resource === 'wood')).toHaveLength(map.factories.length / 2);
    let seed = 51;
    const spawns = sampleSpawns(map, max, (min, limit) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return min + seed % (limit - min);
    });
    const allowed = new Set(spawnCandidates(map).map(key));
    expect(spawns.every(tile => allowed.has(key(tile)))).toBe(true);
    expect(new Set(spawns.map(key)).size).toBe(max);
});

test('standard lobby keeps its roster and rules and accepts only a built-in battlefield', () => {
    const state = newState({ mode: 'standard', creator: 'host', name: 'Host' });
    join(state, 'member', 'Member');
    const { players, settings } = state;
    expect(() => lobbySettings(state, { mapPreset: '../custom' })).toThrow();
    expect(() => lobbySettings(state, { mapPreset: 'twinford', map: presets[0].template })).toThrow();
    expect(() => lobbySettings(state, { map: presets[0].template })).toThrow();
    expect(() => lobbySettings(state, { mapPreset: 'twinford', settings: { startingAp: 20 } })).toThrow();
    lobbySettings(state, { mapPreset: 'twinford' });
    expect(state.map).toEqual(presetMap('twinford'));
    expect(state.players).toBe(players);
    expect(state.settings).toEqual(settings);
    state.status = 'active';
    expect(() => lobbySettings(state, { mapPreset: 'crossford' })).toThrow();
});

test('Twinford changes only 12 northern crossings and preserves all factories', () => {
    const revised = presetMap('twinford');
    const original = [
        '.FFF...R..M.F..', 'FFFFF..R.MMMFF.', '.FFF.M.RR.MFFFF', '..F..M..B..FFF.',
        '....MMM.RR..F..', '.F...M...R..M..', 'FFF..M..RR.MMM.', 'FFF....BB..FM..',
        'FFFF...R..FFF..', 'FFFM..RR.FFFFF.', 'FFMMM.R...FFF..', '.F.M.BB....F.F.',
        '...F.R..M....F.', '.FFFFRRMMM..FFF', '...F..R.M....F.'
    ];
    expect(revised.width).toBe(15);
    expect(revised.height).toBe(15);
    let changed = 0;
    for (const [y,row] of original.entries()) for (const [x,tile] of [...row].entries()) {
        if (tile === revised.terrainRows[y][x]) continue;
        expect(y).toBeLessThan(8);
        expect(['R','B']).toContain(tile);
        expect(revised.terrainRows[y][x]).toBe('.');
        changed++;
    }
    expect(changed).toBe(12);
    expect(revised.factories.map(site => [site.x, site.y, site.resource])).toEqual([
        [13,5,'wood'],[2,5,'wood'],[1,12,'wood'],[11,2,'wood'],[11,12,'wood'],[8,8,'wood'],
        [13,8,'metal'],[14,2,'metal'],[6,12,'metal'],[3,2,'metal'],[0,11,'metal'],[6,3,'metal']
    ]);
    expect(spawnCandidates(revised)).toHaveLength(176);
});
