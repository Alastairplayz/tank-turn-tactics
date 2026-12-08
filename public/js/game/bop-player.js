(() => {
    const e = id => document.getElementById(id);
    const section = e('live-workspace');
    const board = e('bop-map');
    let game = JSON.parse(e('bop-data').textContent);
    let clockAnchor = performance.now();
    let authoritativeTime = game.serverNow ?? Date.now();
    function syncClock(data) {
        if (data.serverNow === undefined) return;
        clockAnchor = performance.now();
        authoritativeTime = data.serverNow;
    }
    const controller = game.controller === true;
    let actorId = game.players.find(player => player.user_id === game.user_id && player.alive)?._id
        || game.players.find(player => player.alive)?._id;
    const self = () => controller ? game.players.find(player => player._id === actorId) || game.players[0]
        : game.players.find(player => player.user_id === game.user_id);
    const endpoint = '/game/' + game._id + (controller ? '/sandbox' : '');
    const rules = () => game.effectiveSettings || game.settings;
    const world = () => game.effectiveSettings ? { ...game, settings:rules() } : game;
    const { inRange } = rangeRules;
    const { same } = bopPath;
    let selected = self().position || { x: 0, y: 0 };
    let mode = 'inspect';
    let targetId = null;
    let steps = [];
    let savedMove;
    let queueDraft = null;
    let sequenceDraft;
    const eligibleMode = value => ['move','attack'].includes(value);
    const canQueue = () => !controller && game.status === 'active' && self().alive
        && (game.daily ? !game.daily.open : Boolean(game.session && !game.session.open));
    const projectedOrigin = () => sequenceDraft?.orders.findLast(item=>item.action==='move')?.path.at(-1) || self().position;
    const moveOrigin = () => queueDraft === null ? self().position : projectedOrigin();
    const routeWorld = () => {
        if (queueDraft === null) return world();
        const terrainRows = [...game.terrainRows];
        for (const item of sequenceDraft?.orders || []) for (const step of item.path || []) if (step.buildBridge) {
            const row = terrainRows[step.y];
            terrainRows[step.y] = row.slice(0,step.x)+'B'+row.slice(step.x+1);
        }
        return { ...world(), terrainRows, players:[] };
    };
    let queued = null;
    let requested = false;
    let busy = false;
    let unknownOrder;
    let fetching = false;
    let updateSandbox;
    const amount = id => e(id).value === '' ? NaN : e(id).valueAsNumber;
    const terrain = tile => game.terrainRows[tile.y][tile.x];
    const occupant = (tile = selected) => game.players.find(player => player.alive && same(tile, player.position));
    const lockedTarget = () => game.players.find(player => player._id === targetId && player.alive && player.position);
    const targetModes = ['attack', 'transferBundle'];
    const councilElement = section.querySelector('[data-live-pane="council"]');
    const politics = politicalWorkspace({councilPanel:councilElement,victoryPanel:section.querySelector('[data-live-pane="victory"]'),
        getGame:()=>game,getActor:self,endpoint,controller,refresh:()=>refresh(true)});
    let juror = false;
    let currentPane = 'orders';
    const inbox = commandInbox(() => game,self,controller,(position,pane='council',politicalSection) => {
        if (section.hidden) e('planning-toggle')?.click();
        if (position) locatePosition(position,true);
        else {
            showTab(pane);
            if (politicalSection) politics.openSection(politicalSection);
            if (pane === 'victory') section.querySelector('[data-live-pane="victory"]').scrollIntoView({block:'start'});
        }
    },politics);
    let dismissedOutcome;
    const hasDraft = () => steps.length > 0 || queued !== null || targetModes.includes(mode);
    const siteAt = (tile = selected) => game.factories.find(site => same(tile, site));
    const write = (id, text) => { e(id).textContent = text; };

    function affordability(cost) {
        const field = Object.keys(cost).find(key => !Number.isSafeInteger(cost[key]) || self()[key] < cost[key]);
        return field ? 'Insufficient ' + field.toUpperCase() + '.' : '';
    }
    function stateReason() {
        if (busy) return 'Waiting for the server.';
        if (game.status !== 'active') return 'Game is ' + game.status + '.';
        if (game.daily && !game.daily.open) return 'Military orders are closed. Planning and politics remain available.';
        if (game.clockMode === 'session' && !game.session?.open) return 'Play is closed until the next session. Planning remains available.';
        if (!self().alive) return 'Defeated participants can inspect and plan.';
        return '';
    }
    function price(cost) {
        return Object.entries(cost).filter(([, value]) => value > 0)
            .map(([key, value]) => value + ' ' + key.toUpperCase()).join(' + ') || 'Free';
    }

    function previewRange(origin) {
        if (queueDraft === null) return self().effectiveRange;
        const mountain = routeWorld().terrainRows[origin.y][origin.x]==='M' ? game.settings.mountainBonus : 0;
        return bopRules.effectiveAttackRange(self().range+mountain,game.council?.active);
    }

    function order() {
        if (queued) return queued;
        if (!self().position || !requested) return null;
        if (mode === 'move') {
            if (!steps.length) return null;
            const trace = bopPath.trace(routeWorld(), moveOrigin(), steps, queueDraft === null ? self() : {});
            return trace.error ? { cost: {}, reason: 'Step ' + (trace.index + 1) + ': ' + trace.error }
                : { action: mode, title: 'Move to ' + coordinateLabel(steps.at(-1)), path: steps, trace,
                    steps: steps.map((step, i) => ({ ...step, cost: trace.costs[i] })), cost: { ap: trace.ap, wood: trace.wood } };
        }
        if (!targetModes.includes(mode)) return null;
        const target = lockedTarget();
        if (!target || target._id === self()._id) return { cost: {}, reason: 'Select another living participant.' };
        const attack = mode === 'attack';
        const title = (attack ? 'Attack ' : 'Give to ') + target.name;
        const origin = moveOrigin();
        const range = previewRange(origin);
        const args = { action: mode, title, target: target._id, cost: {} };
        const beyondReach = !inRange(origin,target.position,range);
        if (attack) {
            const quantity = amount('action-amount');
            const cost = quantity * game.settings.attackCost;
            const damage = quantity * game.settings.attackDamage;
            const validAmount = Number.isSafeInteger(quantity) && quantity>0 && Number.isSafeInteger(cost) && Number.isSafeInteger(damage);
            const blocker = bopRules.shotBlocker(game.players.filter(player=>player._id!==self()._id), origin, target.position);
            const issue = !validAmount ? ['Invalid amount', 'Enter a supported positive whole attack amount.'] : beyondReach ? ['Out of range', 'Target is out of range (' + range + ' tiles).']
                : blocker ? ['Blocked', 'Line of fire blocked by ' + blocker.name + '.']
                : [];
            return { ...args, amount: quantity, cost: validAmount ? { ap: cost } : {}, damage: validAmount ? damage : undefined,
                issue: issue[0], reason: issue[1] };
        }
        if (beyondReach) return { ...args, reason:'Recipient is outside Give reach ('+range+' tiles).' };
        const embargo = game.council?.active?.bill==='embargo';
        const amounts = bopRules.bundleAmounts(Object.fromEntries(['ap','wood','metal'].map(field =>
            [field,embargo && field!=='ap' ? 0 : amount('live-send-'+field)])));
        if (game.council?.active?.bill === 'embargo' && (amounts?.wood || amounts?.metal)) {
            return { ...args, reason:'The materials embargo allows AP-only transfers.' };
        }
        return amounts ? { ...args, amounts, cost: amounts } : { ...args, reason: 'Enter at least one positive whole transfer amount.' };
    }

    function secondary() {
        const player = self();
        const settings = rules();
        const site = siteAt();
        const on = same(player.position, selected);
        const ownFort = game.forts.some(fort => same(fort, player.position));
        const results = on ? [
            ['upgrade', 'Upgrade range', { ap: bopRules.upgradePrice(settings, player.range) },
                player.range >= settings.maxRange ? 'Range cap reached.' : ''],
            ['heal', 'Restore 1 HP', { ap: settings.healAp, metal: settings.healMetal },
                player.hp >= settings.maxHp ? 'HP cap reached.' : '']
        ] : [];
        if (on && ['.', 'F', 'M'].includes(terrain(selected))) {
            results.push(ownFort ? ['demolishFort', 'Demolish fortification', { ap: settings.fortDemolishAp }, '']
                : ['buildFort', 'Build fortification', { wood: settings.fortWood, ap: settings.fortAp }, '']);
        }
        if (terrain(selected) === 'B' && player.position && inRange(player.position, selected, 1)) {
            results.push(['demolishBridge', 'Demolish bridge', { ap: settings.demolishBridgeAp },
                occupant()?._id && occupant()._id !== player._id ? 'Another unit occupies this bridge.' : '']);
        }
        if (site?.operational && (revisedIndustry() ? site.owner === null : site.owner === player._id)) {
            results.push(['collectFactory', revisedIndustry() ? 'Collect neutral material' : 'Collect factory stock', {}, collectionReason(site)]);
        }
        if (on && site) results.push(site.operational ? ['demolishFactory', 'Demolish factory', { ap: settings.demolishFactoryAp }, '']
            : ['rebuildFactory', 'Rebuild factory', { ap: settings.rebuildFactoryAp, wood: settings.rebuildFactoryWood,
                metal: settings.rebuildFactoryMetal }, '']);
        const dropActions = selectedDrops().map(drop=>({
            action:'collectDrop',title:'Collect supply drop at '+coordinateLabel(drop.tile),
            drop:drop.id,cost:{},reason:dropReason(drop)
        }));
        if (on && game.loot.some(cache => same(cache, selected))) results.push(['collectLoot', 'Collect loot', {}, '']);
        return [...dropActions,...results.map(([action,title,cost,reason])=>({action,title,cost,reason,
            target:['demolishBridge','collectFactory','demolishFactory','rebuildFactory'].includes(action) ? selected : undefined}))];
    }

    function selectedDrops() {
        return bopPlanner.publicDrops(game).filter(drop=>inRange(selected,drop.tile,1));
    }

    function dropReason(drop) {
        const status = bopPlanner.dropStatus(drop,game.roundNumber);
        if (status==='announced') return 'Arrives at R'+drop.arrival+'.';
        if (status==='claimed') return 'Already collected.';
        if (status==='expired') return 'Expired.';
        if (!self().position || !inRange(self().position,drop.tile,1)) return 'Move within one tile of the supply drop.';
        return stateReason();
    }

    function describeDrop(drop) {
        const origin = self().position;
        const distance = origin ? ' · Distance ' + Number(Math.hypot(origin.x-drop.tile.x,origin.y-drop.tile.y).toFixed(2)) : '';
        return 'Supply drop at ' + coordinateLabel(drop.tile) + ' · ' + price(drop.reward)
            + ' · Arrives R' + drop.arrival + ', expires at opening of R' + drop.expires
            + distance + ' · ' + (dropReason(drop) || 'Available to collect');
    }

    function locatePosition(position, inspect) {
        if (section.hidden) { write('notifications-status', 'Return to Live to locate this tile.'); return; }
        if (juror) { selected = position; draw(); centerBoardTile(board,selected); return; }
        if (busy) return;
        selected = position;
        if (inspect) showTab('orders');
        if (inspect && matchMedia('(max-width: 850px)').matches) e('live-orders-anchor').classList.add('live-mobile-review');
        draw();
        centerBoardTile(board, selected);
    }

    const updateDirectory = participantDirectory(e('live-directory'), (player, inspect) => locatePosition(player.position, inspect));

    function showTab(value) {
        if (juror || value === 'victory') value = 'council';
        currentPane=value;
        section.querySelectorAll('[data-live-pane]').forEach(pane => {
            pane.hidden = pane.dataset.livePane !== value && !(value === 'council' && politics.canShowVictory() && pane.dataset.livePane === 'victory');
        });
        section.querySelectorAll('[data-live-tab]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.liveTab === value)));
        if (value === 'council' || value === 'victory') syncPolitics();
        if (value === 'intelligence') bopIntelligence.refresh();
    }
    function appendStep(tile) {
        if (busy || !self().position || (!canQueue() && (stateReason() || queueDraft !== null))) return false;
        if (canQueue() && queueDraft === null && !steps.length) beginQueueDraft();
        if (queueDraft !== null && steps.length >= 128) { write('action-status','A queued route can have up to 128 steps.'); return false; }
        const before = bopPath.trace(routeWorld(), moveOrigin(), steps);
        if (before.error) { write('action-status', 'The board changed. Trim or clear the invalid route.'); return false; }
        const built = steps.some(step => step.buildBridge && same(step, tile));
        const candidate = { ...tile, buildBridge: !built && routeWorld().terrainRows[tile.y][tile.x] === 'R' && e('build-cross').checked };
        const trace = bopPath.trace(routeWorld(), moveOrigin(), [...steps, candidate]);
        if (trace.error) { write('action-status', trace.error); return false; }
        steps.push(candidate);
        selected = tile;
        requested = true;
        queued = null;
        write('action-status', '');
        draw();
        return true;
    }
    function clearOrder() {
        mode = 'inspect';
        queueDraft = null;
        requested = false;
        queued = null;
        steps = [];
        targetId = null;
    }

    function selectActor(id) {
        if (!controller || busy || id === actorId) return false;
        const actor = game.players.find(player => player._id === id && (player.alive || player.fictional));
        if (!actor || !confirmActorSwitch(hasDraft())) return false;
        actorId = id;
        clearOrder();
        selected = actor.position || selected;
        e('live-orders-anchor').classList.remove('live-mobile-review', 'live-mobile-target');
        return true;
    }

    function select(tile) {
        if (busy) return;
        if (juror) { selected = tile; draw(); return; }
        const player = occupant(tile);
        if (controller && player && canSelectMapActor(mode, hasDraft()) && selectActor(player._id)) {
            draw();
            return;
        }
        if (mode === 'move') {
            if (!steps.length && same(tile, moveOrigin())) return;
            appendStep(tile);
            return;
        }
        selected = tile;
        if (targetModes.includes(mode) && !targetId && player && player._id !== self()._id) {
            targetId = player._id;
            if (matchMedia('(max-width: 850px)').matches) {
                showTab('orders');
                e('live-orders-anchor').classList.add('live-mobile-review', 'live-mobile-target');
                e('live-map-tools').scrollIntoView({ block: 'start' });
            }
        }
        requested = true;
        write('action-status', '');
        draw();
    }

    function setMode(value) {
        if (busy || juror || (value === mode && value !== 'inspect')) return;
        if (value !== 'inspect' && stateReason() && !(eligibleMode(value) && canQueue())) return;
        clearOrder();
        write('live-mobile-result', '');
        mode = value === 'upgrade' ? 'inspect' : value;
        if (eligibleMode(mode) && canQueue()) beginQueueDraft();
        e('live-orders-anchor').classList.remove('live-mobile-review', 'live-mobile-target');
        if (value === 'upgrade') {
            selected = self().position || selected;
            queued = secondary().find(item => item.action === 'upgrade');
            if (matchMedia('(max-width: 850px)').matches) {
                showTab('orders');
                e('live-orders-anchor').classList.add('live-mobile-review', 'live-mobile-target');
            }
        }
        if (targetModes.includes(mode)) {
            const target = occupant();
            targetId = target?._id !== self()._id ? target?._id || null : null;
            requested = true;
        }
        write('action-status', '');
        draw();
    }
    function choosePieces() {
        e('bridge-option').hidden = mode !== 'move';
        e('amount-option').hidden = mode !== 'attack';
        e('live-bundle').hidden = mode !== 'transferBundle';
        section.querySelectorAll('[data-live-mode]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.liveMode === mode));
            button.disabled = Boolean(stateReason() && !(canQueue() && !busy && eligibleMode(button.dataset.liveMode)));
        });
    }
    const revisedIndustry = () => game.economyVersion === bopRules.INDUSTRY_VERSION;
    const nextOwnedRate = () => {
        return rules().production;
    };
    const allowance = site => bopRules.allowance(game.industry, game.roundNumber, game.settings, site, self()._id);
    function factoryInfo() {
        const site = siteAt();
        if (!site) return '';
        const owner = game.players.find(p => p._id === site.owner)?.name || 'Neutral';
        if (revisedIndustry()) {
            const type = factoryName(site.resource);
            if (!site.operational) return type + ' · Disabled';
            if (!site.owner) return type + ' · Neutral · Radius ' + bopRules.collectionRange(rules())
                + ' · Personal allowance ' + allowance(site) + ' remaining · ' + (collectionReason(site) || stateReason() || 'Available now');
            return type + ' · ' + owner + (site.owner === self()._id ? ' · Current rate +' + nextOwnedRate() + ' per round · ' + nextProduction() : '');
        }
        return factoryName(site.resource) + ' · ' + (site.operational ? owner : 'Disabled')
            + (site.operational && site.owner ? ' · Production ' + rules().production + ' per round' : '')
            + (site.stored === undefined ? '' : ' · Factory stock ' + site.stored + '/' + game.settings.storageCap)
            + (site.owner === self()._id ? ' · ' + (collectionReason(site) || 'Collect for free') : '')
            + (site.operational && site.owner ? ' · ' + (game.nextRoundAt
                ? 'Next production ' + new Date(game.nextRoundAt).toLocaleString()
                : game.status === 'active' && game.clockMode === 'manual' ? 'Next manual round' : 'Production suspended') : '');
    }
    function details() {
        const player = self();
        const tile = occupant();
        const terrainCost = bopRules.stepCost(rules(), terrain(selected));
        const cache = game.loot.find(item => same(item,selected));
        const defeated = game.players.filter(player => !player.alive && same(selected, player.position)).map(player => player.name);
        const drops = selectedDrops().map(describeDrop);
        const info = [...drops,coordinateLabel(selected), bopTerrain[terrain(selected)], terrainCost.ap + ' AP to enter', tile?.name, factoryInfo(), defeated.length && 'Eliminated: ' + defeated.join(', '),
            game.forts.some(fort => same(fort, selected)) && 'Detected fortification',
            cache && (cache.wood === undefined ? 'Loot cache' : 'Loot · ' + cache.wood + ' wood, ' + cache.metal + ' metal')];
        write('tile-details', info.filter(Boolean).join(' · '));
        const targets = e('context-target-actions');
        targets.replaceChildren();
        if (tile && tile!==player && !hasDraft()) {
            for (const [kind,label] of [['attack','Attack'],['transferBundle','Give']]) {
                const button = document.createElement('button');
                button.type='button';
                const range = player.effectiveRange;
                const reason = stateReason() || (!inRange(player.position,tile.position,range) ? 'Out of range' : '');
                button.textContent = label + (reason ? ' · '+reason : '');
                if (kind === 'transferBundle') button.title = 'Give uses your effective attack reach and can pass intervening units.';
                button.disabled=Boolean(reason);
                button.onclick = ()=>setMode(kind);
                targets.append(button);
            }
        }
        const act = e('live-act-selected');
        if (act) {
            act.hidden = !tile || tile._id === player._id;
            act.disabled = busy;
            act.textContent = 'Act as ' + (tile?.name || '');
            act.onclick = () => { if (selectActor(tile._id)) draw(); };
        }
        write('opponent-stats', tile && tile !== player ? (controller
            ? 'HP ' + tile.hp + ' · AP ' + tile.ap + ' · Wood ' + tile.wood + ' · Metal ' + tile.metal + ' · Range ' + tile.range
            : 'Opponent reserves, HP and range unknown.') : '');
        write('live-mobile-selected', game.mode === 'sandbox' ? player.name + ' · AP ' + player.ap + ' · HP ' + player.hp
            : coordinateLabel(selected) + (tile ? ' · ' + tile.name : ''));
    }

    function nextProduction() {
        if (game.status !== 'active') return 'Production suspended';
        if (game.daily && !game.daily.openedAt) return 'First production at first opening';
        if (game.nextRoundAt) return 'Next production ' + new Date(game.nextRoundAt).toLocaleString();
        return game.clockMode === 'manual' ? 'Next manual round' : 'Next accruing session round';
    }

    function collectionReason(site) {
        if (!site.operational) return 'Disabled';
        if (revisedIndustry() && site.owner !== null) return 'Automatic delivery';
        const range = bopRules.collectionRange(rules());
        if (!self().position || !inRange(self().position, site, range)) return 'Outside collection radius of ' + range + ' tiles';
        if (revisedIndustry()) return allowance(site) ? '' : game.industry?.paid?.[tileKey(site)] === self()._id
            ? 'Already received this round’s owned payout' : 'Already collected this round';
        return site.stored ? '' : 'No stock ready';
    }

    function industry() {
        const owned = game.factories.filter(site => site.owner === self()._id);
        const list = e('industry-sites');
        const revised = revisedIndustry();
        const neutral = revised ? game.factories.filter(site => site.operational && site.owner === null && self().position
            && inRange(self().position, site, bopRules.collectionRange(rules()))) : [];
        if (revised) {
            const rate = nextOwnedRate();
            const totals = ['wood', 'metal'].map(field => (self().alive ? owned.filter(site => site.operational && site.resource === field).length * rate : 0) + ' ' + field);
            const eligible = ['wood','metal'].map(field=>neutral.filter(site=>site.resource===field && !collectionReason(site)
                && !stateReason()).reduce((sum,site)=>sum+allowance(site),0)+' '+field);
            write('industry-income','Owned income at current rate: '+totals.join(' · ')+' · '+nextProduction()
                +' · Neutral eligible now: '+eligible.join(' · '));
        }
        const collectNow = (action,target,title,drop) => submit({action,target,title,drop,cost:{}},true);
        const all = e('industry-all');
        all.disabled = Boolean(stateReason()) || !(revised ? neutral : owned).some(site => !collectionReason(site));
        all.onclick = () => collectNow('collectAllFactories', undefined, revised ? 'Collect all available neutral materials' : 'Collect all available stock');
        const rows = [...owned, ...neutral].map(site => {
            const row = document.createElement('li');
            const locate = document.createElement('button');
            locate.type = 'button';
            locate.textContent = 'Locate ' + coordinateLabel(site);
            locate.onclick = () => {
                locatePosition({x:site.x,y:site.y},true);
            };
            const collect = document.createElement('button');
            collect.type = 'button';
            const reason = collectionReason(site);
            collect.textContent = reason || 'Collect free';
            collect.disabled = Boolean(stateReason() || reason);
            collect.onclick = () => collectNow('collectFactory', { x: site.x, y: site.y }, 'Collect ' + coordinateLabel(site));
            const summary = revised ? (site.owner ? ' · Current rate +' + nextOwnedRate() + ' per round'
                : ' · Neutral · ' + allowance(site) + ' personal allowance left') : ' · Stock ' + site.stored + '/' + game.settings.storageCap;
            row.append(factorySymbol(site.resource), ' ' + site.resource + summary, locate);
            if (!revised || !site.owner) row.append(collect);
            return row;
        });
        list.replaceChildren(...rows);
        e('industry-empty').hidden = Boolean(rows.length);
        const supply = e('industry-drops');
        const drops = bopPlanner.publicDrops(game).filter(drop => !drop.claimed && game.roundNumber < drop.expires);
        const items = drops.map(drop => {
            const row = document.createElement('li');
            const locate = document.createElement('button');
            locate.type = 'button';
            locate.textContent = 'Inspect ' + coordinateLabel(drop.tile);
            locate.onclick = () => locatePosition(drop.tile,true);
            const collect = document.createElement('button');
            collect.type='button';
            collect.textContent='Collect drop';
            collect.disabled=Boolean(stateReason() || dropReason(drop));
            collect.onclick=()=>collectNow('collectDrop',undefined,'Collect supply drop',drop.id);
            row.append(describeDrop(drop) + ' ',locate,collect);
            return row;
        });
        supply.replaceChildren(...items);
        e('industry-drops-empty').hidden = Boolean(items.length);
    }

    function outcome() {
        const banner = e('game-outcome');
        const player = self();
        const survivors = game.players.filter(actor => actor.alive);
        const winner = survivors.find(actor => actor._id === game.winner);
        let title, marker;
        if (game.status === 'terminated') title = 'Terminated';
        else if (game.status === 'finished') title = game.winners?.includes(player._id) ? 'Collective victory' : controller ? 'Game completed' : winner?._id === player._id
            ? 'Victory' : !player.alive ? 'Defeat' : 'Game completed';
        else if (!controller && !player.alive && !juror) title = 'Defeat';
        if (title) marker = (game.epoch || 0) + ':' + game.status + ':' + title;
        banner.hidden = !title || dismissedOutcome === marker;
        if (banner.hidden) return;
        const duration = (game.termination?.at ?? game.finishedAt) - new Date(game.startedAt).getTime();
        write('outcome-title', title);
        write('outcome-detail', [game.termination?.reason, winner && 'Winner: ' + winner.name,
            game.winners && 'Collective victory: ' + game.winners.map(id => game.players.find(actor => actor._id === id)?.name).join(', '), 'Round ' + game.roundNumber,
            duration >= 0 && 'Duration ' + Math.floor(duration / 60000) + ' min',
            'Survivors: ' + (survivors.map(actor => actor.name).join(', ') || 'None'),
            game.status === 'active' && 'The game continues.'].filter(Boolean).join(' · '));
        e('outcome-review').onclick = () => { dismissedOutcome = marker; banner.hidden = true; };
    }

    function orders() {
        choosePieces();
        industry();
        const target = lockedTarget();
        const sender = self();
        const pair = target ? sender.name + ' → ' + target.name : sender.name + ' → Choose a target';
        write('live-mode-label', targetModes.includes(mode) ? (mode === 'attack' ? 'Attack · ' : 'Give · ') + pair
            : mode === 'move' ? 'Move · ' + sender.name : queued ? queued.title : 'Selection');
        write('live-transfer-pair', 'Available: AP ' + sender.ap + ' · Wood ' + sender.wood + ' · Metal ' + sender.metal);
        const change = e('live-change-target');
        change.hidden = !targetModes.includes(mode) || !targetId;
        change.disabled = busy;
        const embargo = game.council?.active?.bill==='embargo';
        e('give-restriction').hidden=!embargo;
        for (const input of e('action-options').querySelectorAll('input')) {
            input.disabled = busy || embargo && ['live-send-wood','live-send-metal'].includes(input.id);
        }
        const current = order();
        const queueing = eligibleMode(mode) && queueDraft !== null;
        const reason = queueing ? (busy ? 'Waiting for the server.' : !canQueue()
            ? 'Gameplay opened. Discard this draft and select a live action.' : sequenceDraft.orders.length>=2
            ? 'Both slots are full.' : mode==='attack' && current?.target && current?.issue!=='Invalid amount' ? '' : current?.reason)
            : stateReason() || current?.reason || (current ? affordability(current.cost) : '');
        const before = !queueing && current && Object.entries(current.cost).filter(([, cost]) => cost > 0)
            .map(([field, cost]) => field.toUpperCase() + ' ' + self()[field] + ' → ' + (self()[field] - cost)).join(' · ');
        let preview = '';
        if (current?.path) {
            const captures = [...new Set(current.path.map(tile => siteAt(tile)).filter(site => site?.operational && site.owner !== self()._id))];
            const builds = current.path.filter(tile => tile.buildBridge).length;
            preview = (captures.length ? ' · Captures ' + captures.map(coordinateLabel).join(', ') : '') + (builds ? ' · Builds ' + builds + ' bridge tiles' : '');
        }
        const next = game.daily?.opensAt ?? game.session?.opensAt;
        const credit = game.daily?.nextCreditAt;
        const estimate = 'AP ' + sender.ap + ' · Wood ' + sender.wood
            + (credit ? ' · Next AP credit ' + new Date(credit).toLocaleString() : '');
        write('mode-hint', canQueue() ? 'Prepare up to two Move or Attack orders for ' + (next ? new Date(next).toLocaleString() : 'the next opening')
            + '. Costs are estimates. No resources are reserved. Available now: ' + estimate
            : stateReason() || (mode === 'move' ? 'Select each adjacent tile, or drag from the route endpoint. Review before confirming.'
            : mode === 'attack' ? (target ? '' : 'Choose a target.')
            : mode === 'transferBundle' ? (target ? '' : 'Choose a recipient on the map. ') + 'Give reach: ' + sender.effectiveRange + ' tiles. Units do not block gifts.'
                : 'Select a tile or choose an order.'));
        const takeover = !queueing && !controller && (game.daily || game.session) && !reason
            ? 'Live orders clear any remaining queued orders.' : '';
        write('primary-reason', current ? [current.title, price(current.cost), before, reason || (queueing ? current.reason : ''), takeover]
            .filter(Boolean).join(' · ') + preview : reason);
        listManualRoute(e('live-bridge-steps'), current?.trace, {
            trim: length => { steps = steps.slice(0, length); selected = steps.at(-1) || self().position; draw(); },
            bridge: (index, build) => {
                steps[index] = { ...steps[index], buildBridge: build };
                if (build) steps = steps.map((step,i) => i > index && same(step, steps[index]) ? { ...step, buildBridge:false } : step);
                draw();
            }
        });

        e('clear-path').disabled = busy || (!current && mode === 'inspect');
        const commit = e('primary-action');
        commit.disabled = !current?.action || Boolean(reason);
        commit.textContent = queueing ? (mode==='attack' ? 'Queue attack' : 'Queue movement')
            : current?.title ? 'Confirm ' + current.title : 'Confirm order';
        commit.onclick = () => queueing ? stageOrder(current) : submit(current);
        displayQueue();
        const focusedAction = document.activeElement?.dataset.action;
        const actions = secondary().map(item => {
            const button = document.createElement('button');
            button.type = 'button';
            const disabled = stateReason() || item.reason || affordability(item.cost);
            button.textContent = item.title + ' · ' + price(item.cost) + (disabled ? ' · ' + disabled : '');
            button.disabled = Boolean(disabled);
            button.dataset.action = item.action;
            button.onclick = () => {
                if (['collectFactory','collectDrop'].includes(item.action)) submit(item,true);
                else { clearOrder(); queued=item; orders(); }
            };
            return button;
        });
        const destructive = actions.filter(button => button.dataset.action.startsWith('demolish'));
        e('live-destructive').hidden = !destructive.length;
        e('live-destructive-actions').replaceChildren(...destructive);
        e('tile-actions').replaceChildren(...actions.filter(button => !button.dataset.action.startsWith('demolish')));
        actions.find(button => button.dataset.action === focusedAction)?.focus({ preventScroll: true });
    }

    function displayHistory() {
        const names = new Map(game.players.map(player => [player._id, player.name]));
        const line = value => { const node = document.createElement('p'); node.textContent = value; return node; };
        e('public-log').replaceChildren(...game.publicLog.slice().reverse().map(event => {
            const actor = names.get(event.actor);
            const target = names.get(event.target);
            let value = actor ? actor + ' · ' + event.action + (target ? ' → ' + target : '') : event.action;
            if (event.action === 'settings') value = 'Rules changed · ' + Object.entries(event.changes).map(([key,v]) => key + ' ' + v).join(', ');
            if (event.action === 'jury') value = target + ' received a jury award of ' + event.amount + ' AP';
            if (event.action === 'forceRound') value = 'An observer advanced one round and restarted the deadline.';
            if (event.action === 'sandbox:reset') value = 'A controller restored the opening test setup.';
            if (event.action === 'sandbox:advance') value = 'A controller advanced the manual test clock.';
            if (event.action === 'sandbox:clock') value = 'A controller changed the test clock.';
            return line('R' + event.round + ' · ' + value);
        }));
        e('personal-log').replaceChildren(...(game.activity || []).slice().reverse().map(event => line('R' + event.round + ' · '
            + (event.direction || 'owned') + ' ' + event.action + (event.other ? ' · ' + names.get(event.other) : '')
            + (event.tile ? ' · ' + coordinateLabel(event.tile) : '')
            + (event.damageTaken !== undefined ? ' · ' + event.damageTaken + ' HP lost' : '')
            + (event.count !== undefined ? ' · ' + event.count + ' attack units' : '')
            + (event.amounts ? ' · ' + price(event.amounts) : event.cost ? ' · ' + event.cost + ' AP' : ''))));
    }

    function clock() {
        const now = authoritativeTime + performance.now() - clockAnchor;
        queueCountdown(now);
        const seconds = game.nextRoundAt ? Math.max(0, Math.ceil((game.nextRoundAt - now) / 1000)) : null;
        const winner = game.players.find(player => player._id === game.winner);
        const session = game.session;
        e('live-campaign-clock').hidden = !game.daily;
        if (e('host-timing-open')) e('host-timing-open').hidden = !game.daily || !['active','paused'].includes(game.status);
        if (game.daily) showCampaignClock(e('live-campaign-clock'),game.daily,now);
        const sessionLabel = session && game.status === 'active' ? (session.open ? 'Session open · Closes ' + new Date(session.closesAt).toLocaleString()
            : 'Session closed' + (session.opensAt ? ' · Opens ' + new Date(session.opensAt).toLocaleString() : ''))
            + ' · ' + Math.ceil(session.remainingMs / 60000) + ' active min to round' : '';
        write('round-status', 'R' + game.roundNumber + ' · ' + (winner ? winner.name + ' won' : game.status)
            + (game.clockMode === 'manual' ? ' · Manual clock' : sessionLabel ? ' · ' + sessionLabel : '') + ' · ' + game.players.filter(p => p.alive).length + '/' + game.players.length + ' living'
            + (seconds === null ? '' : ' · Next in ' + Math.floor(seconds / 3600) + 'h ' + Math.floor(seconds / 60) % 60 + 'm ' + seconds % 60 + 's'));
    }

    function draw() {
        const player = self();
        window.dispatchEvent(new CustomEvent('bop-council-revision',{detail:game.revision}));
        const nextJuror = !player.alive;
        const before = juror;
        juror = nextJuror;
        section.classList.toggle('council-juror', juror);
        for (const tab of section.querySelectorAll('[data-live-tab],#live-map-tools [aria-label="Highlight industry on map"]')) {
            tab.hidden = tab.dataset.liveTab==='intelligence' ? juror || !bopIntelligence.available(game)
                : juror && !['controls','council'].includes(tab.dataset.liveTab);
        }
        if (currentPane==='intelligence' && !bopIntelligence.available(game)) showTab('orders');
        e('juror-map-title').hidden = e('juror-jump').hidden = !juror;
        e('juror-tile').hidden = !juror;
        if (juror) {
            const unit = occupant();
            const factory = siteAt(selected);
            const descriptions = [coordinateLabel(selected), {'.':'Plains',F:'Forest',M:'Mountain',R:'River',B:'Bridge'}[terrain(selected)]];
            if (unit) descriptions.push(unit.name + ' · surviving participant');
            if (factory) descriptions.push(factoryName(factory.resource));
            for (const drop of selectedDrops()) descriptions.push('Supply drop · ' + price(drop.reward) + ' · Arrives R' + drop.arrival);
            write('juror-tile',descriptions.filter(Boolean).join(' · '));
        }
        if (juror !== before) {
            clearOrder();
            showTab(juror ? 'council' : 'orders');
        }
        syncPolitics();
        const lights = game.factories.filter(site => (e('live-factories').checked || same(site, selected))
            && (!revisedIndustry() || site.operational && !site.owner));
        if (targetId && !lockedTarget()) targetId = null;
        const plan = order();
        const target = lockedTarget();
        const actionOrigin = moveOrigin();
        const attackRange = mode==='attack' && actionOrigin ? previewRange(actionOrigin) : 0;
        const affordable = mode === 'move' && player.alive && queueDraft === null ? bopPath.affordable(world(), player.position, player) : new Set();
        const pending = plan?.steps && player.position ? {
            type: 'move', from: moveOrigin(), tile: plan.path.at(-1), steps: plan.steps, cost: plan.cost, round: game.roundNumber
        } : mode==='attack' && player.alive && player.position && target?.position && plan?.action==='attack' ? {
            type:'attack',from:moveOrigin(),tile:target.position,cost:plan.cost,damage:plan.damage,round:game.roundNumber,
            preview: true, invalid: queueDraft !== null ? plan.issue : game.status !== 'active' || game.daily && !game.daily.open
                || game.clockMode === 'session' && !game.session?.open ? 'Orders closed'
                : plan.issue || (affordability(plan.cost) ? 'Insufficient AP' : '')
        } : null;
        drawBopMap(board, juror ? { ...game, forts:[] } : game, {
            selected: lockedTarget()?.position || selected, actor: juror ? undefined : player._id, onSelect: select, supplyRadius:e('live-supply-radius').checked, overlay: pending ? bopArrows.draw({ ...game, round: game.roundNumber }, [], true, pending) : null,
            highlight: tile => {
                const classes = [];
                if (lights.some(site => inRange(site, tile, bopRules.collectionRange(rules())))) classes.push('collection');
                const factory = siteAt(tile);
                if (factory && player.alive && (revisedIndustry() ? !stateReason() && !collectionReason(factory)
                    : factory.owner === player._id && factory.stored > 0)) classes.push('collect-ready');
                if (player.alive && !same(player.position, tile)) {
                    if (mode === 'attack' && inRange(actionOrigin, tile, attackRange)) {
                        classes.push(bopRules.shotBlocker(game.players.filter(unit=>unit._id!==player._id), actionOrigin, tile) ? 'blocked' : 'attack');
                    }
                    if (mode === 'transferBundle' && inRange(player.position, tile, player.effectiveRange)) classes.push('transfer');
                    if (mode === 'move' && affordable.has(bopPath.key(tile))) classes.push('move');
                    if (mode === 'move' && plan?.path?.some(point => same(tile, point))) classes.push('path');
                    else if (savedMove?.queue?.orders.slice(savedMove.queue.index).some(item=>item.path?.some(point=>same(tile,point)))) classes.push('saved-premove-tile');
                }
                return classes.join(' ');
            }
        });
        clock();
        document.querySelector('.participant-count').textContent = game.players.length + ' participants';
        drawActingCard(e('your-stats'), player, 'HP ' + player.hp + '/' + game.settings.maxHp + ' · AP ' + player.ap + ' · Wood '
            + player.wood + ' · Metal ' + player.metal + ' · Range ' + player.range + ' base / ' + player.effectiveRange + ' effective',
            'Shield +' + (player.shield ?? 0) + ' · Effective HP ' + (player.hp + (player.shield ?? 0)));
        details();
        orders();
        displayHistory();
        updateDirectory(game.players);
        outcome();
        updateSandbox?.(false);
    }

    function publish() { document.dispatchEvent(new CustomEvent('bop-live', { detail: game })); }
    function syncPolitics(force = false) {
        const victory=section.querySelector('[data-live-pane="victory"]');
        const visible=()=>{victory.hidden=currentPane!=='council' || !politics.canShowVictory();};
        visible();
        politics.sync(force).then(()=>{visible();inbox.draw();});
        inbox.draw();
    }

    function syncStatus(message, synchronized = false) {
        const state = e('game-connection-status');
        if (state.textContent !== message) state.textContent = message;
        if (synchronized) {
            const now = new Date();
            const time = e('game-last-sync');
            time.dateTime = now.toISOString();
            time.textContent = now.toLocaleTimeString();
        }
    }

    async function refresh(force = false) {
        if (fetching) return;
        fetching = true;
        try {
            const response = await fetch(endpoint,{ signal:AbortSignal.timeout(8000) });
            if (!response.ok) {
                syncStatus(response.status === 401 || response.status === 403 ? 'Access interrupted' : 'Sync unavailable');
                return;
            }
            const latest = await response.json();
            syncStatus('Connected',true);
            if (latest.revision < game.revision) return;
            syncClock(latest);
            const owner = latest.players.find(player=>player.user_id && player.user_id===latest.user_id);
            if (!controller && owner?.portrait!==self().portrait) window.dispatchEvent(new Event('bop-self-portrait-refresh'));
            if (!force && latest.revision === game.revision) {
                if (latest.session) game.session = latest.session;
                if (latest.daily) { game.daily = latest.daily; game.nextRoundAt = latest.nextRoundAt; }
                game.notifications = latest.notifications;
                game.actorNotifications = latest.actorNotifications;
                game.council = latest.council;
                if (latest.players.some((player,index) => player.portrait !== game.players[index]?.portrait)) {
                    game.players = game.players.map((player,index) => ({ ...player, portrait:latest.players[index]?.portrait }));
                    publish();
                    if (!section.hidden) draw();
                    document.dispatchEvent(new Event('bop-portraits'));
                }
                syncPolitics(true);
                return true;
            }
            game = latest;
            syncPolitics(true);
            updateSandbox?.(false);
            publish();
            if (!section.hidden) draw();
            return true;
        } catch (error) { syncStatus(navigator.onLine ? 'Reconnecting…' : 'Offline'); }
        finally {
            fetching = false;
            if (!section.hidden && !controller && (game.daily || game.session)) refreshMove();
        }
    }

    let loadingMove = false;
    async function refreshMove() {
        if (loadingMove || controller || busy) return;
        loadingMove = true;
        try {
            const response = await fetch(endpoint + '/premove');
            if (!response.ok) return;
            const latest = await response.json();
            if (!savedMove || latest.version > savedMove.version) {
                savedMove = latest;
                if (!section.hidden && !busy) draw();
            }
        } catch (error) {
            // The authoritative board refresh continues independently.
        } finally { loadingMove = false; }
    }

    function beginQueueDraft() {
        sequenceDraft ||= {version:savedMove?.version ?? 0,orders:[]};
        queueDraft = sequenceDraft.version;
    }

    function stageOrder(current) {
        if (!canQueue() || !sequenceDraft || sequenceDraft.orders.length>=2) return;
        const {action,path,target,amount} = current;
        sequenceDraft.orders.push(action==='move' ? {action,path:[...path]} : {action,target,amount});
        clearOrder();
        draw();
    }

    function queueCountdown(now = authoritativeTime + performance.now() - clockAnchor) {
        const due = !sequenceDraft && savedMove?.queue?.dueAt;
        e('premove-countdown').hidden = !due;
        if (!due) return;
        const seconds = Math.ceil((due-now)/1000);
        write('premove-countdown',seconds>0 ? 'Next order eligible in '+seconds+' seconds' : 'Awaiting server resolution');
    }

    function displayQueue() {
        queueCountdown();
        const saved = savedMove?.queue;
        const draft = sequenceDraft;
        e('saved-premove').hidden = !saved && !draft;
        if (!saved && !draft) return;
        const next = game.daily?.opensAt ?? game.session?.opensAt;
        const due = saved?.dueAt;
        const stamp = at => new Date(at).toLocaleString();
        write('saved-premove-summary', draft ? 'Unsaved sequence · ' + draft.orders.length + '/2'
            : 'Saved queue · '+(due ? 'Next eligible '+stamp(due) : next ? 'First eligible '+stamp(next+60000) : 'First eligible 60 seconds after opening')
                +(canQueue() ? '' : ' · A successful live order clears remaining automation.'));
        let origin = self().position;
        const worldView = {...world(), players:[],terrainRows:[...game.terrainRows]};
        const rows = (draft?.orders || saved.orders).map((item,index)=>{
            const row = document.createElement('li');
            const from = draft ? origin : item.from;
            const complete = !draft && index<saved.index;
            const text = item.action==='move' ? 'Move to '+coordinateLabel(item.path.at(-1))
                : 'Attack '+(game.players.find(player=>player._id===item.target)?.name || 'unavailable target')+' × '+item.amount;
            const trace = item.path && bopPath.trace(worldView,from,item.path);
            const cost = item.action==='attack' ? price({ap:item.amount*game.settings.attackCost})
                : trace.error ? 'Route needs review' : price({ap:trace.ap,wood:trace.wood});
            const timing = draft || !due && !next ? ''
                : complete ? ' · executed' : ' · earliest '+stamp((due ?? next+60000)+120000*(index-saved.index));
            row.textContent = text+' · from '+coordinateLabel(from)+' · '+cost+timing;
            if (item.path) {
                origin = item.path.at(-1);
                for (const tile of item.path.filter(step=>step.buildBridge)) {
                    const line = worldView.terrainRows[tile.y];
                    worldView.terrainRows[tile.y] = line.slice(0,tile.x)+'B'+line.slice(tile.x+1);
                }
            }
            if (draft && canQueue()) {
                const remove = document.createElement('button');
                remove.type='button';
                remove.textContent='Remove order '+(index+1);
                remove.onclick=()=>{ draft.orders.splice(index,1); clearOrder(); draw(); };
                row.append(remove);
                if (index===1) {
                    const swap = document.createElement('button');
                    swap.type='button';
                    swap.textContent='Swap order';
                    swap.onclick=()=>{ draft.orders.reverse(); clearOrder(); draw(); };
                    row.append(swap);
                }
            }
            return row;
        });
        e('premove-slots').replaceChildren(...rows);
        e('save-premove').hidden = !draft;
        e('save-premove').disabled = busy || !canQueue() || !draft?.orders.length;
        e('edit-premove').hidden = !saved || Boolean(draft);
        e('edit-premove').disabled = busy || !canQueue();
        e('cancel-premove').textContent = draft ? 'Discard draft' : 'Cancel remaining';
        e('cancel-premove').disabled = busy;
    }

    async function saveMove(cancel=false) {
        if (busy || !cancel && (!canQueue() || !sequenceDraft?.orders.length)) return;
        const version = cancel ? savedMove?.version : sequenceDraft.version;
        busy = true;
        try {
            const response = await sessionRequest(endpoint + '/premove', {
                method: cancel ? 'DELETE' : 'PUT', headers: { 'Content-Type':'application/json' },
                body:JSON.stringify({ version, requestId:crypto.randomUUID(), ...(cancel ? {} : {orders:sequenceDraft.orders}) })
            });
            if (!response.ok) throw new Error(await response.text());
            savedMove = await response.json();
            sequenceDraft = undefined;
            clearOrder();
            write('action-status',cancel ? 'Remaining automation cancelled.' : 'Queue saved for the next opening.');
        } catch (error) {
            write('action-status', error.message + ' Check the saved queue before retrying.');
        } finally {
            busy = false;
            draw();
            await refreshMove();
            await refresh(true);
        }
    }

    e('edit-premove').onclick = () => {
        if (!canQueue() || !savedMove?.queue) return;
        sequenceDraft = { version:savedMove.version,
            orders:savedMove.queue.orders.map(({id,from,...order})=>order) };
        clearOrder();
        draw();
    };
    e('save-premove').onclick = () => saveMove();
    e('cancel-premove').onclick = () => {
        if (!sequenceDraft) return saveMove(true);
        sequenceDraft = undefined;
        clearOrder();
        draw();
    };

    async function submit(current, collection = false) {
        if (stateReason() || !current?.action || current.reason || affordability(current.cost)) return;
        if (savedMove?.queue && !window.confirm('A successful live order clears your remaining queued orders. Continue?')) return;
        const submittedActor = actorId;
        const orderId = crypto.randomUUID();
        const before = Object.fromEntries(['ap','wood','metal'].map(field=>[field,self()[field]]));
        busy = true;
        if (unknownOrder) {
            busy=false;
            write('action-status','Check the previous order receipt before sending another order.');
            return;
        }
        orders();
        updateSandbox?.(false);
        try {
            const { action, target, path, amount, amounts, drop } = current;
            const response = await sessionRequest(endpoint + '/action', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, target, path, amount, amounts, drop, orderId, revision: game.revision, ...(controller ? { actor: submittedActor } : {}) })
            });
            if (response.status>=500) throw new Error('Unknown order outcome');
            if (!response.ok) {
                write('action-status', (await response.text()) + ' Review the updated order and confirm again.');
                await refresh(true);
                return;
            }
            game = await response.json();
            syncClock(game);
            if (!collection) {
                selected=self().position || selected;
                e('live-orders-anchor').classList.remove('live-mobile-review','live-mobile-target');
                if (action==='transferBundle') for (const field of ['ap','wood','metal']) e('live-send-'+field).value=0;
                clearOrder();
            }
            const gain = collection && Object.fromEntries(Object.entries(before).map(([field,value])=>[field,self()[field]-value]));
            const result = current.title + ' completed' + (gain ? ' · '+price(gain) : '') + '.';
            write('live-mobile-result',result);
            write('action-status',result);
            publish();
        } catch (error) {
            unknownOrder={id:orderId,title:current.title,collection};
            e('check-order-result').hidden=false;
            write('action-status','The order result is unknown. Check its receipt before submitting another order.');
            await refresh(true);
        } finally {
            busy = false;
            if (!section.hidden) draw();
        }
    }

    e('check-order-result').onclick = async () => {
        if (!unknownOrder || busy) return;
        if (!await refresh(true)) {
            write('action-status','The live state could not be checked. Try the receipt check again.');
            return;
        }
        const receipt = game.recentOrders?.find(entry=>entry.id===unknownOrder.id);
        if (receipt && !unknownOrder.collection) clearOrder();
        write('action-status',receipt ? unknownOrder.title + ' completed at revision ' + receipt.revision + '.'
            : 'No receipt was found. Review the refreshed board and reserves before sending a new order.');
        unknownOrder=undefined;
        e('check-order-result').hidden=true;
        draw();
    };
    section.querySelectorAll('[data-live-tab]').forEach(button => { button.onclick = () => showTab(button.dataset.liveTab); });
    section.querySelectorAll('[data-live-mode]').forEach(button => { button.onclick = () => setMode(button.dataset.liveMode); });
    section.querySelectorAll('[data-live-jump]').forEach(button => { button.onclick = () => {
        const anchor = e('live-orders-anchor');
        if (button.dataset.liveJump === 'orders') {
            anchor.classList.remove('live-mobile-target');
            anchor.classList.toggle('live-mobile-review');
        } else {
            anchor.classList.remove('live-mobile-review', 'live-mobile-target');
            e('live-map-tools').scrollIntoView({ block: 'nearest' });
        }
    }; });
    section.querySelectorAll('[data-live-max]').forEach(button => { button.onclick = () => {
        const field = button.dataset.liveMax;
        e('live-send-' + field).value = self()[field];
        orders();
    }; });
    section.querySelectorAll('[data-live-ap]').forEach(button => { button.onclick = () => {
        if (busy) return;
        const sent = Math.max(0, amount('live-send-ap') || 0);
        e('live-send-ap').value = Math.min(self().ap, sent + Number(button.dataset.liveAp));
        orders();
    }; });
    e('live-change-target').onclick = () => {
        targetId = null;
        draw();
    };
    e('action-amount').oninput = draw;
    for (const id of ['live-send-ap', 'live-send-wood', 'live-send-metal']) e(id).oninput = orders;
    e('live-reset').onclick = () => { for (const field of ['ap','wood','metal']) e('live-send-' + field).value = 0; orders(); };
    e('live-undo-step').onclick = () => { steps.pop(); selected = steps.at(-1) || self().position || selected; draw(); };
    manualRoutePointer(board, () => mode === 'move' && (!stateReason() || canQueue() && !busy) ? steps.at(-1) || moveOrigin() : null,
        appendStep, message => write('action-status', message));
    e('clear-path').onclick = () => {
        setMode('inspect');
        e('live-orders-anchor').classList.remove('live-mobile-review', 'live-mobile-target');
    };
    e('live-factories').onchange = e('live-supply-radius').onchange = draw;
    section.addEventListener('keydown', event => {
        if (event.key === 'Escape') { e('clear-path').onclick(); return; }
        if (event.ctrlKey || event.altKey || event.metaKey || event.target.closest('input, textarea, select, [contenteditable]')) return;
        const hotkey = { i: 'inspect', m: 'move', a: 'attack', t: 'transferBundle' }[event.key.toLowerCase()];
        if (!juror && hotkey) setMode(hotkey);

    });
    e('live-wood-icon').prepend(factorySymbol('wood'));
    e('live-metal-icon').prepend(factorySymbol('metal'));
    e('planning-toggle')?.addEventListener('click', () => queueMicrotask(() => {
        if (!section.hidden) { draw(); refresh(); }
    }));
    for (const dialog of document.querySelectorAll('.command-drawer')) {
        dialog.querySelector('[data-close-drawer]').onclick = () => dialog.close();
    }
    e('juror-jump').onclick = () => politics.openSection('Jury');
    if (e('host-timing-open')) e('host-timing-open').onclick = () => {
        const dialog = e('host-timing');
        const panel = dialog.querySelector('[data-timing-endpoint]');
        if (panel.open) panel.dispatchEvent(new Event('toggle'));
        else panel.open = true;
        dialog.showModal();
    };
    if (e('host-timing')) e('host-timing').addEventListener('close', () => {
        e('host-timing').querySelector('[data-timing-endpoint]').open = false;
    });
    if (controller) {
        updateSandbox = sandboxControls({
            getGame:()=>game, getActor:self, getTile:()=>selected,
            isBusy: () => busy,
            choose: selectActor,
            changed:draw,
            describeBill:politics.describeBill,
            request:async (payload,kind)=>{
                if(busy)return;
                const feedback = message => {
                    write('action-status',message);
                    write('sandbox-command-status',message);
                };
                feedback('Applying test intervention…');
                busy = true;
                updateSandbox(false);
                try {
                    const response=await sessionRequest(endpoint+'/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
                    if (!response.ok) {
                        const conflict = response.status === 409;
                        feedback((await response.text()) + (conflict ? ' Review the current state and apply again.' : ''));
                        if (conflict) await refresh(true);
                        return conflict ? 'conflict' : 'error';
                    }
                    game = await response.json();
                    syncClock(game);
                    if (['reset','testFirstOpening','testRoster','position'].includes(kind)) {
                        clearOrder();
                        selected = self().position || selected;
                    }
                    if (['reset','testFirstOpening','settings','clock'].includes(kind)) updateSandbox(true);
                    const subject = game.players.find(player => player._id === payload.target);
                    if (kind==='quickTest' && payload.operation!=='law') {
                        const actor=game.players.find(player=>!player.alive);
                        if (actor && selectActor(actor._id)) showTab('council');
                    }
                    feedback(kind === 'testFirstOpening' ? 'Round zero is ready. Use Host timing to open the first session.'
                        : kind === 'reset' ? 'Opening restored · test epoch ' + game.epoch
                        : kind === 'grantAp' ? 'Granted ' + payload.amount + ' AP to ' + subject?.name + '.' : 'Test intervention recorded.');
                    publish();
                    return 'ok';
                } catch (error) {
                    feedback(error.message);
                    await refresh(true);
                    return 'error';
                } finally { busy = false; draw(); }
            }
        });
        updateSandbox(true);
    }

    const adminLink = e('game-administration-open');
    if (adminLink) {
        const drawer = e('game-administration-drawer');
        const frame = drawer.querySelector('iframe');
        adminLink.onclick = event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            frame.src = adminLink.href;
            drawer.showModal();
        };
        e('game-administration-close').onclick = () => drawer.close();
        drawer.onclose = () => { frame.removeAttribute('src');refresh(true); };
    }
    const recording = e('demo-recording');
    if (recording) recording.onclick = () => {
        const hidden = e('sandbox-console-open').hidden = !e('sandbox-console-open').hidden;
        const quick = document.querySelector('.sandbox-quick');
        if (quick) quick.hidden=hidden;
        recording.textContent = hidden ? 'Show test controls' : 'Hide test controls';
        recording.setAttribute('aria-pressed', String(hidden));
    };
    boardControls(board, e('live-map-tools'), () => game.size, () => self().position, { readable: true });
    window.addEventListener('bop-portrait-change', () => refresh());
    draw();
    publish();
    window.addEventListener('bop-council-refresh',() => refresh(true));
    window.addEventListener('offline',() => syncStatus('Offline'));
    window.addEventListener('online',() => { syncStatus('Reconnecting…'); refresh(); });
    document.addEventListener('visibilitychange',() => { if (!document.hidden) refresh(); });
    refresh();
    setInterval(() => { if (!busy) refresh(); }, 3000);
    setInterval(() => { if (!section.hidden) clock(); }, 1000);
})();
