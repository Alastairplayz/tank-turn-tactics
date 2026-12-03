(() => {
    const element = id => document.getElementById(id);
    const { id, state, publicView } = JSON.parse(element('admin-data').textContent);
    const map = { ...publicView, forts: state.forts, loot: state.loot, factories: state.map.factories };
    const endpoint = '/admin/games/' + id;
    let selected = { x: 0, y: 0 };
    let busy = false;
    const reasonInput = element('admin-reason');

    function draw() {
        drawBopMap(element('admin-map'), map, { selected, onSelect: tile => { selected = tile; draw(); } });
        const factory = state.map.factories.find(item => sameBopTile(item, selected));
        const fort = state.forts.find(item => sameBopTile(item, selected));
        const loot = state.loot.find(item => sameBopTile(item, selected));
        const owner = state.players.find(player => player.id === factory?.owner);
        element('admin-tile').textContent = [coordinateLabel(selected), bopTerrain[state.map.terrainRows[selected.y][selected.x]],
            factory && factory.resource + ' · ' + (factory.operational ? owner?.name || 'Neutral' : 'Disabled') + ' · stock ' + factory.stored,
            fort && 'Fortification ' + fort.durability, loot && 'Loot ' + loot.wood + ' wood, ' + loot.metal + ' metal'
        ].filter(Boolean).join(' · ');
    }

    const rows = state.players.map(player => [
        player.name, player.hp > 0 ? 'Alive' : player.position ? 'Defeated' : 'Lobby',
        player.position ? coordinateLabel(player.position) : '—', player.hp, player.ap, player.wood, player.metal,
        player.range + (player.position && state.map.terrainRows[player.position.y][player.position.x] === 'M'
            ? state.settings.mountainBonus : 0)
    ]);
    createTable(element('admin-players'), ['Name', 'State', 'Tile', 'HP', 'AP', 'Wood', 'Metal', 'Range'], rows);
    draw();

    function buildRequest(action) {
        const reason = reasonInput.value.trim();
        if (!reason && action !== 'start') throw new Error('Enter a reason.');
        const input = { action, reason, revision: state.revision };
        if (action === 'settings') {
            input.settings = {};
            for (const field of document.querySelectorAll('[data-setting]:enabled')) {
                if (field.value !== field.defaultValue) input.settings[field.dataset.setting] = field.valueAsNumber;
            }
        }
        if (action === 'adjust' || action === 'jury' || action === 'correction') input.target = element('admin-target').value;
        if (action === 'adjust' || action === 'jury') {
            input.resource = element('admin-resource').value;
            input.amount = element('admin-amount').valueAsNumber;
        }
        if (action === 'correction') {
            Object.assign(input, {
                tile: selected, kind: element('correction-kind').value, present: element('correction-present').checked,
                operational: element('correction-present').checked, owner: element('factory-owner').value || null,
                stored: element('factory-stock').valueAsNumber, publish: element('correction-publish').checked
            });
        }
        if (action === 'map') input.map = JSON.parse(element('replacement-map').value);
        return input;
    }

    async function submit(action) {
        if (busy) return;
        const status = element('admin-status');
        try {
            const input = buildRequest(action);
            if (!window.confirm('Confirm ' + action + ' for this game?')) return;
            input.confirm = true;
            busy = true;
            const gameUrl = '/game/' + id;
            const url = action === 'start' ? gameUrl + '/start' : action === 'delete' ? gameUrl : endpoint + '/control';
            const method = action === 'start' ? 'PATCH' : action === 'delete' ? 'DELETE' : 'POST';
            const response = await sessionRequest(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
            if (!response.ok) {
                status.textContent = (await response.text()) + (response.status === 409 ? ' Reload the dashboard for the current state.' : '');
                return;
            }
            if (action === 'delete') window.location.assign('/admin');
            else window.location.reload();
        } catch (error) {
            status.textContent = error.message;
        } finally {
            busy = false;
        }
    }

    document.querySelectorAll('[data-admin]').forEach(button => { button.onclick = () => submit(button.dataset.admin); });
})();
