const bopTerrain = { '.': 'plains', F: 'forest', M: 'mountain', R: 'river', B: 'bridge' };
const tileKey = tile => tile.x + ',' + tile.y;
const sameBopTile = (a, b) => Boolean(a && b && a.x === b.x && a.y === b.y);
const columnLabel = index => index < 26 ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[index] : columnLabel(Math.floor(index / 26) - 1) + columnLabel(index % 26);
const coordinateLabel = tile => columnLabel(tile.x) + (tile.y + 1);

function drawBopMap(container, state, { selected, highlight = () => '', onSelect } = {}) {
    const focusKey = container.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const { width, height } = state.size;
    container.style.setProperty('--columns', width);
    const markup = document.createDocumentFragment();
    const index = items => new Map(items.map(tile => [tileKey(tile), tile]));
    const factories = index(state.factories);
    const forts = index(state.forts);
    const loot = index(state.loot);
    const players = new Map(state.players.filter(player => player.alive && player.position)
        .map(player => [tileKey(player.position), player]));
    const axis = label => {
        const cell = document.createElement('span');
        cell.className = 'axis';
        cell.textContent = label;
        markup.append(cell);
    };

    axis('');
    for (let x = 0; x < width; x++) axis(columnLabel(x));
    for (let y = 0; y < height; y++) {
        axis(y + 1);
        for (let x = 0; x < width; x++) {
            const position = { x, y };
            const key = tileKey(position);
            const terrain = bopTerrain[state.terrainRows[y][x]];
            const player = players.get(key);
            const factory = factories.get(key);
            const features = [
                factory && (factory.operational ? factory.resource + ' factory' : 'disabled ' + factory.resource + ' factory'),
                forts.has(key) && 'fortification',
                loot.has(key) && 'loot'
            ].filter(Boolean);
            const tile = document.createElement('button');
            tile.type = 'button';
            tile.className = ['tile', terrain, sameBopTile(selected, position) ? 'selected' : '', highlight(position)].join(' ');
            tile.dataset.key = key;
            tile.tabIndex = key === (focusKey || tileKey(selected || { x: 0, y: 0 })) ? 0 : -1;
            tile.title = [coordinateLabel(position), terrain, player?.name, ...features].filter(Boolean).join(' · ');
            tile.setAttribute('aria-label', tile.title);
            if (player) tile.textContent = (player.user_id ? '◆ ' : '') + player.name.slice(0, 2);
            if (features.length) {
                const mark = document.createElement('small');
                mark.textContent = [
                    factory && (factory.operational ? factory.resource === 'wood' ? 'W' : 'M' : '×'),
                    forts.has(key) && 'F',
                    loot.has(key) && 'L'
                ].filter(Boolean).join('');
                tile.append(mark);
            }
            if (onSelect) tile.onclick = () => onSelect(position);
            markup.append(tile);
        }
    }
    container.replaceChildren(markup);
    if (focusKey) container.querySelector('[data-key="' + focusKey + '"]')?.focus({ preventScroll: true });

    container.onkeydown = event => {
        const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (!direction || !event.target.dataset.key) return;
        event.preventDefault();
        const [x, y] = event.target.dataset.key.split(',').map(Number);
        const next = container.querySelector('[data-key="' + (x + direction[0]) + ',' + (y + direction[1]) + '"]');
        if (!next) return;
        event.target.tabIndex = -1;
        next.tabIndex = 0;
        next.focus();
    };
}
