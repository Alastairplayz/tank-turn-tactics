const { inRange } = require('../../public/js/game-engine/range-rules');
const { stepCost, upgradePrice, collectionRange, shotBlocker, bundleAmounts, effectiveAttackRange, effectiveSettings, INDUSTRY_VERSION, allowance, claim } = require('../../public/js/game-engine/bop-rules');
const { GameError, position, sameTile, adjacent, isLand, terrainAt, setTerrain } = require('./map');
const { findPlayer, participant, finishIfNeeded } = require('./lifecycle');
const council = require('./council');
const daily = require('./daily_clock');
const sessionClock = require('./session_clock');

const occupiedByOther = (state, player, tile) => state.players.some(other =>
    other !== player && other.hp > 0 && sameTile(other.position, tile));
const factoryAt = (state, tile) => state.map.factories.find(factory => sameTile(factory, tile));
const fortAt = (state, tile) => state.forts.find(fort => sameTile(fort, tile));
const lootAt = (state, tile) => state.loot.find(cache => sameTile(cache, tile));
const effectiveRange = (state, player) => {
    const range = player.range + (player.position && terrainAt(state.map, player.position) === 'M' ? state.settings.mountainBonus : 0);
    return state.council?.active ? effectiveAttackRange(range, state.council.active) : range;
};

function requireRule(condition, message, status) {
    if (!condition) throw new GameError(message, status);
}

function quantity(value) {
    requireRule(Number.isSafeInteger(value) && value > 0, 'Enter a positive whole number.');
    return value;
}

function spend(player, cost) {
    for (const [resource, amount] of Object.entries(cost)) {
        requireRule(Number.isSafeInteger(amount) && player[resource] >= amount, 'Insufficient ' + resource.toUpperCase() + '.');
    }
    for (const [resource, amount] of Object.entries(cost)) player[resource] -= amount;
}

function eliminate(state, player) {
    player.hp = 0;
    player.ap = 0;
    if (player.wood || player.metal) {
        let cache = lootAt(state, player.position);
        if (!cache) {
            cache = { ...player.position, wood: 0, metal: 0 };
            state.loot.push(cache);
        }
        requireRule(Number.isSafeInteger(cache.wood + player.wood) && Number.isSafeInteger(cache.metal + player.metal),
            'The resulting loot cache would exceed the supported integer range.');
        cache.wood += player.wood;
        cache.metal += player.metal;
        player.wood = player.metal = 0;
    }
    for (const factory of state.map.factories) if (factory.owner === player.id) factory.owner = null;
    council.cancelCollective(state);
    finishIfNeeded(state);
}

function capture(state, player) {
    const factory = factoryAt(state, player.position);
    if (factory?.operational) factory.owner = player.id;
}

function move(state, actor, input) {
    requireRule(Array.isArray(input.path) && input.path.length > 0, 'Provide at least one movement step.');
    // Work on a local path projection so a rejected step leaves even the draft unchanged.
    const rows = { ...state.map, terrainRows: [...state.map.terrainRows] };
    const path = [];
    let last = actor.position;
    const cost = { ap: 0, wood: 0 };
    for (const raw of input.path) {
        const tile = position(state.map, raw);
        requireRule(adjacent(last, tile), 'Each movement step must be orthogonally adjacent.');
        requireRule(!occupiedByOther(state, actor, tile), 'A living participant occupies that tile.');
        requireRule(raw.buildBridge === undefined || typeof raw.buildBridge === 'boolean', 'Invalid bridge option.');
        const step = stepCost(effectiveSettings(state.settings, state.council?.active), terrainAt(rows, tile), raw.buildBridge === true);
        requireRule(step, 'A bridge can only be built when entering a river tile.');
        cost.ap += step.ap;
        cost.wood += step.wood;
        if (raw.buildBridge) setTerrain(rows, tile, 'B');
        path.push({ ...tile, buildBridge: raw.buildBridge === true });
        last = tile;
    }
    spend(actor, cost);
    state.map.terrainRows = rows.terrainRows;
    const captured = [];
    for (const { x, y } of path) {
        actor.position = { x, y };
        const site = factoryAt(state, actor.position);
        if (site?.operational && site.owner !== actor.id) captured.push({ x, y, resource: site.resource, previousOwner: site.owner });
        capture(state, actor);
    }
    council.stat(state, actor, { movement:path.length, captures:captured.length });
    return { details: { path: path.map(({ x, y, buildBridge }) => buildBridge ? [x, y, true] : [x, y]), cost, captured },
        public: { tile: actor.position } };
}

function targetPlayer(state, actor, input, range) {
    const target = findPlayer(state, input.target);
    requireRule(target && target !== actor && target.hp > 0, 'Choose another living participant.');
    requireRule(inRange(actor.position, target.position, range), 'Target is out of range.');
    return target;
}

