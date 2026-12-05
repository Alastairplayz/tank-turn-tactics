const mongoose = require('mongoose');
const DBHandler = require('./db_handler');
const Game = require('../models/GameModel');
const { VERSION, transition } = require('../libs/bop/store');
const { newState, join, start, participant } = require('../libs/bop/lifecycle');
const { perform } = require('../libs/bop/actions');
const { adminCommand } = require('../libs/bop/admin');

DBHandler.setup();

let alice;
let bob;
let charlie;

async function fixture() {
    alice = String(mongoose.Types.ObjectId());
    bob = String(mongoose.Types.ObjectId());
    charlie = String(mongoose.Types.ObjectId());
    const map = { width: 4, height: 4, terrainRows: ['....', '....', '....', '....'],
        resourceSites: [{ x: 0, y: 0, resource: 'wood' }, { x: 3, y: 0, resource: 'wood' },
            { x: 3, y: 3, resource: 'metal' }] };
    const state = newState({ creator: alice, name: 'Alice', map, minuteMode: true, settings: { roundInterval: 1 } });
    join(state, bob, 'Bob');
    join(state, charlie, 'Charlie');
    start(state, 0);
    const [a, b, c] = state.players;
    a.position = { x: 0, y: 0 };
    b.position = { x: 1, y: 0 };
    c.position = { x: 2, y: 0 };
    state.map.factories[0].owner = a.id;
    state.map.factories[2].operational = false;
    return Game.createWithInviteCode({ name: 'Persistence', creator_id: alice, ruleset: VERSION, hasStarted: true,
        size: { width: 4, height: 4 }, bop: state });
}

function playerAction(game, user, input, time = 1) {
    return transition(game.id, { actor: user, action: input.action, clock: () => time,
        apply: state => perform(state, user, input) });
}

function adminAction(game, input, time) {
    return transition(game.id, { actor: 'admin', action: input.action,
        apply: (state, now) => adminCommand(state, { ...input, reason: 'private fixture reason' }, now), clock: () => time });
}

test('persisted deadlines catch up exactly once across concurrent wakes and process reload', async () => {
    const game = await fixture();
    await Game.updateOne({ _id: game.id }, { $set: { 'bop.players.2.hp': 0, 'bop.players.2.ap': 0 } });
    const reopen = () => transition(game.id, { clock: () => 60000 });
    await Promise.all([reopen(), reopen(), reopen()]);
    let snapshot = (await Game.findById(game.id).lean()).bop;
    expect(snapshot).toMatchObject({ roundNumber: 1, nextRoundAt: 120000, revision: 1 });
    expect(snapshot.players.map(player => player.ap)).toEqual([2, 2, 0]);
    expect(snapshot.map.factories.map(site => site.stored)).toEqual([1, 0, 0]);

    // Reconciliation has no process-local counters. Read again from a fresh module.
    let restarted;
    jest.isolateModules(() => {
        jest.doMock('../models/GameModel', () => Game);
        restarted = require('../libs/bop/store').transition;
    });
    jest.dontMock('../models/GameModel');
    await Promise.all([restarted(game.id, { clock: () => 240001 }), transition(game.id, { clock: () => 240001 })]);
    snapshot = (await Game.findById(game.id).lean()).bop;
    expect(snapshot).toMatchObject({ roundNumber: 4, nextRoundAt: 300000, revision: 2 });
    expect(snapshot.players.map(player => player.ap)).toEqual([5, 5, 0]);
    expect(snapshot.map.factories.map(site => site.stored)).toEqual([2, 0, 0]);
    expect(snapshot.audit.filter(event => event.action === 'rounds')).toHaveLength(2);
});

test('pause preserves time, input rate changes apply on the boundary, private reasons are audited', async () => {
    const game = await fixture();
    await adminAction(game, { action: 'pause' }, 10000);
    const paused = await transition(game.id, { clock: () => 240000 });
    expect(paused.bop).toMatchObject({ status: 'paused', roundNumber: 0, remainingMs: 50000 });
    const edited = await adminAction(game, { action: 'settings', settings: { roundInterval: 2, apIncome: 3, production: 2, healMetal: 0 } }, 240000);
    expect(edited.bop.settings).toMatchObject({ apIncome: 1, roundInterval: 1, healMetal: 0 });
    expect(edited.bop.pending).toEqual({ apIncome: 3, roundInterval: 2, production: 2 });
    expect(edited.bop.audit.at(-1)).toMatchObject({
        actor: 'admin', action: 'settings', details: { reason: 'private fixture reason' },
        public: { changes: { apIncome: 3, roundInterval: 2, production: 2, healMetal: 0 } }
    });
    expect(edited.bop.audit.at(-1).public).not.toHaveProperty('reason');

    await adminAction(game, { action: 'resume' }, 250000);
    const resumed = await transition(game.id, { clock: () => 299999 });
    expect(resumed.bop).toMatchObject({ status: 'active', roundNumber: 0, nextRoundAt: 300000 });
    const advanced = await transition(game.id, { clock: () => 300000 });
    expect(advanced.bop).toMatchObject({ roundNumber: 1, nextRoundAt: 420000, pending: {} });
    expect(advanced.bop.players.map(player => player.ap)).toEqual([4, 4, 4]);
    expect(advanced.bop.map.factories[0].stored).toBe(2);
    await expect(adminAction(game, { action: 'settings', settings: { storageCap: 1 } }, 300001)).rejects.toThrow(/stock/);
    await expect(adminAction(game, { action: 'settings', settings: { maxHp: 1 } }, 300001)).rejects.toThrow(/cannot be edited/);
    await expect(adminAction(game, { action: 'settings', settings: { apIncome: -1 } }, 300001)).rejects.toThrow(/integer/);
    await expect(adminAction(game, { action: 'correction', kind: 'fort', tile: { x: 0, y: 0 }, present: true }, 300001)).rejects.toThrow(/explicit confirmation/);
    const award = await adminAction(game, { action: 'jury', target: advanced.bop.players[0].id, amount: 2 }, 300001);
    expect(award.bop.players[0].ap).toBe(6);
    expect(award.bop.audit.at(-1)).toMatchObject({ action: 'jury', details: { old: 4, new: 6 },
        public: { target: advanced.bop.players[0].id, amount: 2 } });
    const following = await transition(game.id, { clock: () => 420000 });
    expect(following.bop.players[0].ap).toBe(9);
});

