(() => {
    const element = id => document.getElementById(id);
    const { id, state, publicView } = JSON.parse(element('admin-data').textContent);
    const map = { ...publicView, forts: state.forts, loot: state.loot, factories: state.map.factories };
    const endpoint = '/admin/games/' + id;
    let selected = { x: 0, y: 0 };
    let busy = false;
    let focusPlayer = null;
    let nameRevision = publicView.revision;
    const reasonInput = element('admin-reason');

    function draw() {
        drawBopMap(element('admin-map'), map, { selected,actor:focusPlayer,supplyRadius:element('admin-drop-radius').checked, onSelect: tile => {
            selected = tile;
            const player = state.players.find(item => item.hp > 0 && sameBopTile(item.position, tile));
            if (player) choose(player);
            else draw();
        } });
        const factory = state.map.factories.find(item => sameBopTile(item, selected));
        const fort = state.forts.find(item => sameBopTile(item, selected));
        const loot = state.loot.find(item => sameBopTile(item, selected));
        const owner = state.players.find(player => player.id === factory?.owner);
        element('admin-tile').textContent = [coordinateLabel(selected), bopTerrain[state.map.terrainRows[selected.y][selected.x]],
            factory && factory.resource + ' · ' + (factory.operational ? owner?.name || 'Neutral' : 'Disabled') + (state.economyVersion ? '' : ' · stock ' + factory.stored),
            fort && 'Fortification ' + fort.durability, loot && 'Loot ' + loot.wood + ' wood, ' + loot.metal + ' metal'
        ].filter(Boolean).join(' · ');
    }

    function reflect() {
        const player = state.players.find(item => item.id === element('admin-target')?.value);
        if (!player) return;
        const resource = element('admin-resource').value;
        const amount = element('admin-amount').valueAsNumber || 0;
        element('admin-before-after').textContent = player.name + ' · ' + resource.toUpperCase() + ' ' + player[resource]
            + ' → ' + (player[resource] + amount);
    }

    function choose(player) {
        focusPlayer = player.id;
        if (player.position) selected = player.position;
        if (player.hp > 0 && element('admin-target')) element('admin-target').value = player.id;
        draw();
        reflect();
    }

    function roster() {
        const filter = element('admin-filter').value.trim().toLocaleLowerCase();
        const sort = element('admin-sort').value;
        const people = state.players.filter(player => player.name.toLocaleLowerCase().includes(filter))
            .sort((a,b) => sort === 'name' ? a.name.localeCompare(b.name) : b[sort] - a[sort]);
        const rows = people.map(player => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = player.name;
            button.onclick = () => choose(player);
            const terrainRange = player.range + (player.position && state.map.terrainRows[player.position.y][player.position.x] === 'M'
                ? state.settings.mountainBonus : 0);
            const range = bopRules.effectiveAttackRange(terrainRange,state.council?.active);
            const shield = player.hp > 0 ? bopRules.shieldAt(state.forts, player.position) : 0;
            const display = map.players.find(item=>item._id===player.id);
            const nameCell = document.createElement('span');
            nameCell.append(button);
            if (display?.canModerateName) nameCell.append(campaignModeration.nameButton(()=>({
                id,name:publicView.name,status:state.status,actorId:player.id,displayName:player.name,revision:nameRevision
            }),()=>window.location.reload()));
            return [nameCell, player.hp > 0 ? 'Alive' : player.position ? 'Eliminated' : 'Lobby',
                player.position ? coordinateLabel(player.position) : '—', player.hp + '/' + state.settings.maxHp,
                shield, player.hp + shield, player.ap, player.wood, player.metal,
                player.range + ' / ' + range];
        });
        const target = element('admin-players');
        target.replaceChildren();
        createTable(target, ['Name', 'State', 'Tile', 'HP', 'Shield', 'Effective HP', 'AP', 'Wood', 'Metal', 'Base/effective'], rows);
    }
    element('admin-filter').oninput = element('admin-sort').onchange = roster;
    for (const id of ['admin-target', 'admin-resource', 'admin-amount']) if (element(id)) element(id).oninput = reflect;
    element('admin-drop-radius').onchange=draw;
    boardControls(element('admin-map'), element('admin-map-tools'), () => map.size, () => selected);
    roster();
    draw();
    const setupMap = element('setup-map');
    if (setupMap) {
        drawBopMap(setupMap,{...map,players:[]});
        element('setup-map-count').textContent = map.size.width+'×'+map.size.height+' · Current map';
    }
    reflect();

    async function savedPlans() {
        const panel = element('observer-plans');
        panel.textContent = 'Loading saved plans…';
        try {
            const response = await fetch(endpoint + '/plans');
            if (!response.ok) throw new Error(await response.text());
            const plans = await response.json();
            panel.replaceChildren(...plans.map(plan => {
                const row = document.createElement('p');
                const link = document.createElement('a');
                const download = document.createElement('a');
                link.href = endpoint + '/plans/' + plan.id;
                link.textContent = plan.owner + ' · ' + plan.name + ' · R' + plan.round + ' · ' + plan.steps + ' steps';
                download.href = link.href + '?format=json';
                download.textContent = 'Export JSON';
                row.append(link, download);
                return row;
            }));
            if (!plans.length) panel.textContent = 'No saved plans.';
        } catch (error) { panel.textContent = error.message; }
    }
    document.querySelectorAll('[data-observer-tab]').forEach(button => { button.onclick = () => {
        document.querySelectorAll('[data-observer-tab]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
        document.querySelectorAll('[data-observer-pane]').forEach(item => { item.hidden = item.dataset.observerPane !== button.dataset.observerTab; });
        if (button.dataset.observerTab === 'Plans') savedPlans();
    }; });

    function buildRequest(action) {
        const reason = reasonInput.value.trim();
        if (!reason && !['start','pause','resume'].includes(action)) throw new Error('Enter a reason.');
        const input = { action, reason, revision: state.revision };
        if (action === 'settings') {
            input.settings = {};
            input.immediate = element('admin-immediate').checked;
            for (const field of document.querySelectorAll('[data-rule]:enabled')) {
                const key=field.dataset.rule;
                if (key==='roundInterval' && element('setup-unit')) {
                    const unit=element('setup-unit').value;
                    const factor={minutes:1,hours:60,days:1440}[unit];
                    if(field.valueAsNumber*factor!==Number(field.defaultValue) || input.immediate && Object.hasOwn(state.pending,key)) {
                        input.duration={value:field.valueAsNumber,unit};
                    }
                } else if (field.value !== field.defaultValue || input.immediate && Object.hasOwn(state.pending,key)) {
                    input.settings[key] = field.valueAsNumber;
                }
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
        if (action==='restoreActor') {
            input.target=element('restore-target').value;
            input.tile=selected;
            input.values=Object.fromEntries(['hp','ap','wood','metal','range'].map(field=>[field,element('restore-'+field).valueAsNumber]));
            if (Object.values(input.values).some(value=>!Number.isSafeInteger(value) || value<0)) throw new Error('Enter whole reserves.');
        }
        return input;
    }

    async function submit(action) {
        if (busy) return;
        const status = element('admin-status');
        try {
            const input = buildRequest(action);
            const prompt = action==='restoreActor' ? 'Restore the selected participant at '+coordinateLabel(selected)+' with the displayed reserves?' : action === 'terminate' ? 'Terminate “' + publicView.name + '”? Its board and history will remain available.' : action === 'forceRound' ? 'Advance exactly one additional round and start a fresh timed deadline now?' : 'Confirm ' + action + ' for this game?';
            if (!['start','pause','resume'].includes(action) && !window.confirm(prompt)) return;
            input.confirm = true;
            if (['delete','terminate','reset'].includes(action)) {
                input.gameName = window.prompt('Enter the exact game name to confirm.');
                if (input.gameName !== publicView.name) throw new Error('Game name did not match.');
            }
            if (action === 'delete') input.administration = true;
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
    setInterval(async()=>{
        if (document.hidden || busy) return;
        try {
            const response=await fetch(endpoint+'/lobby-data');
            if (!response.ok) return;
            const latest=await response.json();
            if (latest.revision<nameRevision) return;
            const changed=latest.players.some((player,index)=>player.name!==map.players[index]?.name
                || player.portrait!==map.players[index]?.portrait || player.canModerateName!==map.players[index]?.canModerateName);
            nameRevision=latest.revision;
            if (!changed) return;
            map.players=latest.players;
            for (const player of state.players) {
                const label=latest.players.find(item=>item._id===player.id)?.name;
                if (label) player.name=label;
            }
            roster(); draw(); reflect();
        } catch { /* The next poll or page refresh can retry. */ }
    },3000);
})();
