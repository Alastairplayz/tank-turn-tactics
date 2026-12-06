const bopTerrain = { '.': 'plains', F: 'forest', M: 'mountain', R: 'river', B: 'bridge' };
const factoryName = resource => resource === 'wood' ? 'Wood mill' : 'Metal factory';
const tileKey = tile => tile.x + ',' + tile.y;
const sameBopTile = (a, b) => Boolean(a && b && a.x === b.x && a.y === b.y);
const columnLabel = index => index < 26 ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[index] : columnLabel(Math.floor(index / 26) - 1) + columnLabel(index % 26);
const coordinateLabel = tile => columnLabel(tile.x) + (tile.y + 1);

// A neutral click on a living unit can select the actor only in authorized workspaces.
function canSelectMapActor(mode, hasDraft) {
    return !hasDraft && (mode === 'inspect' || mode === 'move');
}

function confirmActorSwitch(hasDraft) {
    return !hasDraft || window.confirm('Discard the pending order and change acting unit?');
}

function drawActingCard(container, player, stats, protection = '') {
    const name = player?.name || 'No acting unit';
    let portrait = container.querySelector('.acting-portrait');
    if (!portrait) {
        portrait = document.createElement('span');
        portrait.className = 'acting-portrait';
        portrait.setAttribute('aria-hidden', 'true');
        const info = document.createElement('span');
        const title = document.createElement('strong');
        title.className = 'acting-name';
        const reserves = document.createElement('span');
        reserves.className = 'acting-reserves';
        const shield = document.createElement('span');
        shield.className = 'acting-shield';
        info.append(title, shield, reserves);
        container.append(portrait, info);
    }
    if (portrait.dataset.source !== (player?.portrait || '') || portrait.dataset.name !== name) {
        portrait.dataset.source = player?.portrait || '';
        portrait.dataset.name = name;
        portrait.textContent = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
        if (player?.portrait) {
            const image = document.createElement('img');
            image.src = player.portrait;
            image.alt = '';
            image.onerror = () => image.remove();
            portrait.append(image);
        }
    }
    container.querySelector('.acting-name').textContent = 'Acting unit · ' + name;
    container.querySelector('.acting-reserves').textContent = stats;
    container.querySelector('.acting-shield').textContent = protection;
}

