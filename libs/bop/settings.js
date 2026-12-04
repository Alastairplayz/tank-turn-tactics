const { GameError } = require('./map');
const { INDUSTRY_VERSION } = require('../../public/js/game-engine/bop-rules');

const DEFAULTS = Object.freeze({
    startingHp: 3, maxHp: 3, startingAp: 1, startingWood: 0, startingMetal: 0, apIncome: 1, roundInterval: 24,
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
    'startingHp', 'maxHp', 'startingAp', 'startingWood', 'startingMetal', 'baseRange', 'maxRange', 'mountainBonus',
    'transferRange', 'factoryCollectionRange', 'attackDamage', 'plainsCost', 'forestCost', 'mountainCost', 'riverCost', 'bridgeCost'
]);
const ZERO_ALLOWED = new Set(['startingAp', 'startingWood', 'startingMetal', 'mountainBonus', 'upgradeCostStep', 'healMetal', 'healAp', 'fortWood', 'fortAp',
    'fortDemolishAp', 'buildBridgeWood', 'demolishBridgeAp', 'demolishFactoryAp',
    'rebuildFactoryWood', 'rebuildFactoryMetal', 'rebuildFactoryAp']);

const TIMING_VERSION = 2;
const MAX_MINUTES = 43200;
const TIMED_DEFAULTS = Object.freeze({ ...DEFAULTS, roundInterval: 1440, baseRange: 3, upgradeCost: 4 });
const INDUSTRY_DEFAULTS = Object.freeze({ ...TIMED_DEFAULTS, production: 2, factoryCollectionRange: 3, neutralAllowance: 1 });
function defaultsFor(timing, economyVersion) {
    return economyVersion === INDUSTRY_VERSION ? INDUSTRY_DEFAULTS : timing === TIMING_VERSION ? TIMED_DEFAULTS : DEFAULTS;
}
const MODES = ['standard', 'custom', 'sandbox'];

function durationMinutes(duration) {
    if (!duration || typeof duration !== 'object' || Object.keys(duration).some(key => !['value','unit'].includes(key))) {
        throw new GameError('Choose a whole round duration and its unit.');
    }
    const units = { minutes: 1, hours: 60, days: 1440 };
    const multiplier = Object.hasOwn(units, duration.unit) && units[duration.unit];
    const minutes = duration.value * multiplier;
    if (!Number.isSafeInteger(duration.value) || duration.value < 1 || !multiplier
        || !Number.isSafeInteger(minutes) || minutes > MAX_MINUTES) {
        throw new GameError('Round duration must be between 1 and 43,200 minutes (30 days).');
    }
    return minutes;
}

function unitsToSettings(state, input = {}, duration) {
    if (duration === undefined) return input;
    if (state.timingVersion !== TIMING_VERSION) throw new GameError('Use the stored interval units for this older game.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new GameError('Settings must be an object.');
    return { ...input, roundInterval: durationMinutes(duration) };
}

function boundsFor(key, timingVersion, economyVersion) {
    if (key === 'neutralAllowance') return { min: 1, max: 10 };
    if (economyVersion === INDUSTRY_VERSION && key === 'factoryCollectionRange') return { min: 1, max: 10 };
    return { min: ZERO_ALLOWED.has(key) ? 0 : 1, max: key === 'roundInterval' ? (timingVersion === TIMING_VERSION ? MAX_MINUTES : 720) : 100 };
}

function validateSettings(patch, current = DEFAULTS, active = false, timingVersion, economyVersion) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new GameError('Settings must be an object.');
    const result = { ...current };
    for (const [key, value] of Object.entries(patch)) {
        const supported = key === 'neutralAllowance' ? economyVersion === INDUSTRY_VERSION : Object.hasOwn(DEFAULTS, key);
        if (!supported || (active && (LOCKED_ACTIVE.has(key) || key === 'neutralAllowance'))) {
            throw new GameError('This setting cannot be edited: ' + key);
        }
        const { min, max } = boundsFor(key, timingVersion, economyVersion);
        if (!Number.isSafeInteger(value) || value < min || value > max) {
            throw new GameError('Invalid integer for ' + key + '.');
        }
        result[key] = value;
    }
    if (result.startingHp > result.maxHp || result.baseRange > result.maxRange) {
        throw new GameError('Starting HP and attack range must fit their respective caps.');
    }
    return result;
}

module.exports = { DEFAULTS, TIMED_DEFAULTS, INDUSTRY_VERSION, defaultsFor, TIMING_VERSION, MODES, durationMinutes, unitsToSettings, boundsFor, BOUNDARY_KEYS, LOCKED_ACTIVE, validateSettings };
