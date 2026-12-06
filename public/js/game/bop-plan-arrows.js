const bopArrows = (() => {
    function aggregate(events, combined) {
        const output = [];
        const groups = new Map();
        for (const event of events) {
            if (!['move', 'attack', 'transferBundle'].includes(event.type)) continue;
            const previous = output.at(-1);
            if (combined && event.type === 'move' && previous?.type === 'move'
                && previous.actor === event.actor && previous.round === event.round
                && sameBopTile(previous.tile, event.from) && previous.lastCheckpoint + 1 === event.checkpoint) {
                previous.steps.push(...event.steps);
                previous.tile = event.tile;
                previous.cost.ap += event.cost.ap;
                previous.cost.wood += event.cost.wood;
                previous.lastCheckpoint = event.checkpoint;
                continue;
            }
            const key = [event.round, event.type, event.actor, event.target, tileKey(event.from), tileKey(event.tile)].join(':');
            const group = combined && event.type !== 'move' && groups.get(key);
            if (group) {
                group.cost.ap += event.cost.ap;
                group.damage += event.damage || 0;
                for (const [field, amount] of Object.entries(event.amounts || {})) group.amounts[field] = (group.amounts[field] || 0) + amount;
                continue;
            }
            const copy = { ...event, steps: [...event.steps || []], cost: { ...event.cost },
                amounts: { ...event.amounts }, damage: event.damage || 0, lastCheckpoint: event.checkpoint };
            output.push(copy);
            if (combined && event.type !== 'move') groups.set(key, copy);
        }
        return output;
    }

    function draw(state, events, combined, pending, activeCheckpoint) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('class', 'command-arrows');
        svg.setAttribute('viewBox', '0 0 ' + (state.size.width + 1) + ' ' + (state.size.height + 1));
        svg.setAttribute('aria-hidden', 'true');
        const make = (tag, attributes) => {
            const item = document.createElementNS(ns, tag);
            Object.entries(attributes).forEach(([name, value]) => item.setAttribute(name, value));
            return item;
        };
        const palette = { move: '#b4dfff', attack: '#ffb39a', transferBundle: '#c7eca9' };
        function render(event, dashed, offset) {
            const segments = event.type === 'move' && !combined ? event.steps.map((step, i) => ({
                from: event.steps[i - 1] || event.from, tile: step, steps: [step], cost: step.cost
            })) : [event];
            const color = event.invalid ? '#ff8f81' : palette[event.type];
            for (const piece of segments) {
                const points = [piece.from, ...(event.type === 'move' ? piece.steps : [piece.tile])];
                if (points.length < 2) continue;
                const coords = points.map(p => [p.x + 1.5, p.y + 1.5 + offset]);
                const [a, b] = coords.slice(-2);
                const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
                const head = [b, ...[-0.6, 0.6].map(delta => [b[0] - Math.cos(angle + delta) * .24,
                    b[1] - Math.sin(angle + delta) * .24])];
                const opacity = event.checkpoint === activeCheckpoint || event.round === state.round || dashed ? .95 : .52;
                const group = make('g', { opacity, fill: color, ...(event.preview ? {'data-attack-preview':event.invalid ? 'invalid' : 'pending'} : {}) });
                group.append(make('polyline', { points: coords.join(' '), fill: 'none', stroke: color, 'stroke-width': .065,
                    'stroke-dasharray': dashed ? '.16 .12' : event.type === 'transferBundle' ? '.24 .045' : 'none' }));
                if (!event.invalid) group.append(make('polygon', { points: head.join(' ') }));
                const amount = event.type === 'transferBundle'
                    ? Object.entries(event.amounts || {}).map(([field, value]) => value + field.toUpperCase()).join(' + ')
                    : [piece.cost?.ap && '−' + piece.cost.ap + ' AP', piece.cost?.wood && '−' + piece.cost.wood + ' W',
                        event.damage && event.damage + (event.preview ? ' raw dmg' : ' dmg')].filter(Boolean).join(' ');
                const label = make('text', { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 - .14, 'text-anchor': 'middle' });
                const status = event.preview ? (event.invalid || 'Preview').replace(/\.$/,'') : 'R' + event.round;
                label.textContent = status + (amount ? ' · ' + amount : '');
                group.append(label);
                svg.append(group);
            }
        }
        aggregate(events, combined).forEach((item, i) => render(item, false, (i % 3 - 1) * .085));
        if (pending) render(pending, true, 0);
        return svg;
    }
    return { aggregate, draw };
})();