function drawBopMap(container, state, { selected, actor, highlight = () => '', onSelect, badge, overlay, supplyRadius = false } = {}) {
    const focusKey = container.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const { width, height } = state.size;
    container.style.setProperty('--columns', width);
    const markup = document.createDocumentFragment();
    const index = items => new Map(items.map(tile => [tileKey(tile), tile]));
    const factories = index(state.factories);
    const forts = index(state.forts);
    const loot = index(state.loot);
    const projected = Array.isArray(state.drops);
    const drops = projected ? state.drops.map(drop => ({ ...drop, status:bopPlanner.dropStatus(drop,state.round) }))
        : [state.council?.drop && { ...state.council.drop, status:'active' },
            state.council?.upcoming && { ...state.council.upcoming, status:'announced' }].filter(Boolean);
    const visibleDrops = drops.filter(drop => !drop.claimed && ['active','announced'].includes(drop.status));
    const dropMarkers = new Map(visibleDrops.map(drop => [tileKey(drop.tile),drop]));
    const players = new Map(state.players.filter(player => player.alive && player.position)
        .map(player => [tileKey(player.position), player]));
    const eliminated = new Map();
    const names = new Map(state.players.map(player => [player._id, player.name]));
    for (const player of state.players) if (!player.alive && player.position) {
        const key = tileKey(player.position);
        if (!eliminated.has(key)) eliminated.set(key, []);
        eliminated.get(key).push(player);
    }
    const blocked = new Set([...factories.keys(), ...players.keys(), ...forts.keys(), ...loot.keys(), ...dropMarkers.keys()]);
    const banners = new Map();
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
            const casualties = eliminated.get(key) || [];
            const stock = factory && actor && factory.owner === actor ? factory.stored : undefined;
            const drop = dropMarkers.get(key);
            const features = [
                factory && factoryName(factory.resource),
                drop && (projected ? 'Projected ' : '') + (drop.status === 'active' ? 'supply drop' : 'announced drop, arrives at R' + drop.arrival),
                forts.has(key) && 'fortification',
                loot.has(key) && 'loot',
                ...(casualties.length ? ['Eliminated: ' + casualties.map(unit => unit.name).join(', ')] : []),
                factory && (factory.operational ? factory.owner ? 'Owned by ' + (names.get(factory.owner) || 'participant') : 'Neutral' : 'Disabled'),
                stock > 0 && (stock >= state.settings?.storageCap ? 'Own stock full' : 'Own stock ready')
            ].filter(Boolean);
            const tile = document.createElement('button');
            tile.type = 'button';
            tile.className = ['tile', terrain, sameBopTile(selected, position) ? 'selected' : '', highlight(position)].join(' ');
            tile.dataset.key = key;
            tile.tabIndex = key === (focusKey || tileKey(selected || { x: 0, y: 0 })) ? 0 : -1;
            tile.title = [coordinateLabel(position), terrain, player?.name, ...features].filter(Boolean).join(' · ');
            tile.setAttribute('aria-label', tile.title);
            if (player) {
                tile.classList.add('unit-tile');
                if (player._id === actor || player.user_id) tile.classList.add('acting-unit');
                const hue = [...player._id].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 0);
                const portrait = document.createElement('span');
                portrait.className = 'unit-portrait';
                portrait.style.background = 'hsl(' + hue + ' 31% 35%)';
                portrait.textContent = player.name.trim().split(/\s+/).slice(0, 2).map(word => word[0] || '').join('').toUpperCase();
                if (player.portrait) {
                    const image = document.createElement('img');
                    image.src = player.portrait;
                    image.alt = '';
                    image.onerror = () => image.remove();
                    portrait.append(image);
                }
                const tag = document.createElement('span');
                tag.className = 'unit-name';
                tag.textContent = player.name;
                for (const side of [1, -1]) {
                    const candidate = tileKey({ x: x + side, y });
                    if (x + side >= 0 && x + side < width && !blocked.has(candidate) && !banners.has(candidate)) {
                        banners.set(candidate, key);
                        tag.classList.add(side === 1 ? 'name-right' : 'name-left');
                        break;
                    }
                }
                const estimate = badge?.(player);
                if (estimate) {
                    const chip = document.createElement('span');
                    chip.className = 'estimate-badge';
                    chip.textContent = estimate.text;
                    chip.title = estimate.label;
                    tag.append(chip);
                    tile.title += ' · ' + estimate.label;
                }
                tile.append(portrait, tag);
            }
            if (casualties.length) {
                const marker = document.createElement('span');
                marker.className = 'eliminated-marker' + (player || factory || loot.has(key) || forts.has(key) ? ' alongside' : '');
                marker.textContent = casualties.length > 1 ? '†' + casualties.length : '†';
                marker.setAttribute('aria-hidden', 'true');
                tile.append(marker);
            }
            if (factory) {
                tile.classList.add('industrial-tile');
                const building = document.createElement('span');
                building.className = 'tile-building';
                building.classList.toggle('inactive-factory', !factory.operational);
                building.classList.toggle('owned-factory', Boolean(factory.owner));
                building.classList.toggle('self-owned-factory', Boolean(actor && factory.owner === actor));
                building.setAttribute('aria-hidden', 'true');
                building.append(factorySymbol(factory.resource));
                tile.append(building);
            }
            const coverage = supplyRadius && visibleDrops.filter(item=>rangeRules.inRange(item.tile,position,1));
            if (coverage?.length) {
                const boundary = document.createElement('span');
                boundary.className = 'supply-radius ' + (coverage.some(item=>item.status==='active') ? 'active' : 'announced');
                boundary.setAttribute('aria-hidden','true');
                tile.append(boundary);
            }
            if (drop) {
                const marker = document.createElement('span');
                marker.className = 'supply-marker ' + drop.status;
                marker.setAttribute('aria-hidden','true');
                marker.textContent = drop.status === 'announced' ? 'R'+drop.arrival : '▣';
                tile.append(marker);
            }
            const markers = [forts.has(key) && '◇', loot.has(key) && '▣', stock > 0 && (stock >= state.settings?.storageCap ? '■' : '•')].filter(Boolean);
            if (markers.length) {
                const mark = document.createElement('small');
                mark.className = 'tile-features';
                mark.setAttribute('aria-hidden', 'true');
                mark.textContent = markers.length > 1 ? '+' + markers.length : markers[0];
                tile.append(mark);
            }
            tile.setAttribute('aria-label', tile.title);
            if (onSelect) tile.onclick = event => onSelect(position, event);
            markup.append(tile);
        }
    }
    if (overlay) markup.append(overlay);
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

