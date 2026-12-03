const bopRules = (() => {
    const costs = { '.': 'plainsCost', F: 'forestCost', M: 'mountainCost', R: 'riverCost', B: 'bridgeCost' };

    function stepCost(settings, terrain, buildBridge = false) {
        if (buildBridge && terrain !== 'R') return null;
        return buildBridge
            ? { ap: settings.buildBridgeAp, wood: settings.buildBridgeWood }
            : { ap: settings[costs[terrain]], wood: 0 };
    }

    return { stepCost };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = bopRules;