function attack(state, actor, input) {
    const count = quantity(input.amount);
    const target = targetPlayer(state, actor, input, effectiveRange(state, actor));
    const blocker = shotBlocker(state.players.map(player => ({ position: player.position, alive: player.hp > 0 })), actor.position, target.position);
    requireRule(!blocker, 'A living unit blocks the line of fire.');
    const damage = count * state.settings.attackDamage;
    requireRule(Number.isSafeInteger(damage), 'Damage exceeds the supported integer range.');
    spend(actor, { ap: count * state.settings.attackCost });
    let remaining = damage;
    let absorbed = 0;
    const fort = fortAt(state, target.position);
    if (fort) {
        absorbed = Math.min(remaining, fort.durability);
        remaining -= absorbed;
        fort.durability -= absorbed;
        if (!fort.durability) state.forts.splice(state.forts.indexOf(fort), 1);
    }
    const hpBefore = target.hp;
    target.hp = Math.max(0, target.hp - remaining);
    const hpLost = hpBefore - target.hp;
    const defeated = target.hp === 0;
    const lostFactories = defeated ? state.map.factories.filter(site => site.owner === target.id)
        .map(({ x, y, resource }) => ({ x, y, resource })) : [];
    if (defeated) eliminate(state, target);
    council.stat(state, actor, { damage:hpLost, eliminations:Number(defeated) });
    return { details: { target: target.id, count, damage, hpLost, absorbed, defeated, lostFactories } };
}

function transfer(state, actor, input) {
    const count = quantity(input.amount);
    const target = targetPlayer(state, actor, input, effectiveRange(state, actor));
    requireRule(['ap', 'wood', 'metal'].includes(input.resource), 'Choose AP, wood or metal.');
    requireRule(Number.isSafeInteger(target[input.resource] + count), 'Recipient reserve exceeds the supported integer range.');
    requireRule(state.council?.active?.bill !== 'embargo' || input.resource === 'ap', 'The materials embargo allows AP transfers only.', 409);
    spend(actor, { [input.resource]: count });
    target[input.resource] += count;
    council.stat(state, actor, { [input.resource + 'Donated']:count });
    return { details: { target: target.id, resource: input.resource, count } };
}

function transferBundle(state, actor, input) {
    const amounts = bundleAmounts(input.amounts);
    requireRule(amounts, 'Enter a whole, nonnegative transfer bundle with at least one positive amount.');
    const target = targetPlayer(state, actor, input, effectiveRange(state, actor));
    requireRule(state.council?.active?.bill !== 'embargo' || (!amounts.wood && !amounts.metal),
        'The materials embargo allows AP-only bundles.', 409);
    for (const [resource, amount] of Object.entries(amounts)) {
        requireRule(Number.isSafeInteger(target[resource] + amount), 'Recipient reserve exceeds the supported integer range.');
    }
    spend(actor, amounts);
    for (const [resource, amount] of Object.entries(amounts)) target[resource] += amount;
    council.stat(state, actor, Object.fromEntries(Object.entries(amounts).map(([resource, amount]) => [resource+'Donated',amount])));
    return { details: { target: target.id, amounts } };
}

function collectionIssue(state, actor, site) {
    if (state.economyVersion === INDUSTRY_VERSION) {
        if (!site?.operational || site.owner !== null) return 'Choose an operational neutral factory. Owned factories deliver automatically.';
        const range = collectionRange(effectiveSettings(state.settings, state.council?.active));
        if (!inRange(actor.position, site, range)) return 'Factory is outside your collection radius of ' + range + ' tiles.';
        if (!allowance(state.industry, state.roundNumber, state.settings, site, actor.id)) return 'This round’s personal allowance has already been used.';
        return '';
    }
    if (!site?.operational || site.owner !== actor.id) return 'Choose an owned operational factory.';
    const range = collectionRange(effectiveSettings(state.settings, state.council?.active));
    if (!inRange(actor.position, site, range)) return 'Factory is outside your collection radius of ' + range + ' tiles.';
    if (!site.stored) return 'This factory has no stock ready to collect.';
    return '';
}

function collectSites(state, actor, sites) {
    const revised = state.economyVersion === INDUSTRY_VERSION;
    const totals = { wood: 0, metal: 0 };
    const collected = sites.map(site => {
        const amount = revised ? 1 : site.stored;
        totals[site.resource] += amount;
        return { tile: { x: site.x, y: site.y }, resource: site.resource, amount, ...(revised ? {} : { owner: actor.id }) };
    });
    requireRule(Object.entries(totals).every(([resource, amount]) => Number.isSafeInteger(actor[resource] + amount)),
        'The resulting reserves would exceed the supported integer range.');
    for (const [resource, amount] of Object.entries(totals)) actor[resource] += amount;
    if (revised) {
        if (state.industry?.round !== state.roundNumber) state.industry = { round: state.roundNumber, claims: {}, paid: {} };
        for (const site of sites) claim(state.industry, actor.id, site);
    } else for (const site of sites) site.stored = 0;
    return collected;
}