function factorySymbol(resource) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.classList.add('factory-mark', resource);
    svg.setAttribute('aria-hidden', 'true');
    const shapes = resource === 'wood' ? [
        ['wall', 'M3 10 11 4 19 10V21H3Z'], ['roof', 'M1.5 10 11 2.5 20.5 10 19 11 11 5 3 11Z'],
        ['door', 'M6 13H15V21H6Z'], ['roof', 'M16 18a2 2 0 1 1 4 0 2 2 0 1 1-4 0 M19 20a2 2 0 1 1 4 0 2 2 0 1 1-4 0 M15 21a2 2 0 1 1 4 0 2 2 0 1 1-4 0']
    ] : [
        ['wall', 'M2 11 7 6V11l6-5v5h5v10H2Z'], ['roof', 'M2 11 7 6V11l6-5v5h5v2H2Z'],
        ['wall', 'M18 3H22V21H18Z'], ['roof', 'M17.5 3H22.5V5H17.5Z'], ['door', 'M8 15H13V21H8Z'],
        ['roof', 'M4 15H6V17H4Z M15 15H17V17H15Z']
    ];
    for (const [part, geometry] of shapes) {
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('class', 'building-' + part);
        path.setAttribute('d', geometry);
        svg.append(path);
    }
    return svg;
}

function centerBoardTile(board, point) {
    const square = board.querySelector('[data-key="' + tileKey(point) + '"]');
    if (!square) return;
    const viewport = board.parentElement;
    const bounds = square.getBoundingClientRect();
    const frame = viewport.getBoundingClientRect();
    viewport.scrollLeft += bounds.left + bounds.width / 2 - frame.left - frame.width / 2;
    viewport.scrollTop += bounds.top + bounds.height / 2 - frame.top - frame.height / 2;
    board.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    square.tabIndex = 0;
    square.focus({ preventScroll: true });
}

function participantDirectory(root, navigate) {
    const search = root.querySelector('input');
    const filter = root.querySelector('select');
    const list = root.querySelector('ul');
    let roster = [];
    let signature;
    function render() {
        const query = search.value.trim().toLocaleLowerCase();
        const entries = roster.filter(player => player.name.toLocaleLowerCase().includes(query)
            && (filter.value === 'all' || player.alive === (filter.value === 'alive')));
        const focused = list.contains(document.activeElement) ? document.activeElement.dataset.directory : null;
        const rows = entries.map(player => {
            const row = document.createElement('li');
            const portrait = document.createElement('span');
            portrait.className = 'directory-portrait';
            portrait.setAttribute('aria-hidden','true');
            portrait.textContent = player.name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
            if (player.portrait) {
                const image = document.createElement('img');
                image.alt = '';
                image.src = player.portrait;
                image.onerror = () => image.remove();
                portrait.append(image);
            }
            const details = document.createElement('span');
            details.textContent = player.name + ' · ' + (player.alive ? 'Surviving' : 'Eliminated')
                + ' · ' + (player.position ? coordinateLabel(player.position) : 'Location unavailable');
            row.append(portrait, details);
            for (const verb of ['Locate', 'Inspect']) {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = verb;
                button.setAttribute('aria-label', verb + ' ' + player.name);
                button.dataset.directory = player._id + verb;
                button.disabled = !player.position;
                button.onclick = () => navigate(player, verb === 'Inspect');
                row.append(button);
            }
            return row;
        });
        list.replaceChildren(...rows);
        root.querySelector('.directory-empty').hidden = Boolean(rows.length);
        if (focused) [...list.querySelectorAll('button')].find(button => button.dataset.directory === focused)?.focus();
    }
    search.addEventListener('input', render);
    filter.addEventListener('change', render);
    return players => {
        const visible = players.map(({ _id, name, alive, position, portrait }) => ({ _id, name, alive, position, portrait }));
        const next = JSON.stringify(visible);
        if (next === signature) return;
        signature = next;
        roster = visible;
        render();
    };
}

