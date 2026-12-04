const { upgradePrice } = require('../public/js/game-engine/bop-rules');
const { inRange } = require('../public/js/game-engine/range-rules');
const { newState, join, start, settleRounds, accrueRounds, record } = require('../libs/bop/lifecycle');
const { performAs, effectiveRange } = require('../libs/bop/actions');
const { sandboxControl } = require('../libs/bop/setup');
const { adminCommand } = require('../libs/bop/admin');
const { resolveLocal, validateSchedule, view } = require('../libs/bop/session_clock');
const { notificationView } = require('../libs/bop/notifications');
const { bopGame } = require('../libs/game_dto');
const planner = require('../public/js/game-engine/bop-planner');

const when = Date.parse('2026-12-05T10:00:00Z');
const map = { width: 8, height: 8, terrainRows: Array(8).fill('........'),
    resourceSites: [{ x: 2, y: 0, resource: 'wood' }, { x: 2, y: 2, resource: 'metal' }] };
const source = (mode, more = {}) => {
    const state = newState({ mode, ...more, map, creator: 'a', name: 'A' });
    join(state, 'b', 'B');
    join(state, 'c', 'C');
    start(state, when);
    for (const [actor, position] of state.players.map((actor, i) => [actor, [{ x: 1, y: 0 }, { x: 3, y: 2 }, { x: 7, y: 7 }][i]])) {
        actor.position = position;
    }
    return state;
};

test('new defaults and starting materials leave historical range and investment rules intact', () => {
    const old = source(undefined);
    const modern = source('standard');
    expect(old.settings.baseRange).toBe(2);
    expect(upgradePrice(old.settings, 2)).toBe(2);
    expect(modern.settings).toMatchObject({ startingHp: 3, maxHp: 3, startingAp: 1, apIncome: 1, roundInterval: 1440,
        baseRange: 3, maxRange: 5, mountainBonus: 1, transferRange: 2, factoryCollectionRange: 2,
        production: 1, storageCap: 2, startingWood: 0, startingMetal: 0 });
    expect([upgradePrice(modern.settings, 3), upgradePrice(modern.settings, 4)]).toEqual([4, 6]);
    expect(inRange({ x: 0, y: 0 }, { x: 2, y: 2 }, 3)).toBe(true);
    expect(inRange({ x: 0, y: 0 }, { x: 3, y: 1 }, 3)).toBe(false);
    modern.map.terrainRows[0] = '.M......';
    modern.players[0].range = 5;
    expect(effectiveRange(modern, modern.players[0])).toBe(6);
    const box = source('sandbox', { clockMode: 'manual', settings: { startingWood: 2, startingMetal: 3 } });
    expect(box.players[0]).toMatchObject({ wood: 2, metal: 3 });
    const initial = planner.baseline(bopGame({ bop: box }, 'a'), 'opening');
    expect(initial.players[0].stats.wood.value).toBe(2);
    box.players[0].wood = 0;
    sandboxControl(box, { action: 'reset', reason: 'Drill', confirm: true }, when + 1);
    expect(box.players[0]).toMatchObject({ wood: 2, metal: 3 });
    expect(() => source('custom', { settings: { startingMetal: -1 } })).toThrow('startingMetal');
});

test('industry produces stock on both clocks, then collects eligible sites once, with full prevalidation', () => {
    for (const clockMode of ['manual', 'timed']) {
        const state = source('sandbox', { clockMode, settings: { roundInterval: 1 } });
        const [a, b] = state.players;
        a.ap = 5;
        performAs(state, a, { action: 'move', path: [{ x: 2, y: 0 }, { x: 2, y: 1 }, { x: 2, y: 2 }] });
        expect(state.map.factories).toEqual([expect.objectContaining({ owner: a.id, stored: 0 }),
            expect.objectContaining({ owner: a.id, stored: 0 })]);
        if (clockMode === 'manual') accrueRounds(state, 1);
        else settleRounds(state, when + 60000);
        expect(state.map.factories.map(site => site.stored)).toEqual([1, 1]);
        if (clockMode === 'manual') accrueRounds(state, 3);
        else settleRounds(state, when + 240000);
        expect(state.map.factories.map(site => site.stored)).toEqual([2, 2]);
        expect([a.wood, a.metal]).toEqual([0, 0]);
        expect(() => performAs(state, b, { action: 'collectFactory', target: { x: 2, y: 2 } })).toThrow(/owned/);
        a.wood = Number.MAX_SAFE_INTEGER;
        expect(() => performAs(state, a, { action: 'collectAllFactories' })).toThrow(/integer/);
        expect(state.map.factories.map(site => site.stored)).toEqual([2, 2]);
        a.wood = 0;
        const baseline = planner.baseline(bopGame({ bop: state }, 'a'));
        const plan = planner.run(baseline, { type: 'collectAllFactories', actor: a.id });
        expect(plan.state.players[0].stats.metal.value).toBe(2);
        expect(performAs(state, a, { action: 'collectAllFactories' }).details.collected).toHaveLength(2);
        expect([a.wood, a.metal]).toEqual([2, 2]);
        expect(() => performAs(state, a, { action: 'collectAllFactories' })).toThrow(/No owned factories/);
    }
});