function terrainAction(state, actor, input) {
    const rules = effectiveSettings(state.settings, state.council?.active);
    const here = actor.position;
    const tile = input.target === undefined ? here : position(state.map, input.target);
    const factory = factoryAt(state, tile);
    const fort = fortAt(state, here);
    const onTile = sameTile(here, tile);
    const terrain = terrainAt(state.map, here);
    switch (input.action) {
        case 'upgrade':
            requireRule(actor.range < rules.maxRange, 'Permanent range is already at its cap.');
            {
                const cost = upgradePrice(rules, actor.range);
                spend(actor, { ap: cost });
                actor.range++;
                return { details: { range: actor.range, cost } };
            }
        case 'heal':
            requireRule(actor.hp < rules.maxHp, 'HP is already at its cap.');
            spend(actor, { metal: rules.healMetal, ap: rules.healAp });
            actor.hp++;
            return { details: { hp: actor.hp } };
        case 'buildFort':
            requireRule(isLand(terrain) && !fort, 'Build a fortification on unfortified land.');
            spend(actor, { wood: rules.fortWood, ap: rules.fortAp });
            state.forts.push({ ...here, durability: 1 });
            return { details: { tile: here } };
        case 'demolishFort':
            requireRule(fort, 'No fortification occupies your tile.');
            spend(actor, { ap: rules.fortDemolishAp });
            state.forts.splice(state.forts.indexOf(fort), 1);
            return { details: { tile: here } };
        case 'demolishBridge':
            requireRule((onTile || adjacent(here, tile)) && terrainAt(state.map, tile) === 'B'
                && !occupiedByOther(state, actor, tile), 'Choose an unoccupied bridge on or adjacent to your tile.');
            spend(actor, { ap: rules.demolishBridgeAp });
            setTerrain(state.map, tile, 'R');
            return { details: { tile }, public: { tile } };
        case 'collectFactory': {
            const issue = collectionIssue(state, actor, factory);
            requireRule(!issue, issue);
            return { details: collectSites(state, actor, [factory])[0] };
        }
        case 'collectAllFactories': {
            const sites = state.map.factories.filter(site => !collectionIssue(state, actor, site));
            requireRule(sites.length, state.economyVersion === INDUSTRY_VERSION
                ? 'No neutral factories in range have personal allowance left this round.' : 'No owned factories in collection range have stock ready.');
            return { details: { collected: collectSites(state, actor, sites) } };
        }
        case 'demolishFactory':
            requireRule(onTile && factory?.operational, 'Stand on an operational factory to demolish it.');
            spend(actor, { ap: rules.demolishFactoryAp });
            Object.assign(factory, { operational: false, owner: null, stored: 0 });
            return { details: { tile }, public: { tile } };
        case 'rebuildFactory':
            requireRule(onTile && factory && !factory.operational, 'Stand on a disabled factory to rebuild it.');
            spend(actor, { wood: rules.rebuildFactoryWood, metal: rules.rebuildFactoryMetal, ap: rules.rebuildFactoryAp });
            Object.assign(factory, { operational: true, owner: actor.id, stored: 0 });
            return { details: { tile }, public: { tile } };
        case 'collectLoot': {
            const cache = lootAt(state, here);
            requireRule(cache, 'No loot is present on your tile.');
            const { wood, metal } = cache;
            requireRule(Number.isSafeInteger(actor.wood + wood) && Number.isSafeInteger(actor.metal + metal),
                'The resulting reserves would exceed the supported integer range.');
            actor.wood += wood;
            actor.metal += metal;
            state.loot.splice(state.loot.indexOf(cache), 1);
            return { details: { tile: here, wood, metal } };
        }
        default:
            throw new GameError('Unknown action.');
    }
}

function perform(state, user, input, now) {
    return performAs(state, participant(state, user), input, now);
}

function performAs(state, actor, input, now = Date.now()) {
    requireRule(state.status === 'active', 'The game is not accepting player actions.', 409);
    requireRule(state.clockMode !== 'session' || sessionClock.view(state, now)?.open,
        'Play is closed until the next session.', 409);
    requireRule(state.clockMode !== 'daily' || daily.status(state,now).open,
        'Military and economic orders are closed. Planning and politics remain available.',409);
    requireRule(actor?.hp > 0, 'Only living participants can perform this action.', 403);

    switch (input.action) {
        case 'move': return move(state, actor, input);
        case 'attack': return attack(state, actor, input);
        case 'transfer': return transfer(state, actor, input);
        case 'transferBundle': return transferBundle(state, actor, input);
        case 'collectDrop': return council.collect(state,actor,input.drop);
        default: return terrainAction(state, actor, input);
    }
}

module.exports = { occupiedByOther, factoryAt, fortAt, lootAt, effectiveRange, requireRule, eliminate, perform, performAs, move };
