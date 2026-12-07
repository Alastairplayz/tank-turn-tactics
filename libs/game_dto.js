const council = require('./bop/council');
const { effectiveSettings } = require('../public/js/game-engine/bop-rules');
const { inRange } = require('../public/js/game-engine/range-rules');
const { sameTile, terrainAt } = require('./bop/map');
const { INDUSTRY_VERSION, shieldAt } = require('../public/js/game-engine/bop-rules');
const { effectiveRange } = require('./bop/actions');
const daily = require('./bop/daily_clock');
const { view: sessionView } = require('./bop/session_clock');
const { privateActions, notificationView, otherActor, transferAmounts } = require('./bop/notifications');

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
        ruleset: game.ruleset || 'legacy', status: game.bop?.status, mode: game.ruleset === 'bop-002' ? game.bop?.mode || 'standard' : 'legacy', players };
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

function bopGame(game, viewer, portraits = new Map()) {
    const state = game.bop;
    const self = viewer == null ? undefined : state.players.find(player => player.user === viewer);
    const see = self?.hp > 0;
    const players = state.players.map(player => {
        const data = { _id: player.id, name: player.name, color: player.color, position: coords(state.status === 'lobby' && state.mode === 'sandbox' ? player.spawn : player.position),
            alive: player.hp > 0 };
        if (state.mode === 'sandbox') data.fictional = Boolean(player.fictional);
        if (portraits.has(player.user)) data.portrait = '/game/' + game._id + '/portrait/' + player.id + '?v='
            + encodeURIComponent(portraits.get(player.user));
        if (player === self) Object.assign(data, {
            user_id: viewer, ...(player.nameLocked ? {nameLocked:true} : {}), hp: player.hp, ap: player.ap, wood: player.wood, metal: player.metal,
            range: player.range, effectiveRange: effectiveRange(state, player),
            shield: player.hp > 0 ? shieldAt(state.forts, player.position) : 0
        });
        return data;
    });

    const factories = state.map.factories.map(factory => {
        const { x, y, resource, operational, owner, stored } = factory;
        return { x, y, resource, operational, owner, ...(state.economyVersion !== INDUSTRY_VERSION && self && owner === self.id ? { stored } : {}) };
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
    const publicLog = state.audit.flatMap(event => event.public && !privateActions.has(event.action)
        ? [{ timestamp: event.timestamp, round: event.round, action: event.action,
            actor: event.details?.actingId || state.players.find(player => player.user === event.actor)?.id || null, ...event.public }]
        : []);

    const activity = self ? state.audit.flatMap(event => {
        const details = event.details || {};
        const ownAction = event.details?.actingId ? event.details.actingId === self.id : event.actor === viewer;
        const received = details.target === self.id;
        const entry = { action: event.action, round: event.round, timestamp: event.timestamp };
        if (['transfer', 'transferBundle'].includes(event.action) && (ownAction || received)) {
            return [{ ...entry, direction: ownAction ? 'outgoing' : 'incoming',
                amounts: transferAmounts(details),
                other: ownAction ? details.target : otherActor(state, event) }];
        }
        if (event.action === 'attack' && (ownAction || received)) {
            return [{ ...entry, direction: ownAction ? 'outgoing' : 'incoming',
                other: ownAction ? details.target : otherActor(state, event),
                ...(ownAction ? { count: details.count, damageInflicted: details.hpLost } : { damageTaken: details.hpLost, absorbed: details.absorbed }),
                defeated: Boolean(details.defeated) }];
        }
        if (event.action === 'move' && ownAction) {
            return (details.captured || []).map(site => ({ ...entry, action: 'captureFactory',
                tile: { x: site.x, y: site.y }, resource: site.resource }));
        }
        if (['demolishFactory', 'rebuildFactory'].includes(event.action) && ownAction) return [{ ...entry, tile: details.tile }];
        if (event.action === 'upgrade' && ownAction && details.cost !== undefined) {
            return [{ ...entry, cost: details.cost, range: details.range }];
        }
        if (['rounds', 'forceRound', 'sandbox:advance'].includes(event.action) && details.industryIncome?.[self.id]) {
            return [{ ...entry, action: 'factoryIncome', amounts: details.industryIncome[self.id] }];
        }
        if (ownAction && ['collectFactory', 'collectAllFactories'].includes(event.action)) {
            return (details.collected || [details]).map(site => ({ ...entry, action: 'collectFactory',
                tile: site.tile, amounts: { [site.resource]: site.amount } }));
        }
        return [];
    }) : [];

    return { ...listing(game, players), user_id: viewer, inviteCode: game.inviteCode,
        economyVersion: state.economyVersion, mapPreset: state.mapPreset,
        council: council.view(state,self), winners:state.winners,
        effectiveSettings:state.council?.active ? effectiveSettings(state.settings,state.council.active) : undefined,
        demonstration: state.demonstration && { name: state.demonstration.name, title: state.demonstration.title, version: state.demonstration.version },
        industry: state.economyVersion === INDUSTRY_VERSION && self ? {
            round: state.roundNumber, claims: { [self.id]: state.industry?.claims?.[self.id] || {} },
            paid: Object.fromEntries(Object.entries(state.industry?.paid || {}).filter(([, actor]) => actor === self.id))
        } : undefined,
        recentOrders: (state.orderReceipts || []).filter(receipt=>receipt.owner===viewer).map(receipt=>receipt.result),
        activity, notifications: self ? notificationView(state, game.bopReads, self.id) : undefined, opening: state.opening,
        size: { width: state.map.width, height: state.map.height }, terrainRows: state.map.terrainRows,
        factories, forts, loot, publicLog, winner: state.winner, finishedAt: state.finishedAt, termination: state.termination,
        revision: state.revision, roundNumber: state.roundNumber, nextRoundAt: state.nextRoundAt, serverNow: game.bopReadAt ?? Date.now(),
        daily: daily.status(state,game.bopReadAt), session: sessionView(state,game.bopReadAt), sessionSchedule: state.sessionSchedule && {
            zone: state.sessionSchedule.zone, duration: state.sessionSchedule.duration,
            once: state.sessionSchedule.once, weekly: state.sessionSchedule.weekly
        },
        settingsVersion: state.settingsVersion, settings: { ...state.settings }, pending: { ...state.pending },
        minuteMode: state.minuteMode, timingVersion: state.timingVersion, clockMode: state.clockMode || 'timed',
        epoch: state.epoch, capacity: state.status === 'lobby' ? require('./bop/map').spawnCandidates(state.map).length : undefined };
}

function sandboxGame(game, viewer, portraits) {
    const state = game.bop;
    const view = bopGame(game,viewer,portraits);
    const players = state.players.map((actor,index) => ({
        ...view.players[index], fictional: Boolean(actor.fictional),
        hp: actor.hp, ap: actor.ap, wood: actor.wood, metal: actor.metal, range: actor.range,
        effectiveRange: effectiveRange(state,actor), shield: actor.hp > 0 ? shieldAt(state.forts, actor.position) : 0
    }));
    return { ...view, controller: true,
        recentOrders: (state.orderReceipts || []).filter(receipt=>receipt.owner.startsWith(String(viewer)+':')).map(receipt=>receipt.result),
        industry: state.industry, players, forts: state.forts, loot: state.loot, factories: state.map.factories,
        actorNotifications: Object.fromEntries(players.map(player => [player._id, notificationView(state, game.bopReads, player._id)])),
        interventions: state.audit.filter(event => event.details?.industryIncome || event.details?.test || event.details?.actingId || privateActions.has(event.action)).map(event =>
            ({ actor: event.actor === viewer ? 'You' : 'Another authorized controller', round: event.round, timestamp: event.timestamp, action: event.action, actingId: otherActor(state, event), details: event.details })) };
}

module.exports = { sandboxGame, legacyGame, legacyPlayer, bopGame, listing };
