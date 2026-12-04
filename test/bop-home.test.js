const home = require('../public/js/game/bop-home');

function game(id, data = {}) {
    return {
        _id: id, name: 'Front ' + id, mode: 'standard', ruleset: 'bop-002',
        hasStarted: true, status: 'active', players: [{ alive: true }, { alive: true }],
        ...data
    };
}

test('the feature uses the latest started active regular game and breaks ties by ID', () => {
    const old = game('old', { startedAt: '2026-11-01T00:00:00Z' });
    const newest = game('a', { startedAt: '2026-11-02T00:00:00Z' });
    const tie = game('b', { startedAt: newest.startedAt });
    const paused = game('paused', { status: 'paused', startedAt: '2026-11-05T00:00:00Z' });
    const sandbox = game('sandbox', { mode: 'sandbox', startedAt: '2026-11-06T00:00:00Z' });
    const observed = game('observed', { observing: true, startedAt: '2026-11-07T00:00:00Z' });
    expect(home.featured([old, tie, paused, sandbox, observed, newest])).toBe(newest);
    expect(home.featured([paused, sandbox, observed])).toBeUndefined();
    expect(home.featured([])).toBeUndefined();
    const archived = game('archived', { archived: true, startedAt: observed.startedAt });
    expect(home.featured([archived, newest])).toBe(newest);
    expect(home.list([archived, newest], 'all', '')).toEqual([newest]);
    expect(home.list([archived, newest], 'archived', '')).toEqual([archived]);
});

test('the list puts playable games first and combines filters with case-insensitive search', () => {
    const active = game('active', { name: 'Northern Pass' });
    const paused = game('paused', { name: 'Northern Truce', status: 'paused' });
    const lobby = game('lobby', { hasStarted: false });
    const sandbox = game('sandbox', { mode: 'sandbox', clockMode: 'manual' });
    const finished = game('finished', { ruleset: 'legacy', mode: 'legacy', status: undefined, players: [{ alive: true }] });
    const all = [finished, sandbox, lobby, paused, active];
    expect(home.list(all, 'all', '')).toEqual([active, paused, lobby, sandbox, finished]);
    expect(home.list(all, 'active', ' nOrThErN ')).toEqual([active, paused]);
    expect(home.list(all, 'active', 'truce')).toEqual([paused]);
    expect(home.list(all, 'sandbox', 'north')).toEqual([]);
    expect(home.list(all, 'sandbox', '')).toEqual([sandbox]);
    expect(home.status(paused)).toBe('paused');
    expect(home.status(lobby)).toBe('lobby');
    expect(home.status(finished)).toBe('finished');
    expect(all).toEqual([finished, sandbox, lobby, paused, active]);
});

test('the menu uses server-provided role flags and existing routes and labels', () => {
    expect(home.action(game('xyz', { observing: true }))).toEqual({ label: 'Observe', href: '/admin/games/xyz' });
    expect(home.action(game('xyz', { observing: true, controller: true, mode: 'sandbox' }))).toEqual({
        label: 'Open sandbox', href: '/play?game=xyz'
    });
    expect(home.action(game('xyz', { hasStarted: false })).label).toBe('Enter lobby');
    expect(home.action(game('xyz', { status: 'finished' })).label).toBe('Review');
    expect(home.action(game('xyz')).label).toBe('Resume');
    expect(home.meta(game('abc', { players: [{ alive: true }], round: 0, clockMode: 'manual', mode: 'sandbox' })))
        .toEqual(['Sandbox', 'Round 0', '1 participant', 'Manual clock']);
});
