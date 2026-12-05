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
