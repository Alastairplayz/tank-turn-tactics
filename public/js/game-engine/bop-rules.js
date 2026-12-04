const bopRules = (() => {
    const costs = { '.': 'plainsCost', F: 'forestCost', M: 'mountainCost', R: 'riverCost', B: 'bridgeCost' };

    function stepCost(settings, terrain, buildBridge = false) {
        if (buildBridge && terrain !== 'R') return null;
        return buildBridge
            ? { ap: settings.buildBridgeAp, wood: settings.buildBridgeWood }
            : { ap: settings[costs[terrain]], wood: 0 };
    }

    function upgradePrice(settings, range) {
        return settings.upgradeCost + Math.max(0, range - settings.baseRange) * (settings.upgradeCostStep ?? 0);
    }

    function collectionRange(settings) {
        return settings.factoryCollectionRange ?? 1;
    }

    const INDUSTRY_VERSION = 2;
    const factoryKey = site => site.x + ',' + site.y;

    function allowance(ledger, round, settings, site, actor) {
        if (ledger?.round !== round) return settings.neutralAllowance;
        const key = factoryKey(site);
        if (ledger.paid?.[key] === actor) return 0;
        return Math.max(0, settings.neutralAllowance - (ledger.claims?.[actor]?.[key] ?? 0));
    }

    function claim(ledger, actor, site) {
        const claims = (ledger.claims[actor] ||= {});
        const key = factoryKey(site);
        claims[key] = (claims[key] ?? 0) + 1;
    }

    function factoryPayouts(sites, living, production, count) {
        const paid = {};
        const income = {};
        for (const site of sites) {
            if (!site.operational || !living.has(site.owner)) continue;
            paid[factoryKey(site)] = site.owner;
            const reserves = (income[site.owner] ||= { wood: 0, metal: 0 });
            reserves[site.resource] += production * count;
        }
        return { paid, income };
    }

    function shieldAt(forts, position) {
        return position ? (forts.find(fort => fort.x === position.x && fort.y === position.y)?.durability ?? 0) : 0;
    }

    // Intersect the segment with the open interior of a tile. A point-only
    // contact, including travelling exactly along an edge, has no interior.
    function crossesTile(start, end, tile) {
        let enter = 0;
        let exit = 1;
        for (const axis of ['x', 'y']) {
            const delta = end[axis] - start[axis];
            const offset = tile[axis] - start[axis];
            if (!delta) {
                if (offset !== 0) return false;
                continue;
            }
            const a = (offset - 0.5) / delta;
            const b = (offset + 0.5) / delta;
            enter = Math.max(enter, Math.min(a, b));
            exit = Math.min(exit, Math.max(a, b));
        }
        return enter < exit;
    }

    function shotBlocker(players, start, end) {
        return players.find(player => {
            const tile = player.position;
            return player.alive && tile && ![start, end].some(p => p.x === tile.x && p.y === tile.y)
                && crossesTile(start, end, tile);
        });
    }

    function bundleAmounts(amounts) {
        if (!amounts || typeof amounts !== 'object' || Array.isArray(amounts)
            || Object.keys(amounts).some(key => !['ap', 'wood', 'metal'].includes(key))) return null;
        const entries = ['ap', 'wood', 'metal'].map(key => [key, Object.hasOwn(amounts, key) ? amounts[key] : 0]);
        if (entries.some(([, amount]) => !Number.isSafeInteger(amount) || amount < 0)
            || !entries.some(([, amount]) => amount > 0)) return null;
        return Object.fromEntries(entries.filter(([, amount]) => amount > 0));
    }

    return { stepCost, upgradePrice, collectionRange, crossesTile, shotBlocker, bundleAmounts,
        INDUSTRY_VERSION, factoryKey, allowance, claim, factoryPayouts, shieldAt };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = bopRules;
