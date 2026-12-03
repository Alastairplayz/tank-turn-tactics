const fs = require('fs');
const vm = require('vm');
const { checkRange } = require('../libs/game_utils');
const { transferRange } = require('../public/js/game-engine/range-rules');

const context = vm.createContext({});
for (const script of ['range-rules.js', 'Game.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/js/game-engine/' + script), 'utf8'), context);
}

const grid = Array.from({ length: 6 }, (_, x) =>
    Array.from({ length: 4 }, (_, y) => ({ coords: { x, y } }))
);
const allTiles = grid.flat();

test.each([0, 1, 1.5, 2, Infinity])('tile enumeration matches the server at board edges for range %s', range => {
    const origin = { x: 0, y: 3 };
    const highlighted = [];
    const predicate = vm.runInContext('inRange', context);
    context.visitRangeTiles(grid, origin, range, predicate, tile => highlighted.push(tile));
    expect(highlighted).toEqual(allTiles.filter(tile => checkRange(origin, tile.coords, range)));
});

test('AP transfer shares the existing finite and unlimited range rules', () => {
    expect(transferRange(2, 2)).toBe(4);
    expect(transferRange(2, 0)).toBe(Infinity);
    expect(transferRange(2, -1)).toBe(Infinity);
});

test('movement range counts orthogonal steps against remaining AP', () => {
    const origin = { x: 0, y: 0 };
    const highlighted = [];
    context.visitRangeTiles(grid, origin, 2, context.inMoveRange, tile => highlighted.push(tile.coords));
    expect(highlighted).toEqual([
        { x: 0, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 },
        { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }
    ]);
});