test('concurrent attacks, transfers, and collection cannot double-spend or duplicate rewards', async () => {
    const game = await fixture();
    const a = participant(game.bop, alice);
    const b = participant(game.bop, bob);
    const attack = () => playerAction(game, alice, { action: 'attack', target: b.id, amount: 1 });
    const transfer = () => playerAction(game, alice, { action: 'transfer', target: b.id, amount: 1, resource: 'ap' });
    const results = await Promise.allSettled([attack(), transfer(), attack(), transfer()]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    let snapshot = (await Game.findById(game.id).lean()).bop;
    expect(participant(snapshot, alice).ap).toBe(0);
    expect(snapshot.audit).toHaveLength(1);

    await Game.updateOne({ _id: game.id }, { $set: { 'bop.map.factories.0.stored': 2,
        'bop.loot': [{ x: 0, y: 0, wood: 1, metal: 4 }] } });
    const stock = () => playerAction(game, alice, { action: 'collectFactory' });
    const loot = () => playerAction(game, alice, { action: 'collectLoot' });
    const collection = await Promise.allSettled([stock(), stock(), loot(), loot()]);
    expect(collection.filter(result => result.status === 'fulfilled')).toHaveLength(2);
    snapshot = (await Game.findById(game.id).lean()).bop;
    expect(snapshot.map.factories[0].stored).toBe(0);
    expect(snapshot.loot).toHaveLength(0);
    expect(snapshot.players[0]).toMatchObject({ id: a.id, wood: 3, metal: 4 });
    expect(snapshot.audit).toHaveLength(3);
});

test('victory preserves final state, blocks actions and production, and leaves legacy data alone', async () => {
    const game = await fixture();
    const legacy = await Game.create({ name: 'Legacy', creator_id: alice, size: { width: 10, height: 10 } });
    await Game.updateOne({ _id: game.id }, { $set: { 'bop.players.0.ap': 6 } });
    await playerAction(game, alice, { action: 'attack', target: game.bop.players[1].id, amount: 3 });
    const closed = await playerAction(game, alice, { action: 'attack', target: game.bop.players[2].id, amount: 3 });
    expect(closed.bop).toMatchObject({ status: 'finished', winner: game.bop.players[0].id, nextRoundAt: null, roundNumber: 0 });
    await expect(playerAction(game, alice, { action: 'collectFactory' })).rejects.toThrow(/not accepting/);
    await expect(adminAction(game, { action: 'adjust', target: game.bop.players[1].id, resource: 'hp', amount: 1 }, 1)).rejects.toThrow(/progress/);
    const delayed = await transition(game.id, { clock: () => 14 * 24 * 60 * 60 * 1000 });
    expect(delayed.bop).toEqual(closed.bop);
    expect(await Game.findById(legacy.id).lean()).toMatchObject({ size: { width: 10, height: 10 }, name: 'Legacy' });
    expect((await Game.findById(legacy.id).lean()).bop).toBeUndefined();
});

test('daily boundary catch-up reloads the persisted ledger and wins concurrent Mongo writes once', async () => {
    const daily = require('../libs/bop/daily_clock');
    const council = require('../libs/bop/council');
    const started = Date.UTC(2035,4,10,12);
    const state = newState({mode:'custom',clockMode:'daily',creator:String(mongoose.Types.ObjectId()),name:'Clock host',economyVersion:2,
        dailyClock:daily.configuration({mode:'always',apTime:'19:00',schedule:{zone:'UTC',duration:60,once:[],weekly:[]}},started)});
    join(state,String(mongoose.Types.ObjectId()),'Peer');
    council.initialize(state,council.policy({},true),'persistence-daily');
    start(state,started);
    const actor=state.players[0];
    const factory=state.map.factories[0];
    factory.owner=actor.id;
    const game=await Game.createWithInviteCode({name:'Persisted daily clock',creator_id:actor.user,ruleset:VERSION,hasStarted:true,
        size:{width:state.map.width,height:state.map.height},bop:state});
    const next = Date.UTC(2035,4,13,19);
    const results=await Promise.all(Array.from({length:4},()=>transition(game.id,{clock:()=>next})));
    expect(results.map(result=>result.bop.roundNumber)).toEqual([4,4,4,4]);
    const fresh=(await Game.findById(game.id).lean()).bop;
    expect(fresh).toMatchObject({revision:1,roundNumber:4,dailyClock:{lastDate:'2035-05-13'}});
    expect(fresh.players[0][factory.resource]).toBe(actor[factory.resource]+state.settings.production*3);
    expect(fresh.audit.filter(event=>event.action==='rounds')).toHaveLength(4);
    expect(fresh.industry.round).toBe(4);
    expect(fresh.council.drop.arrival).toBe(3);
    expect((await transition(game.id,{clock:()=>next})).bop.revision).toBe(1);
});
