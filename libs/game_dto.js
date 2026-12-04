const { inRange } = require('../public/js/game-engine/range-rules');
const { sameTile, terrainAt } = require('./bop/map');
const { effectiveRange } = require('./bop/actions');

function coords(position) {
    return position && Number.isInteger(position.x) && Number.isInteger(position.y)
        ? { x: position.x, y: position.y } : null;
}

function legacyPlayer(player, viewer) {
    const publicData = { _id: player._id, name: player.name, color: player.color,
        position: coords(player.position), alive: player.health > 0 };
    if (viewer != null && String(player.user_id) === String(viewer)) {
        Object.assign(publicData, {
            user_id: player.user_id, health: player.health, actions: player.actions,
            range: player.range, sight: player.sight, vote_jury: player.vote_jury
        });
    }
    return publicData;
}

function listing(game, players) {
    return { _id: game._id, name: game.name, startedAt: game.startedAt, hasStarted: game.hasStarted,
        ruleset: game.ruleset || 'legacy', status: game.bop?.status, players };
}

function legacyGame(game, players, viewer) {
    const actionLog = (game.actionLog || []).filter(event => ['attack', 'give', 'move', 'vote'].includes(event.action))
        .map(event => ({
            action: event.action, createdAt: event.createdAt, player_id: event.player_id,
            target_id: event.target_id, killed: event.killed, vote: event.vote, vote_tied: event.vote_tied,
            positions: event.action === 'move' ? (event.positions || []).map(coords).filter(Boolean).slice(-1) : undefined
        }));
    return { ...listing(game, players.map(player => legacyPlayer(player, viewer))), user_id: viewer,
        inviteCode: game.inviteCode, size: { width: game.size.width, height: game.size.height },
        giveRangeOffset: game.giveRangeOffset, turnTime: game.turnTime, actionsPerInterval: game.actionsPerInterval, actionLog };
}

function bopGame(game, viewer, portraits = new Set()) {
    const state = game.bop;
    const self = viewer == null ? undefined : state.players.find(player => player.user === viewer);
    const see = self?.hp > 0;
    const players = state.players.map(player => {
        const data = { _id: player.id, name: player.name, color: player.color, position: coords(player.position),
            alive: player.hp > 0 };
        if (portraits.has(player.user)) data.portrait = '/game/' + game._id + '/portrait/' + player.id;
        if (player === self) Object.assign(data, {
            user_id: viewer, hp: player.hp, ap: player.ap, wood: player.wood, metal: player.metal,
            range: player.range, effectiveRange: effectiveRange(state, player)
        });
        return data;
    });

    const factories = state.map.factories.map(factory => {
        const { x, y, resource, operational, owner, stored } = factory;
        return { x, y, resource, operational, owner, ...(self && owner === self.id ? { stored } : {}) };
    });
    const forts = state.forts.filter(fort => {
        if (!see) return false;
        const radius = { '.': 2, F: 1, M: 3 }[terrainAt(state.map, fort)];
        return sameTile(self.position, fort) || inRange(self.position, fort, radius);
    }).map(fort => ({ x: fort.x, y: fort.y, durability: fort.durability }));
    const loot = state.loot.map(cache => {
        const { x, y, wood, metal } = cache;
        return { x, y, ...(see && sameTile(self.position, cache) ? { wood, metal } : {}) };
    });
    const publicLog = state.audit.flatMap(event => event.public
        ? [{ timestamp: event.timestamp, round: event.round, action: event.action,
            actor: state.players.find(player => player.user === event.actor)?.id || null, ...event.public }]
        : []);

    const activity = self ? state.audit.flatMap(event => {
        const details = event.details || {};
        const ownAction = event.actor === viewer;
        const received = details.target === self.id;
        const entry = { action: event.action, round: event.round, timestamp: event.timestamp };
        if (['transfer', 'transferBundle'].includes(event.action) && (ownAction || received)) {
            return [{ ...entry, direction: ownAction ? 'outgoing' : 'incoming',
                amounts: details.amounts || { [details.resource]: details.count },
                other: ownAction ? details.target : state.players.find(player => player.user === event.actor)?.id }];
        }
        if (event.action === 'attack' && (ownAction || received)) {
            return [{ ...entry, direction: ownAction ? 'outgoing' : 'incoming',
                ...(ownAction ? { count: details.count } : { damageTaken: details.hpLost }), defeated: Boolean(details.defeated) }];
        }
        if (event.action === 'move' && ownAction) {
            return (details.captured || []).map(site => ({ ...entry, action: 'captureFactory',
                tile: { x: site.x, y: site.y }, resource: site.resource }));
        }
        if (['demolishFactory', 'rebuildFactory'].includes(event.action) && ownAction) return [{ ...entry, tile: details.tile }];
        if (event.action === 'upgrade' && ownAction && details.cost !== undefined) {
            return [{ ...entry, cost: details.cost, range: details.range }];
        }
        if (event.action === 'collectFactory' && ownAction) {
            return [{ ...entry, tile: details.tile, amounts: { [details.resource]: details.amount } }];
        }
        return [];
    }) : [];

    return { ...listing(game, players), user_id: viewer, inviteCode: game.inviteCode,
        activity, opening: state.opening,
        size: { width: state.map.width, height: state.map.height }, terrainRows: state.map.terrainRows,
        factories, forts, loot, publicLog, winner: state.winner,
        revision: state.revision, roundNumber: state.roundNumber, nextRoundAt: state.nextRoundAt,
        settingsVersion: state.settingsVersion, settings: { ...state.settings }, pending: { ...state.pending },
        minuteMode: state.minuteMode };
}

module.exports = { legacyGame, legacyPlayer, bopGame, listing };