test('session catch-up counts the closing boundary and preserves partial rounds across nights and pauses', () => {
    const zone = 'Asia/Singapore';
    const time = value => resolveLocal('2026-12-' + value, zone);
    const schedule = validateSchedule({ zone, duration: 120, once: [
        { start: '2026-12-05T19:00' }, { start: '2026-12-06T19:00', end: '2026-12-06T19:20' },
        { start: '2026-12-07T19:00', end: '2026-12-07T19:30' }
    ], weekly: [] }, when);
    const state = source('custom', { clockMode: 'session', sessionSchedule: schedule, settings: { roundInterval: 30 } });
    const a = state.players[0];
    expect(view(state, time('05T18:59')).open).toBe(false);
    expect(() => performAs(state, a, { action: 'upgrade' }, time('05T18:59'))).toThrow(/closed/);
    expect(settleRounds(state, time('05T21:00'))).toBe(true);
    expect(state.roundNumber).toBe(4);
    expect(view(state, time('05T21:00')).open).toBe(false);
    expect(settleRounds(state, time('06T18:30'))).toBe(false);
    expect(settleRounds(state, time('06T20:00'))).toBe(true);
    expect(state.roundNumber).toBe(4);
    expect(state.sessionRemainingMs).toBe(600000);
    adminCommand(state, { action: 'pause', reason: 'Test' }, time('07T18:30'));
    expect(settleRounds(state, time('07T19:12'))).toBe(false);
    adminCommand(state, { action: 'resume', reason: 'Test' }, time('07T19:12'));
    expect(settleRounds(state, time('07T19:30'))).toBe(true);
    expect(state.roundNumber).toBe(5);
    expect(state.sessionRemainingMs).toBe(1320000);
    expect(settleRounds(state, time('07T19:30'))).toBe(false);
    expect(() => adminCommand(state, { action: 'settings', reason: 'Test', settings: { roundInterval: 10 } }, when)).toThrow(/locked/);
});

test('timezones reject ambiguous times and overlapping windows while accepting a weekly overnight window', () => {
    expect(() => resolveLocal('2026-11-01T01:30', 'America/New_York')).toThrow(/ambiguous/);
    expect(() => resolveLocal('2026-03-08T02:30', 'America/New_York')).toThrow(/does not exist/);
    const input = { zone: 'Asia/Singapore', duration: 120, once: [], weekly: [{ day: 'Sat', time: '23:15' }] };
    const schedule = validateSchedule(input, when);
    expect(schedule.weekly).toHaveLength(1);
    expect(() => validateSchedule({ ...input, weekly: [...input.weekly, { day: 'Sun', time: '00:05' }] }, when)).toThrow(/overlap/);
    expect(() => validateSchedule({ ...input, weekly: [...input.weekly, ...input.weekly] }, when)).toThrow(/overlap/);
    const state = source('custom', { clockMode: 'session', sessionSchedule: schedule, settings: { roundInterval: 30 } });
    settleRounds(state, Date.parse('2026-12-06T17:00:00Z'));
    expect(state.roundNumber).toBe(4);
});

test('private inbox is independent of rolling audit retention and keeps only stable opaque IDs', () => {
    const state = source('standard');
    const [a, b] = state.players;
    const log = (action, details) => { record(state, when, a.user, action, details); state.revision++; };
    log('attack', { target: b.id, hpLost: 2, defeated: false });
    const [notice] = notificationView(state, {}, b.id);
    for (let i = 0; i < 215; i++) log('irrelevant', {});
    expect(state.audit.some(entry => entry.action === 'attack')).toBe(false);
    expect(notificationView(state, {}, b.id)).toEqual([notice]);
    expect(notice).toMatchObject({ id: expect.stringMatching(/^[a-f0-9]{24}$/), other: a.id, damage: 2, unread: true });
    expect(notice).not.toHaveProperty('version');
});