function boardControls(board, toolbar, size, locate, { readable = false } = {}) {
    if (!board || !toolbar) return;
    const viewport = board.parentElement;
    let tile = 32;
    let mode = readable ? 'readable' : 'fit';
    let lastLayout;
    let initialized = false;
    function boardOffset() {
        const bounds = viewport.getBoundingClientRect();
        const map = board.getBoundingClientRect();
        return { x: map.left - bounds.left - viewport.clientLeft, y: map.top - bounds.top - viewport.clientTop };
    }
    function visibleCenter() {
        const offset = boardOffset();
        return { x: (viewport.clientWidth / 2 - offset.x) / tile, y: (viewport.clientHeight / 2 - offset.y) / tile };
    }
    function center(point, behavior = 'instant') {
        const offset = boardOffset();
        viewport.scrollTo({ left: viewport.scrollLeft + offset.x + point.x * tile - viewport.clientWidth / 2,
            top: viewport.scrollTop + offset.y + point.y * tile - viewport.clientHeight / 2, behavior });
    }
    function actorCenter() {
        const actor = locate();
        return actor && { x: actor.x + 1.5, y: actor.y + 1.5 };
    }
    function layout(force = false, step = 0) {
        const width = viewport.clientWidth;
        if (!width || !board.childElementCount) return;
        const screen = window.visualViewport?.height || innerHeight;
        const { width: columns, height: rows } = size();
        const mobile = matchMedia('(max-width: 700px)').matches;
        const layoutKey = [width, innerWidth, screen, columns, rows].join(',');
        if (!force && lastLayout === layoutKey) return;
        lastLayout = layoutKey;
        const point = initialized ? visibleCenter() : null;
        const top = viewport.getBoundingClientRect().top;
        const remaining = Math.max(180, screen - Math.max(0, top) - 9);
        const height = mobile ? Math.floor(screen * .53) : mode === 'fit' || !readable ? remaining
            : Math.min(Math.floor(screen * .72), Math.max(340, remaining));
        viewport.style.maxHeight = height + 'px';
        const widthFit = Math.floor(width / (columns + 1));
        if (mode === 'manual') tile = Math.max(mobile || !readable ? 24 : 14, Math.min(72, tile + step));
        else if (mode === 'readable' && !mobile) {
            const preferred = Math.max(columns, rows) <= 10 ? 32 : innerWidth >= 1500 ? 44 : 40;
            tile = Math.max(24, Math.min(preferred, widthFit));
        } else {
            tile = Math.max(readable && !mobile ? 14 : 24, Math.min(52, widthFit, Math.floor(height / (rows + 1))));
        }
        board.style.setProperty('--tile', tile + 'px');
        if (point) center(point);
        if (!initialized) {
            const actor = actorCenter();
            const offset = boardOffset();
            if (actor && (offset.x + (actor.x - .5) * tile < 0 || offset.x + (actor.x + .5) * tile > viewport.clientWidth
                || offset.y + (actor.y - .5) * tile < 0 || offset.y + (actor.y + .5) * tile > viewport.clientHeight)) center(actor);
        }
        initialized = true;
        for (const toggle of toolbar.querySelectorAll('[data-board="fit"], [data-board="readable"]')) {
            toggle.setAttribute('aria-pressed', String(toggle.dataset.board === mode));
        }
    }
    const industry = document.createElement('button');
    industry.type = 'button';
    industry.textContent = 'Industry';
    industry.setAttribute('aria-label', 'Highlight industry on map');
    industry.setAttribute('aria-pressed', 'false');
    industry.onclick = () => industry.setAttribute('aria-pressed', String(board.classList.toggle('industry-highlight')));
    toolbar.append(industry);
    toolbar.addEventListener('click', event => {
        const operation = event.target.dataset.board;
        if (operation === 'fit' || operation === 'readable') {
            mode = operation;
            layout(true);
        }
        if (operation === 'more' || operation === 'less') {
            mode = 'manual';
            layout(true, operation === 'more' ? 4 : -4);
        }
        if (operation === 'locate') {
            const point = actorCenter();
            if (point) center(point, 'smooth');
        }
    });
    new ResizeObserver(() => layout()).observe(viewport.parentElement);
    window.addEventListener('resize', () => layout());
    window.visualViewport?.addEventListener('resize', () => layout());
    requestAnimationFrame(() => layout());
}

