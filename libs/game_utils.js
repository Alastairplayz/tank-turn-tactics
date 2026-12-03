const { inRange } = require('../public/js/game-engine/range-rules.js');

/**
 *
 * @param {number} count
 * @param {Object} size
 * @param {number} size.width
 * @param {number} size.height
 * @param {{x: number, y: number}[]} takenLocations
 * @return {{x: number, y: number}[]}
 */
module.exports.assignLocation = function (count, size, takenLocations=[]) {
    const takenLocationStrings = takenLocations.map(p => JSON.stringify(p))
    let coords = new Set(takenLocationStrings);

    while (coords.size < count + takenLocationStrings.length) {
        const width = Math.floor(Math.random() * size.width);
        const height = Math.floor(Math.random() * size.height);
        coords.add(JSON.stringify({x: width, y: height})) // Stringify to bypass object shallow equality
    }

    let coordsArray = Array.from(coords)
    coordsArray = coordsArray.slice(takenLocationStrings.length, coords.size)

    // Reconvert set to array and parse json
    return coordsArray.map(strObjects => JSON.parse(strObjects));
}

module.exports.checkRange = inRange;

module.exports.checkGrid = function (position, game) {
    return position.x >= 0 && position.y >= 0 && position.x < game.size.width && position.y < game.size.height
}