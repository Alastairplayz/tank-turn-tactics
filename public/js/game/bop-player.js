(() => {
    const element = id => document.getElementById(id);
    let game = JSON.parse(element('bop-data').textContent);
    let selected = ownPlayer().position || { x: 0, y: 0 };
    let path = [];
    let busy = false;
    let pollBusy = false;
    const mode = element('bop-mode');
    const primary = element('primary-action');
    const amountInput = element('action-amount');
    const resourceInput = element('action-resource');
    const build = element('build-cross');
    const { inRange } = rangeRules;
    const { stepCost } = bopRules;
    const same = sameBopTile;
    const label = { ap: 'AP', wood: 'wood', metal: 'metal' };
    const endpoint = '/game/' + game._id;

    function ownPlayer() {
        return game.players.find(player => player.user_id === game.user_id);
    }

    function otherAt(tile) {
        return game.players.find(player => !player.user_id && player.alive && same(player.position, tile));
    }

    function terrainAt(tile) {
        return game.terrainRows[tile.y][tile.x];
    }

    function stateReason() {
        if (busy) return 'Waiting for the server.';
        if (game.status === 'paused') return 'The game is paused.';
        if (game.status === 'finished') return 'The game is finished.';
        if (!ownPlayer().alive) return 'Defeated participants can view the map.';
        return '';
    }

    function affordability(cost, self = ownPlayer()) {
        const resource = Object.keys(cost).find(key => !Number.isSafeInteger(cost[key]) || self[key] < cost[key]);
        return resource ? 'Insufficient ' + label[resource] + '.' : '';
    }

    function formatCost(cost) {
        const parts = Object.keys(cost).filter(key => cost[key] > 0).map(key => cost[key] + ' ' + label[key]);
        return parts.length ? parts.join(' + ') : 'Free';
    }

    function projectedPath(candidate = path) {
        let origin = ownPlayer().position;
        const cost = { ap: 0, wood: 0 };
        const bridges = new Set();
        for (const tile of candidate) {
            if (Math.abs(origin.x - tile.x) + Math.abs(origin.y - tile.y) !== 1) {
                return { cost, reason: 'Choose orthogonally adjacent steps.' };
            }
            if (otherAt(tile)) return { cost, reason: 'A living participant occupies that tile.' };
            const terrain = bridges.has(tileKey(tile)) ? 'B' : terrainAt(tile);
            const price = stepCost(game.settings, terrain, tile.buildBridge);
            if (!price) return { cost, reason: 'A bridge can only be built when entering river.' };
            cost.ap += price.ap;
            cost.wood += price.wood;
            if (tile.buildBridge) bridges.add(tileKey(tile));
            origin = tile;
        }
        return { cost, reason: affordability(cost), bridges };
    }

    function nextStep(tile, movement) {
        const terrain = movement.bridges?.has(tileKey(tile)) ? 'B' : terrainAt(tile);
        return { ...tile, buildBridge: build.checked && terrain === 'R' };
    }

    function visibleCost(name, cost) {
        return name + ' · ' + formatCost(cost);
    }

    function currentPlan() {
        const self = ownPlayer();
        if (mode.value === 'move') {
            const movement = projectedPath();
            return { action: 'move', path, title: 'Move', cost: movement.cost,
                reason: movement.reason || (path.length ? '' : 'Select adjacent tiles to build a path.') };
        }
        const amount = Number(amountInput.value);
        const attack = mode.value === 'attack';
        const target = otherAt(selected);
        const resource = resourceInput.value;
        const range = attack ? self.effectiveRange : game.settings.transferRange;
        const cost = attack ? { ap: amount * game.settings.attackCost } : { [resource]: amount };
        let reason = '';
        if (!target) reason = 'Select another living participant.';
        else if (!inRange(self.position, selected, range)) reason = 'Target is out of range.';
        else if (!Number.isSafeInteger(amount) || amount < 1) reason = 'Enter a positive whole number.';
        return { action: attack ? 'attack' : 'transfer', title: attack ? 'Attack' : 'Transfer',
            target: target?._id, resource, amount, cost, reason: reason || affordability(cost) };
    }

    function selectTile(tile) {
        selected = tile;
        if (mode.value === 'move' && !stateReason()) {
            const step = nextStep(tile, projectedPath());
            const preview = projectedPath([...path, step]);
            if (!preview.reason) {
                path.push(step);
                element('action-status').textContent = '';
            } else {
                element('action-status').textContent = preview.reason;
            }
        }
        render();
    }

    const withPrice = (action, title, cost, reason, target) => ({ action, title, cost, reason, target });

    function secondaryPlans() {
        const self = ownPlayer();
        const settings = game.settings;
        const here = self.position;
        const factory = game.factories.find(site => same(site, selected));
        const fort = game.forts.some(site => same(site, here));
        const loot = game.loot.some(site => same(site, here));
        const hereTerrain = here ? terrainAt(here) : '';
        const onTile = same(here, selected);
        const near = here && inRange(here, selected, 1);
        return [
            withPrice('upgrade', 'Upgrade range', { ap: settings.upgradeCost },
                self.range >= settings.maxRange ? 'Permanent range is at its cap.' : ''),
            withPrice('heal', 'Restore 1 HP', { ap: settings.healAp, metal: settings.healMetal },
                self.hp >= settings.maxHp ? 'HP is at its cap.' : ''),
            withPrice('buildFort', 'Build fortification', { wood: settings.fortWood, ap: settings.fortAp },
                fort || !['.', 'F', 'M'].includes(hereTerrain) ? 'Stand on unfortified land.' : ''),
            withPrice('demolishFort', 'Demolish fortification', { ap: settings.fortDemolishAp },
                fort ? '' : 'Stand on a fortification.'),
            withPrice('demolishBridge', 'Demolish bridge', { ap: settings.demolishBridgeAp },
                near && terrainAt(selected) === 'B' && !otherAt(selected) ? '' : 'Select an unoccupied bridge on or adjacent to your tile.', selected),
            withPrice('collectFactory', 'Collect factory stock', {},
                near && factory?.owner === self._id && factory.stored > 0 ? '' : 'Select an owned factory with stock within one tile.', selected),
            withPrice('demolishFactory', 'Demolish factory', { ap: settings.demolishFactoryAp },
                onTile && factory?.operational ? '' : 'Select the operational factory under your unit.', selected),
            withPrice('rebuildFactory', 'Rebuild factory', { wood: settings.rebuildFactoryWood, metal: settings.rebuildFactoryMetal, ap: settings.rebuildFactoryAp },
                onTile && factory && !factory.operational ? '' : 'Select the disabled factory under your unit.', selected),
            withPrice('collectLoot', 'Collect loot', {}, loot ? '' : 'Stand on a loot cache.')
        ];
    }

    async function send(plan) {
        if (stateReason() || plan.reason || affordability(plan.cost)) return;
        if (!window.confirm(visibleCost(plan.title, plan.cost) + '. Confirm?')) return;
        const { action, target, amount, resource, path: requestedPath } = plan;
        busy = true;
        element('action-status').textContent = 'Submitting…';
        render();
        try {
            const response = await sessionRequest(endpoint + '/action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, target, amount, resource, path: requestedPath, revision: game.revision })
            });
            if (!response.ok) {
                element('action-status').textContent = await response.text();
                await refresh();
                return;
            }
            game = await response.json();
            if (action === 'move') {
                selected = ownPlayer().position;
                path = [];
            }
            element('action-status').textContent = plan.title + ' completed.';
        } catch (error) {
            element('action-status').textContent = 'The request could not be confirmed. Refreshing game state.';
            await refresh();
        } finally {
            busy = false;
            render();
        }
    }

    function drawActions() {
        const reason = stateReason();
        const canPlay = ownPlayer().alive && game.status === 'active';
        element('action-options').hidden = !canPlay;
        const moving = mode.value === 'move';
        const transferring = mode.value === 'transfer';
        const self = ownPlayer();
        element('mode-hint').textContent = reason || (moving ? 'Select highlighted tiles one step at a time.'
            : mode.value === 'attack' ? 'Attack radius: ' + self.effectiveRange : 'Transfer radius: ' + game.settings.transferRange);
        if (!canPlay) return;
        element('bridge-option').hidden = !moving;
        element('amount-option').hidden = moving;
        element('resource-option').hidden = !transferring;
        element('clear-path').hidden = !moving;
        const plan = currentPlan();
        const disabled = reason || plan.reason;
        primary.textContent = visibleCost(plan.title, plan.cost);
        primary.disabled = Boolean(disabled);
        primary.onclick = () => send(plan);
        element('primary-reason').textContent = disabled;

        const buttons = secondaryPlans().map(plan => {
            const row = document.createElement('div');
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = visibleCost(plan.title, plan.cost);
            const disabled = reason || plan.reason || affordability(plan.cost);
            button.disabled = Boolean(disabled);
            button.onclick = () => send(plan);
            row.append(button);
            if (disabled) {
                const hint = document.createElement('small');
                hint.textContent = disabled;
                row.append(hint);
            }
            return row;
        });
        element('tile-actions').replaceChildren(...buttons);
    }

    function displayState() {
        const self = ownPlayer();
        const winner = game.players.find(player => player._id === game.winner);
        const deadline = game.nextRoundAt ? ' · Next round ' + new Date(game.nextRoundAt).toLocaleString() : '';
        const description = game.status === 'finished' ? (winner ? winner.name + ' won' : 'Finished') : game.status;
        element('round-status').textContent = 'Round ' + game.roundNumber + ' · ' + description + deadline;
        document.querySelector('.participant-count').textContent = game.players.length + ' participants';
        element('your-stats').textContent = [
            self.name, 'HP ' + self.hp + '/' + game.settings.maxHp, 'AP ' + self.ap,
            'Wood ' + self.wood, 'Metal ' + self.metal, 'Range ' + self.effectiveRange + ' (base ' + self.range + ')'
        ].join(' · ');
        const factory = game.factories.find(site => same(site, selected));
        const fort = game.forts.find(site => same(site, selected));
        const cache = game.loot.find(site => same(site, selected));
        const owner = game.players.find(player => player._id === factory?.owner);
        const features = [
            factory && (factory.resource + ' factory · ' + (factory.operational ? owner?.name || 'Neutral' : 'Disabled')
                + (factory.stored === undefined ? '' : ' · Stock ' + factory.stored)),
            fort && 'Fortification',
            cache && (cache.wood === undefined ? 'Loot cache' : 'Loot ' + cache.wood + ' wood, ' + cache.metal + ' metal')
        ].filter(Boolean);
        element('tile-details').textContent = [coordinateLabel(selected), bopTerrain[terrainAt(selected)], ...features].join(' · ');
        const enemy = otherAt(selected);
        element('opponent-stats').textContent = enemy ? enemy.name + ' · HP — · AP — · Range — · Wood — · Metal —' : '';
        const names = new Map(game.players.map(player => [player._id, player.name]));
        const formatRules = change => Object.entries(change).map(([name, value]) => name + ' ' + value).join(', ');
        element('public-log').replaceChildren(...game.publicLog.slice().reverse().map(event => {
            const line = document.createElement('p');
            const actor = names.get(event.actor);
            const target = names.get(event.target);
            const texts = {
                move: actor + ' moved to ' + (event.tile && coordinateLabel(event.tile)),
                attack: actor + ' attacked ' + target + (event.defeated ? ' and eliminated them' : ''),
                transfer: actor + ' transferred reserves to ' + target,
                demolishBridge: actor + ' demolished a bridge',
                demolishFactory: actor + ' demolished a factory',
                rebuildFactory: actor + ' rebuilt a factory',
                settings: event.changes && 'Rules updated: ' + formatRules(event.changes)
                    + (Object.keys(event.nextBoundary).length ? ' · Next round: ' + formatRules(event.nextBoundary) : ''),
                jury: target + ' received a jury award of ' + event.amount + ' AP',
                correction: 'An administrator published a correction notice',
                map: 'The lobby map was replaced',
                pause: 'The game was paused', resume: 'The game resumed'
            };
            line.textContent = 'Round ' + event.round + ' · ' + (texts[event.action] || event.action);
            return line;
        }));
    }

    function render() {
        const self = ownPlayer();
        const movement = projectedPath();
        const visited = new Set(path.map(tileKey));
        const last = path.at(-1) || self.position;
        drawBopMap(element('bop-map'), game, {
            selected, onSelect: selectTile,
            highlight: tile => {
                if (!self.alive || game.status !== 'active') return '';
                if (mode.value === 'move') {
                    if (visited.has(tileKey(tile))) return 'path';
                    if (movement.reason || otherAt(tile) || Math.abs(last.x - tile.x) + Math.abs(last.y - tile.y) !== 1) return '';
                    const step = nextStep(tile, movement);
                    const terrain = movement.bridges?.has(tileKey(tile)) ? 'B' : terrainAt(tile);
                    const cost = stepCost(game.settings, terrain, step.buildBridge);
                    return affordability({ ap: movement.cost.ap + cost.ap, wood: movement.cost.wood + cost.wood }) ? '' : 'move';
                }
                if (same(self.position, tile)) return '';
                const attack = mode.value === 'attack';
                return inRange(self.position, tile, attack ? self.effectiveRange : game.settings.transferRange) ? mode.value : '';
            }
        });
        displayState();
        drawActions();
    }

    async function refresh() {
        if (pollBusy) return;
        pollBusy = true;
        try {
            const response = await fetch(endpoint);
            if (!response.ok) return;
            const latest = await response.json();
            if (latest.revision <= game.revision) return;
            const previousPosition = ownPlayer().position;
            game = latest;
            if (!same(previousPosition, ownPlayer().position) || game.status !== 'active') path = [];
            render();
        } catch (error) {
            // Keep the last confirmed state visible until the next poll.
        } finally {
            pollBusy = false;
        }
    }

    mode.onchange = () => { path = []; render(); };
    build.onchange = render;
    amountInput.oninput = drawActions;
    resourceInput.onchange = drawActions;
    element('clear-path').onclick = () => { path = []; render(); };
    render();
    setInterval(() => { if (!busy) refresh(); }, 3000);
})();
