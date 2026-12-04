const { GameError } = require('./map');

const DEFAULTS = Object.freeze({
    startingHp: 3, maxHp: 3, startingAp: 1, apIncome: 1, roundInterval: 24,
    baseRange: 2, maxRange: 5, mountainBonus: 1, transferRange: 2,
    attackCost: 1, attackDamage: 1, upgradeCost: 2, upgradeCostStep: 2, factoryCollectionRange: 2,
    plainsCost: 1, forestCost: 1, mountainCost: 2, riverCost: 2, bridgeCost: 1,
    production: 1, storageCap: 2,
    healMetal: 2, healAp: 1, fortWood: 5, fortAp: 0, fortDemolishAp: 1,
    buildBridgeWood: 2, buildBridgeAp: 1, demolishBridgeAp: 1,
    demolishFactoryAp: 2, rebuildFactoryWood: 3, rebuildFactoryMetal: 1, rebuildFactoryAp: 0
});
const BOUNDARY_KEYS = new Set(['apIncome', 'production', 'roundInterval']);
const LOCKED_ACTIVE = new Set([
    'startingHp', 'maxHp', 'startingAp', 'baseRange', 'maxRange', 'mountainBonus',
    'transferRange', 'factoryCollectionRange', 'attackDamage', 'plainsCost', 'forestCost', 'mountainCost', 'riverCost', 'bridgeCost'
]);
const ZERO_ALLOWED = new Set(['startingAp', 'mountainBonus', 'upgradeCostStep', 'healMetal', 'healAp', 'fortWood', 'fortAp',
    'fortDemolishAp', 'buildBridgeWood', 'demolishBridgeAp', 'demolishFactoryAp',
    'rebuildFactoryWood', 'rebuildFactoryMetal', 'rebuildFactoryAp']);

function validateSettings(patch, current = DEFAULTS, active = false) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new GameError('Settings must be an object.');
    const result = { ...current };
    for (const [key, value] of Object.entries(patch)) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key) || (active && LOCKED_ACTIVE.has(key))) {
            throw new GameError('This setting cannot be edited: ' + key);
        }
        const max = key === 'roundInterval' ? 720 : 100;
        if (!Number.isInteger(value) || value < (ZERO_ALLOWED.has(key) ? 0 : 1) || value > max) {
            throw new GameError('Invalid integer for ' + key + '.');
        }
        result[key] = value;
    }
    if (result.startingHp > result.maxHp || result.baseRange > result.maxRange) {
        throw new GameError('Starting HP and attack range must fit their respective caps.');
    }
    return result;
}

module.exports = { DEFAULTS, BOUNDARY_KEYS, LOCKED_ACTIVE, validateSettings };