function manualRoutePointer(board, endpoint, append, feedback) {
    let drag;
    let suppress = false;
    const tileAt = event => {
        const tile = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-key]');
        if (!tile || !board.contains(tile)) return null;
        const [x, y] = tile.dataset.key.split(',').map(Number);
        return { x, y };
    };
    board.addEventListener('pointerdown', event => {
        suppress = false;
        const tile = tileAt(event);
        if (event.pointerType === 'touch' || event.button !== 0 || !sameBopTile(tile, endpoint())) return;
        drag = { id: event.pointerId, tile, x: event.clientX, y: event.clientY, started: false, stopped: false };
    });
    board.addEventListener('pointermove', event => {
        if (!drag || drag.id !== event.pointerId || drag.stopped || !event.buttons) return;
        if (!drag.started) {
            if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
            drag.started = suppress = true;
            board.setPointerCapture(event.pointerId);
        }
        const tile = tileAt(event);
        if (sameBopTile(tile, drag.tile)) return;
        if (!tile || Math.abs(tile.x - drag.tile.x) + Math.abs(tile.y - drag.tile.y) !== 1 || !append(tile)) {
            drag.stopped = true;
            feedback('Route stopped. Continue from its endpoint by selecting an adjacent tile.');
            return;
        }
        drag.tile = tile;
    });
    const stop = () => { drag = undefined; };
    board.addEventListener('pointerup', stop);
    board.addEventListener('pointercancel', stop);
    board.addEventListener('lostpointercapture', stop);
    board.addEventListener('click', event => {
        if (suppress && event.detail > 0) { event.stopImmediatePropagation(); suppress = false; }
    }, true);
}

function listManualRoute(container, preview, options) {
    const items = (preview?.path || []).map((step, index) => {
        const row = document.createElement('li');
        const price = preview.costs[index];
        row.textContent = coordinateLabel(step) + ' · ' + price.ap + ' AP'
            + (price.wood ? ' + ' + price.wood + ' wood' : '')
            + (preview.unaffordable === index ? ' · first unaffordable step' : '');
        if (price.terrain === 'R') {
            const label = document.createElement('label');
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = Boolean(step.buildBridge);
            checkbox.onchange = () => options.bridge(index, checkbox.checked);
            label.append(checkbox, ' Build bridge');
            row.append(' ', label);
        }
        if (index < preview.path.length - 1) {
            const trim = document.createElement('button');
            trim.type = 'button';
            trim.textContent = 'Trim through step ' + (index + 1);
            trim.onclick = () => options.trim(index + 1);
            row.append(' ', trim);
        }
        return row;
    });
    container.replaceChildren(...items);
}
