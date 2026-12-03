const { randomInt } = require('crypto');
const defaultMap = require('../../config/maps/riverlands-c.json');

const TERRAIN = { '.': 'plains', F: 'forest', M: 'mountain', R: 'river', B: 'bridge' };
const MAX_DIMENSION = 64;

class GameError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

const key = ({ x, y }) => x + ',' + y;
const sameTile = (a, b) => Boolean(a && b && a.x === b.x && a.y === b.y);
const adjacent = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
const isLand = tile => ['.', 'F', 'M'].includes(tile);
const terrainAt = (map, { x, y }) => map.terrainRows[y][x];

function position(map, value) {
    if (!value || !Number.isInteger(value.x) || !Number.isInteger(value.y)
        || value.x < 0 || value.y < 0 || value.x >= map.width || value.y >= map.height) {
        throw new GameError('Coordinates are outside the map or are not integers.');
    }
    return { x: value.x, y: value.y };
}

function makeMap(template = defaultMap) {
    const { width, height, terrainRows, resourceSites = [] } = template || {};
    if (![width, height].every(size => Number.isInteger(size) && size >= 2 && size <= MAX_DIMENSION)
        || !Array.isArray(terrainRows) || terrainRows.length !== height
        || terrainRows.some(row => typeof row !== 'string' || row.length !== width || !/^[.FMRB]+$/.test(row))
        || !Array.isArray(resourceSites) || resourceSites.length > width * height) {
        throw new GameError('Map requires rectangular terrain rows, dimensions 2 through 64 and valid factory sites.');
    }
    const map = { width, height, terrainRows: [...terrainRows], factories: [] };
    const sites = new Set();
    for (const site of resourceSites) {
        const coords = position(map, site);
        if (!['wood', 'metal'].includes(site.resource) || !isLand(terrainAt(map, coords)) || sites.has(key(coords))) {
            throw new GameError('Factory sites must be distinct land tiles with wood or metal.');
        }
        sites.add(key(coords));
        map.factories.push({ ...coords, resource: site.resource, operational: true, owner: null, stored: 0 });
    }
    return map;
}

function spawnCandidates(map) {
    const sites = new Set(map.factories.map(key));
    return map.terrainRows.flatMap((row, y) => [...row].flatMap((terrain, x) =>
        ['.', 'F'].includes(terrain) && !sites.has(key({ x, y })) ? [{ x, y }] : []
    ));
}

function sampleSpawns(map, count, sample = randomInt) {
    const pool = spawnCandidates(map);
    if (count > pool.length) throw new GameError('The map has too few eligible spawn tiles.', 409);
    for (let i = 0; i < count; i++) {
        const j = sample(i, pool.length);
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, count);
}

function setTerrain(map, target, terrain) {
    const row = map.terrainRows[target.y];
    map.terrainRows[target.y] = row.slice(0, target.x) + terrain + row.slice(target.x + 1);
}

module.exports = { TERRAIN, GameError, key, sameTile, adjacent, isLand, terrainAt, position, makeMap, spawnCandidates, sampleSpawns, setTerrain };
