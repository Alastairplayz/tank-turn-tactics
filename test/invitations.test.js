const mongoose = require('mongoose');
const { getMockRes } = require('@jest-mock/express');
const DBHandler = require('./db_handler');
const Game = require('../models/GameModel');
const Player = require('../models/PlayerModel');
const { joinGameRequest } = require('../controllers/GameController');

DBHandler.setup();

const gameConfig = {
    name: 'Invitation test',
    creator_id: mongoose.Types.ObjectId(),
    size: { width: 10, height: 10 }
};
const user = { id: mongoose.Types.ObjectId(), email: 'player@example.test' };

async function join(reference) {
    const { res } = getMockRes();
    await joinGameRequest({ user, body: { gameId: reference } }, res);
    return res.redirect.mock.calls[0][0];
}

test('games get unique codes backed by a MongoDB index', async () => {
    const games = await Promise.all([
        Game.createWithInviteCode(gameConfig),
        Game.createWithInviteCode(gameConfig)
    ]);
    expect(games[0].inviteCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(games[1].inviteCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(games[0].inviteCode).not.toBe(games[1].inviteCode);
    await expect(Game.create({ ...gameConfig, inviteCode: games[0].inviteCode })).rejects.toMatchObject({ code: 11000 });
});

test('concurrent backfill stores one code and legacy IDs still work', async () => {
    const legacy = await Game.create(gameConfig);
    const [first, second] = await Promise.all([
        Game.ensureInviteCode(legacy._id),
        Game.ensureInviteCode(legacy._id)
    ]);
    expect(first).toMatch(/^[A-Z0-9]{6}$/);
    expect(second).toBe(first);
    expect(await join(legacy.id)).toBe('/play?game=' + legacy.id);
    expect(await join('  ' + first.toLowerCase() + '  ')).toBe('/play?game=' + legacy.id);
    expect(await Player.countDocuments({ game_id: legacy._id })).toBe(1);
});

test('join errors handle malformed codes, missing games, and closed games', async () => {
    expect(await join('!')).toBe('/join?error=invalid');
    expect(await join('ZZZZZZ')).toBe('/join?game=ZZZZZZ&error=nonexistent');
    const closed = await Game.createWithInviteCode({ ...gameConfig, hasStarted: true });
    expect(await join(closed.inviteCode)).toBe('/join?game=' + closed.inviteCode + '&error=gameStarted');
    expect(await Player.countDocuments()).toBe(0);
});

test('a started game configured for late joining still assigns a position', async () => {
    const game = await Game.createWithInviteCode({ ...gameConfig, hasStarted: true, allowAlwaysJoin: true });
    await Player.create([
        { name: 'One', user_id: mongoose.Types.ObjectId(), game_id: game.id, position: { x: 0, y: 0 } },
        { name: 'Two', user_id: mongoose.Types.ObjectId(), game_id: game.id, position: { x: 1, y: 1 } }
    ]);
    expect(await join(game.inviteCode)).toBe('/play?game=' + game.id);
    const player = await Player.findOne({ game_id: game.id, user_id: user.id });
    expect(player.position).toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
    expect([[0, 0], [1, 1]]).not.toContainEqual([player.position.x, player.position.y]);
});
