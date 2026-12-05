const bopRules = (() => {
    const costs = { '.': 'plainsCost', F: 'forestCost', M: 'mountainCost', R: 'riverCost', B: 'bridgeCost' };

    const councilBills = Object.freeze({
        infrastructure: { name:'Infrastructure', min:3, duration:2, cooldown:0, changes:{ buildBridgeWood:-1 } },
        medical: { name:'Medical Subsidy', min:3, duration:2, cooldown:0, changes:{ healMetal:-1 } },
        appropriation: { name:'Material Appropriation', min:3, duration:0, cooldown:2, note:'Grant 4 wood or 4 metal to a survivor' },
        industry: { name:'Industrial Subsidy', min:3, duration:1, cooldown:2, changes:{ production:1 } },
        shipment: { name:'Emergency Shipment', min:3, duration:0, cooldown:4, note:'Queue an extra announced supply drop' },
        works: { name:'Public Works', min:3, duration:1, cooldown:2, changes:{ mountainCost:-1, riverCost:-1 } },
        expansion: { name:'Industrial Expansion', min:3, duration:2, cooldown:0, changes:{ factoryCollectionRange:1 } },
        reconstruction: { name:'Reconstruction', min:3, duration:2, cooldown:0, changes:{ rebuildFactoryWood:-2 } },
        mobilize: { name:'Emergency Mobilization', min:6, duration:1, cooldown:4, group:'ap', changes:{ apIncome:1 } },
        demobilize: { name:'Demobilization', min:6, duration:1, cooldown:4, group:'ap', zero:['apIncome'] },
        sanctions: { name:'Industrial Sanctions', min:6, duration:2, cooldown:2, group:'production', changes:{ production:-1 } },
        reform: { name:'Military Reform', min:6, duration:2, cooldown:2, changes:{ upgradeCost:-1 } },
        defensive: { name:'Defensive Subsidy', min:6, duration:2, cooldown:2, changes:{ fortWood:-2 } },
        disarm: { name:'Disarmament', min:6, duration:1, cooldown:2, group:'range', range:-1 },
        procurement: { name:'Military Procurement', min:6, duration:1, cooldown:2, group:'range', range:1 },
        embargo: { name:'Strategic Materials Embargo', min:6, duration:1, cooldown:2, note:'Block wood and metal transfers; AP transfers remain legal' },
        nationalize: { name:'Industrial Nationalization', min:6, duration:1, cooldown:4, group:'production', zero:['production'] }
    });

    function effectiveSettings(settings, law) {
        const bill = law && Object.hasOwn(councilBills, law.bill) && councilBills[law.bill];
        if (!bill) return settings;
        const effective = { ...settings };
        for (const [field, delta] of Object.entries(law.modifier?.changes || bill.changes || {})) {
            const floor = ['mountainCost','riverCost'].includes(field) ? 1 : 0;
            effective[field] = Math.max(floor, (effective[field] ?? 1) + delta);
        }
        for (const field of bill.zero || []) effective[field] = 0;
        return effective;
    }

    function effectiveAttackRange(range, law) {
        return Math.max(1, range + (law && Object.hasOwn(councilBills, law.bill) ? (law.modifier?.range ?? councilBills[law.bill].range) || 0 : 0));
    }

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

    return { councilBills, effectiveSettings, effectiveAttackRange, stepCost, upgradePrice, collectionRange, crossesTile, shotBlocker, bundleAmounts,
        INDUSTRY_VERSION, factoryKey, allowance, claim, factoryPayouts, shieldAt };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = bopRules;
