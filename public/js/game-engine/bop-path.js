const bopPath = ((rules) => {
    const key = p => p.x + ',' + p.y;
    const same = (a, b) => Boolean(a && b && a.x === b.x && a.y === b.y);
    function route(world, actor, destinations, preferBridges = false, bridgeChoices = new Map()) {
        const { terrainRows, settings, players } = world;
        const occupied = new Set(players.filter(p => p.alive && !same(p.position, actor) && p.position).map(p => key(p.position)));
        const rows = terrainRows.map(row => [...row]);
        const result = { path: [], costs: [], ap: 0, wood: 0 };
        let position = actor;
        // One explicit route strategy minimizes AP without construction.
        // The alternative prefers construction on river entries and reports the exact wood cost.
        for (const destination of destinations) {
            const target = key(destination);
            const queue = [{ ...position, distance: 0 }];
            const distances = new Map([[key(position), 0]]);
            const previous = new Map();
            while (queue.length) {
                queue.sort((a, b) => b.distance - a.distance);
                const current = queue.pop();
                if (current.distance !== distances.get(key(current))) continue;
                if (same(current, destination)) break;
                for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
                    const next = { x: current.x + dx, y: current.y + dy };
                    const terrain = rows[next.y]?.[next.x];
                    if (!terrain || occupied.has(key(next))) continue;
                    const buildBridge = terrain === 'R' && (bridgeChoices.get(key(next)) ?? preferBridges);
                    const cost = rules.stepCost(settings, terrain, buildBridge);
                    const distance = current.distance + cost.ap;
                    if (distance >= (distances.get(key(next)) ?? Infinity)) continue;
                    distances.set(key(next), distance);
                    previous.set(key(next), { from: key(current), step: { ...next, buildBridge }, cost });
                    queue.push({ ...next, distance });
                }
            }
            if (!distances.has(target)) return null;
            const segment = [];
            for (let cursor = target; previous.has(cursor);) {
                const step = previous.get(cursor);
                segment.push(step);
                cursor = step.from;
            }
            for (const { step, cost } of segment.reverse()) {
                result.path.push(step);
                result.costs.push(cost);
                result.ap += cost.ap;
                result.wood += cost.wood;
                if (step.buildBridge) rows[step.y][step.x] = 'B';
            }
            position = destination;
        }
        return result;
    }
    function affordable(world, actor, budget) {
        const reached = new Map([[key(actor), [{ ap: 0, wood: 0 }]]]);
        const frontier = [{ tile: actor, ap: 0, wood: 0 }];
        const blocked = new Set(world.players.filter(p => p.alive && p.position && !same(p.position, actor)).map(p => key(p.position)));
        for (let i = 0; i < frontier.length; i++) {
            const node = frontier[i];
            for (const [dx, dy] of [[1,0], [0,1], [-1,0], [0,-1]]) {
                const tile = { x: node.tile.x + dx, y: node.tile.y + dy };
                const id = key(tile);
                const terrain = world.terrainRows[tile.y]?.[tile.x];
                if (!terrain || blocked.has(id)) continue;
                const alternatives = terrain === 'R' ? [false, true] : [false];
                for (const build of alternatives) {
                    const cost = rules.stepCost(world.settings, terrain, build);
                    const ap = node.ap + cost.ap;
                    const wood = node.wood + cost.wood;
                    if (ap > budget.ap || wood > budget.wood) continue;
                    const states = reached.get(id) || [];
                    if (states.some(state => state.ap <= ap && state.wood <= wood)) continue;
                    reached.set(id, [...states.filter(state => state.ap < ap || state.wood < wood), { ap, wood }]);
                    frontier.push({ tile, ap, wood });
                }
            }
        }
        reached.delete(key(actor));
        return new Set(reached.keys());
    }
    function trace(world, actor, steps, budget = {}) {
        const built = new Set();
        const captures = new Map();
        const costs = [];
        let previous = actor;
        let ap = 0;
        let wood = 0;
        let unaffordable = -1;
        const occupied = new Set(world.players.filter(p => p.alive && p.position && !same(p.position, actor)).map(p => key(p.position)));
        for (let i = 0; i < steps.length; i++) {
            const step = steps[i];
            const id = key(step);
            const source = built.has(id) ? 'B' : world.terrainRows[step.y]?.[step.x];
            if (!source || Math.abs(step.x - previous.x) + Math.abs(step.y - previous.y) !== 1) {
                return { error: 'Select the next orthogonally adjacent tile.', index: i };
            }
            if (occupied.has(id)) return { error: 'A living unit occupies that tile.', index: i };
            const cost = rules.stepCost(world.settings, source, step.buildBridge === true);
            if (!cost) return { error: 'A bridge can only be built when entering a river tile.', index: i };
            if (step.buildBridge) built.add(id);
            ap += cost.ap;
            wood += cost.wood;
            if (unaffordable === -1 && (ap > (budget.ap ?? Infinity) || wood > (budget.wood ?? Infinity))) unaffordable = i;
            costs.push({ ...cost, terrain: source });
            const site = world.factories?.find(factory => key(factory) === id);
            if (site?.operational) captures.set(id, site);
            previous = step;
        }
        return { path: steps, costs, ap, wood, unaffordable, captures: [...captures.values()] };
    }

    return { route, affordable, trace, key, same };
})(typeof module === 'undefined' ? bopRules : require('./bop-rules'));
if (typeof module !== 'undefined') module.exports = bopPath;
