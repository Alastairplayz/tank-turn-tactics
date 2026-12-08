(() => {
    const root = document.querySelector('#planning');
    const e = id => document.getElementById(id);
    const board = e('plan-map');
    const readonly = Boolean(e('saved-plan-data'));
    const engine = bopPlanner;
    const { fields, bounds, forecast } = bopEstimates;
    const { same, key } = bopPath;
    const effective = () => bopRules.effectiveSettings(view.settings,view.law);
    const trace = (state,from,path,reserves) => bopPath.trace({ ...state, settings:effective() },from,path,reserves);
    let live = e('bop-data') ? JSON.parse(e('bop-data').textContent) : null;
    const endpoint = live && '/game/' + live._id + (live.controller ? '/sandbox' : '') + '/plans';
    let plan;
    let latest;
    let view;
    let commands = [];
    let redo = [];
    let dirty = false;
    let working = false;
    let review = null;
    let actorId;
    let intelId;
    let selected;
    let mode = 'inspect';
    let tab = 'orders';
    let intelTab = 'reserves';
    let steps = [];
    let destination = null;
    let pending = null;
    let armed = false;
    let highlighted = null;
    let returnSelection = null;
    let previewPath;
    let branchSequence = 0;
    let branchId;
    const branches = new Map();
    const orderFields = ['plan-amount','plan-send-ap','plan-send-wood','plan-send-metal'];
    let savedPlans = [];
    let opened = false;
    let intelLoadError = '';
    let estimateTimer;
    const scenarioEdits = new Map();
    const intelDrafts = new Map();
    const intelErrors = new Map();
    const text = (id, value) => { e(id).textContent = value; };
    const actor = () => engine.find(view, actorId);
    const subject = () => engine.find(view, intelId);
    const target = () => view.players.find(player => player.alive && same(player.position, selected));
    const canEdit = () => Boolean(plan) && !readonly && live?.status !== 'terminated' && review === null && !working;
    const canPersist = player => !readonly && Boolean(plan) && bopIntelligence.available(live)
        && live.players.some(actor=>actor._id===player?._id && actor.alive);
    const intelligence = bopIntelligence.book(()=>live,target=>{
        if (plan && target===intelId && canPersist(subject())) {
            if (intelligence.entry(target).status==='Save failed') showIntel();
            else updateIntelStatus(subject());
        }
    });
    const asNumber = field => field.value === '' ? NaN : field.valueAsNumber;

    function describe(estimate, compact = false) {
        const range = bounds(estimate);
        if (!range) return compact ? '?' : 'Unknown'
            + (estimate.projected ? ' · Projected' : estimate.source === 'assumed' ? ' · Assumed' : '')
            + (estimate.knownDelta ? ' · known delta ' + estimate.knownDelta : '')
            + (estimate.round === undefined ? '' : ' · R' + estimate.round + ', checkpoint ' + estimate.checkpoint);
        const value = range[0] === range[1] ? String(range[0]) : range.join('–');
        if (compact) return value + (estimate.source === 'observed' ? '' : '?');
        return (range[0] === range[1] ? 'Exact ' : 'Interval ') + value + ' · '
            + (estimate.projected ? 'Projected from ' : '') + (estimate.source === 'observed' ? 'Observed' : 'Assumed')
            + (estimate.round === undefined ? '' : ' · R' + estimate.round + ', checkpoint ' + estimate.checkpoint);
    }

    function message(value = '') { text('plan-status', value); }
    const eventLabel = event => event.type==='importIntelligence' ? 'Imported Live intelligence' : event.type;

    function options(node, choices, selectedValue) {
        node.replaceChildren(...choices.map(([value, label]) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            return option;
        }));
        node.value = String(selectedValue);
    }

    const editingDrafts = id => {
        if (!intelDrafts.has(id)) intelDrafts.set(id, new Map());
        return intelDrafts.get(id);
    };
    const hasIntelDrafts = () => [...intelDrafts.values()].some(entries => entries.size);
    function drawBranches() {
        if (readonly) return;
        const toolbar = e('plan-branches');
        toolbar.replaceChildren(...[...branches].map(([id,snapshot])=>{
            const current = id===branchId;
            const name = current ? plan.name : snapshot.plan?.name;
            const label = name || defaultPlanName(id);
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label + ((current ? dirty : snapshot.dirty) ? ' *' : '');
            button.title = label;
            button.setAttribute('aria-pressed',String(current));
            button.disabled = working;
            button.onclick = ()=>openBranch(id);
            return button;
        }));
        const open = new Set([...branches].map(([id,snapshot])=>(id===branchId ? plan : snapshot.plan)?.id));
        for (const saved of savedPlans) {
            if (open.has(saved.id)) continue;
            const button=actionButton(saved.name,()=>openSaved(saved.id),working || branches.size>=20);
            button.setAttribute('aria-pressed','false');
            button.title=live.epoch && saved.epoch!==live.epoch ? 'Earlier test epoch' : saved.name;
            toolbar.append(button);
        }
        const add = document.createElement('button');
        add.type='button';
        add.textContent='+ New';
        add.id='plan-new';
        add.disabled=working || branches.size>=20 || live.status==='terminated';
        add.onclick=()=>newPlan('snapshot');
        toolbar.append(add);
    }
    const defaultPlanName = id => 'Plan '+(id<26 ? String.fromCharCode(65+id) : id+1);
    function nextPlanName() {
        const names=new Set([...savedPlans.map(item=>item.name),plan?.name,...[...branches.values()].map(entry=>entry.plan?.name)]);
        let index=branchSequence;
        while (names.has(defaultPlanName(index))) index++;
        return defaultPlanName(index);
    }

    function keepBranch() {
        if (branchId===undefined) return;
        branches.set(branchId,{plan,latest,view,commands,redo,dirty,review,actorId,intelId,selected,mode,tab,intelTab,steps,
            destination,pending,armed,highlighted,returnSelection,previewPath,edits:new Map(intelDrafts),errors:new Map(intelErrors),
            order:orderFields.map(id=>e(id).value),bridge:e('plan-bridge').checked,status:e('plan-status').textContent});
    }

    function openBranch(id) {
        if (working || branchId===id) return;
        flushEstimates();
        keepBranch();
        branchId=id;
        const snapshot=branches.get(id);
        ({plan,latest,view,commands,redo,dirty,review,actorId,intelId,selected,mode,tab,intelTab,steps,
            destination,pending,armed,highlighted,returnSelection,previewPath}=snapshot);
        intelDrafts.clear();
        intelErrors.clear();
        for (const [key,entry] of snapshot.edits) intelDrafts.set(key,entry);
        for (const [key,entry] of snapshot.errors) intelErrors.set(key,entry);
        orderFields.forEach((field,index)=>{ e(field).value=snapshot.order[index]; });
        e('plan-bridge').checked=snapshot.bridge;
        closeRename();
        e('plan-notes').value=plan.notes;
        message(snapshot.status);
        switchTab(tab);
        render(true);
    }

    function addBranch(input,changed) {
        flushEstimates();
        keepBranch();
        branchId=branchSequence++;
        branches.set(branchId,{});
        for (const id of orderFields) e(id).value=0;
        e('plan-bridge').checked=false;
        setPlan(input,changed);
    }

    function setPlan(input, changed = false) {
        intelDrafts.clear();
        intelErrors.clear();
        plan = input;
        commands = [...input.commands];
        latest = engine.replay(plan.baseline, commands);
        view = latest;
        redo = [];
        dirty = changed;
        review = null;
        actorId = view.players.find(player => player._id === view.self && player.alive)?._id
            || view.players.find(player => player.alive)?._id || view.self;
        intelId = actorId;
        mode = 'inspect';
        intelTab = 'reserves';
        selected = actor()?.position || { x: 0, y: 0 };
        pending = destination = null;
        armed = false;
        steps = [];
        returnSelection = null;
        highlighted = null;
        if (!readonly) closeRename();
        e('plan-notes').value = plan.notes;
        message();
        if (!readonly) {
            e('plan-empty').hidden=true;
            e('plan-board-layout').hidden=e('plan-dock').hidden=false;
            text('plan-management-status','');
        }
        switchTab('orders');
        render(true);
    }

    function roundWarning(entries,currentRound,planningRound) {
        const rounds=[...new Set(entries.flatMap(record=>Object.keys(record.values)
            .map(field=>record.fieldRounds?.[field] ?? record.round)))]
            .filter(round=>round!==currentRound || round!==planningRound).sort((a,b)=>a-b);
        if (!rounds.length) return '';
        return 'Estimates recorded in round '+rounds.join(', ')+' · Live round '+currentRound
            +(planningRound===currentRound ? '' : ' · scenario round '+planningRound)+'.';
    }

    async function create(stage) {
        if (working) return;
        flushEstimates();
        let records=[], warning='';
        if (stage==='snapshot' && bopIntelligence.available(live)) {
            working=true;
            try { await intelligence.settle(); ({records}=await intelligence.load()); intelLoadError=''; }
            catch (error) { intelLoadError=error.message; warning='Saved intelligence was unavailable. Import it later or create another snapshot.'; }
            finally { working=false; }
            if (!bopIntelligence.available(live)) records=[];
        }
        const baseline = engine.baseline(live,stage,live.controller ? (
            live.players.find(player=>player.fictional && player._id===e('sandbox-actor')?.value)
            || live.players.find(player=>player.fictional && player.alive) || live.players.find(player=>player.fictional))?._id : undefined,records);
        addBranch({ name: stage === 'opening' ? (live.opening ? 'Opening plan' : 'Starting stats on current positions') : nextPlanName(),
            notes: '', commands: [], baseline, parent: null }, true);
        message(warning || roundWarning(engine.intelligenceEntries(baseline,records,live),live.roundNumber,baseline.round));
    }

    function newPlan(stage) {
        if (readonly || working || live.status==='terminated' || branches.size>=20) return;
        create(stage);
    }

    async function importIntelligence() {
        if (!canEdit() || !bopIntelligence.available(live)) return;
        flushEstimates();
        working=true;
        let data;
        try { await intelligence.settle(); data=await intelligence.load(); intelLoadError=''; }
        catch (error) { message(error.message); return; }
        finally { working=false; render(true); }
        if (!bopIntelligence.available(live)) return;
        const entries=engine.intelligenceEntries(latest,data.records,live);
        if (!entries.length) { message('No saved estimates apply to participants in this scenario.'); return; }
        const warning=roundWarning(entries,data.round,latest.round);
        if (warning && !confirm(warning+' Import at the current scenario checkpoint?')) return;
        if (apply({type:'importIntelligence',entries})) {
            message('Intelligence imported at checkpoint '+latest.checkpoint+'. '+warning);
        }
    }

    function checkpoint() {
        return review === null ? commands.length : review;
    }

    function historyTo(index) {
        const latestRequested = index===commands.length;
        flushEstimates();
        if (latestRequested) index=commands.length;
        if (review === null && index !== commands.length) returnSelection = { selected, actorId, intelId, destination, pending, steps, armed };
        review = index === commands.length ? null : index;
        view = review === null ? latest : engine.replay(plan.baseline, commands.slice(0, index));
        if (review === null && returnSelection) {
            ({ selected, actorId, intelId, destination, pending, steps, armed } = returnSelection);
            returnSelection = null;
        }
        message();
        highlighted = null;
        render(true);
    }

    function sync(kind) {
        if (!canEdit()) return;
        flushEstimates();
        const source = kind === 'undo' ? commands : redo;
        const target = kind === 'undo' ? redo : commands;
        if (!source.length) return;
        target.push(source.pop());
        latest = view = engine.replay(plan.baseline, commands);
        dirty = true;
        text('plan-management-status','');
        pending = destination = null;
        armed = false;
        steps = [];
        highlighted = null;
        message(kind === 'undo' ? 'Undid one hypothetical command.' : 'Reapplied one hypothetical command.');
        render(true);
    }

    function apply(command, clear = false, renderAfter = true) {
        if (!canEdit()) { message('Historical checkpoints and observer reviews are read-only.'); return false; }
        if (command.type!=='estimates') flushEstimates();
        if (commands.length >= 500) { message('This plan has reached 500 commands. Start a fresh scenario or undo a command.'); return false; }
        const result = engine.run(latest, command);
        if (result.error) {
            message(result.error);
            return false;
        }
        if (result.state === latest) return true;
        commands.push(command);
        latest = view = result.state;
        redo = [];
        dirty = true;
        text('plan-management-status','');
        if (clear) {
            mode = 'inspect';
            pending = destination = null;
            armed = false;
            steps = [];
            e('plan-outcome').replaceChildren();
        }
        if (renderAfter) {
            message(clear ? 'Hypothetical order applied.' : 'Scenario updated.');
            render(true);
        }
        return true;
    }

    function beforeAfter(result) {
        if (!result.after) return [];
        return Object.entries(result.cost).filter(([, value]) => value).map(([field, value]) =>
            field.toUpperCase() + ' −' + value + ' → ' + describe(result.after[field], true));
    }

    function setMode(value) {
        flushEstimates();
        mode = value;
        pending = destination = null;
        armed = false;
        steps = [];
        if (value!=='inspect') switchTab('orders');
        message();
        render(false);
    }

    function chooseActor(id) {
        const next = engine.find(view, id);
        const draft = Boolean(steps.length || pending || ['attack', 'transferBundle'].includes(mode));
        if (!canEdit() || !next?.alive || id === actorId || !confirmActorSwitch(draft)) return;
        actorId = id;
        intelId = id;
        selected = next.position || selected;
        mode = 'inspect';
        pending = destination = null;
        armed = false;
        steps = [];
        message();
    }

    function appendStep(tile) {
        const active = actor();
        if (!canEdit() || !active?.alive || !active.position) return false;
        if (trace(view, active.position, steps).error) { message('Trim or clear the invalid route.'); return false; }
        const built = steps.some(step => step.buildBridge && same(step,tile));
        const point = { ...tile, buildBridge: !built && view.terrainRows[tile.y][tile.x] === 'R' && e('plan-bridge').checked };
        const preview = trace(view, active.position, [...steps, point]);
        if (preview.error) { message(preview.error); return false; }
        steps.push(point);
        destination = selected = tile;
        pending = null;
        message();
        render(false);
        return true;
    }

    function select(tile) {
        const occupant = view.players.find(player => player.alive && same(player.position,tile));
        const inspecting = mode==='inspect';
        const targeted = ['attack', 'transferBundle'].includes(mode) && canEdit();
        if (targeted && armed) return;
        if (occupant && canEdit() && canSelectMapActor(mode, Boolean(steps.length || pending))) {
            chooseActor(occupant._id);
        } else if (mode === 'move' && canEdit()) {
            appendStep(tile);
            return;
        } else {
            if (targeted && (!occupant || occupant._id === actorId)) return;
            selected = tile;
            armed = targeted;
        }
        if (occupant && inspecting) {
            intelId = occupant._id;
            switchTab('intel');
            if (matchMedia('(max-width: 850px)').matches) e('plan-orders-anchor').scrollIntoView({block:'start'});
        }
        e('plan-outcome').replaceChildren();
        render(true);
    }

    function getOrder() {
        const active = actor();
        if (!active?.alive || !active.position || !canEdit()) return null;
        if (pending) return pending;
        const start = { actor: actorId };
        if (mode === 'move' && steps.length) {
            const hi = field => bounds(active.stats[field])?.[1];
            previewPath = trace(view, active.position, steps, { ap: hi('ap'), wood: hi('wood') });
            if (!previewPath.error) return { type: 'move', ...start, path: [...steps] };
        }
        if (armed && mode === 'attack' && target() && target()._id !== actorId) {
            return { type: 'attack', ...start, target: target()._id, amount: asNumber(e('plan-amount')),
                ...(e('plan-outcome').value ? { outcome: e('plan-outcome').value } : {}) };
        }
        if (armed && mode === 'transferBundle' && target() && target()._id !== actorId) {
            return { type: 'transferBundle', reach: 'effective', ...start, target: target()._id,
                amounts: Object.fromEntries(['ap', 'wood', 'metal'].map(field => [field, asNumber(e('plan-send-' + field))])) };
        }
        return null;
    }

    function previewArrow(order, result) {
        if (!order || !['move', 'attack', 'transferBundle'].includes(order.type) || (order.type === 'transferBundle' && result?.error)) return null;
        const from = actor()?.position;
        if (!from) return null;
        const tile = order.path?.at(-1) || target()?.position;
        if (!tile) return null;
        return { type: order.type, from, tile, round: result?.forecast?.possible ?? view.round, cost: result?.cost || {},
            damage: Number.isSafeInteger(order.amount) ? order.amount * view.settings.attackDamage : 0,
            amounts: bopRules.bundleAmounts(order.amounts),
            steps: order.path?.map((step, i) => ({ ...step, cost: previewPath.costs[i] })) || [] };
    }

    function drawArrows(order, result) {
        if (!e('plan-show-arrows').checked) return null;
        const round = e('plan-arrow-round').value;
        const type = e('plan-arrow-type').value;
        const events = view.events.filter(event => (!round || event.round === Number(round)) && (!type || event.type === type));
        return bopArrows.draw(view, events, e('plan-combine-arrows').checked, previewArrow(order, result), highlighted);
    }

    const currentPlayer = player => {
        const member=live?.players.find(item=>item._id===player._id);
        return {...player,name:member?.name ?? player.name,portrait:member?.portrait};
    };

    function mapState() {
        return { ...view, forts: Object.entries(view.forts).filter(([, strength]) => strength > 0).map(([tile, durability]) => {
            const [x, y] = tile.split(',').map(Number);
            return { x, y, durability };
        }), players: view.players.map(currentPlayer) };
    }

    function drawBoard(order, result) {
        const active = actor();
        const origins = active?.alive && active.position;
        const reach = origins && engine.effectiveBounds(view, active);
        const possibleGive = mode === 'transferBundle' && origins && (reach || engine.effectiveBounds(view, {
            ...active, stats: { ...active.stats, range: { kind: 'interval', min: 1, max: view.settings.maxRange } }
        }));
        const factories = view.factories.filter(factory => (e('plan-all-factories').checked || same(selected, factory))
            && (!view.economyVersion || factory.operational && !factory.owner));
        drawBopMap(board, mapState(), {
            selected, actor: actorId, onSelect: select, supplyRadius:e('plan-supply-radius').checked,
            badge: player => ({
                text: e('plan-expanded').checked ? ['ap', 'wood', 'metal'].map(field => describe(player.stats[field], true)).join('/') : describe(player.stats.ap, true),
                label: fields.map(field => field.toUpperCase() + ' ' + describe(player.stats[field])).join('; ')
            }),
            overlay: drawArrows(order, result),
            highlight: tile => {
                const classes = [];
                if (factories.some(site => rangeRules.inRange(site, tile, bopRules.collectionRange(effective())))) classes.push('collection');
                if (view.annotations[key(tile)]) classes.push('annotation');
                if (view.annotations[key(tile)]?.kind === 'suspectedFort') classes.push('suspected');
                if (!origins || same(origins, tile)) return classes.join(' ');
                if (mode === 'move' && order?.path?.some(point => same(tile, point))) classes.push('path');
                if (mode === 'attack' && reach && rangeRules.inRange(origins, tile, reach[1])) {
                    classes.push(rangeRules.inRange(origins, tile, reach[0]) ? 'attack' : 'possible-attack');
                }
                if (possibleGive && rangeRules.inRange(origins, tile, possibleGive[1])) {
                    classes.push(reach && rangeRules.inRange(origins, tile, reach[0]) ? 'transfer' : 'possible-transfer');
                }
                return classes.join(' ');
            }
        });
    }

    function actionButton(label, fn, disabled = false) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.disabled = disabled;
        button.onclick = fn;
        return button;
    }

    function drawOrders(updateMap = false) {
        previewPath = null;
        const order = getOrder();
        const result = order && engine.run(view, order, true);
        const selectOutcome = e('plan-outcome');
        const outcome = selectOutcome.value;
        const outcomeChoices = result?.outcomes || [];
        options(selectOutcome, [['', 'Choose outcome'], ...outcomeChoices.map(item => [item.id, item.label])], outcome);
        if (selectOutcome.selectedIndex < 0) selectOutcome.selectedIndex = 0;
        e('plan-outcome-wrap').hidden = !outcomeChoices.length;
        const costs = Object.entries(result?.cost || {}).filter(([, amount]) => amount).map(([field, amount]) => amount + ' ' + field.toUpperCase());
        const classification = { guaranteed: 'Guaranteed within estimates', conditional: 'Conditional within estimates',
            unaffordable: 'Unaffordable within estimates', unknown: 'Unknown required estimate' }[result?.classification];
        const subtitle = result ? [classification, costs.length ? costs.join(' + ') : result.error ? '' : 'Free', ...beforeAfter(result), result.recipient && 'Recipient ' + result.recipient, result.error].filter(Boolean).join(' · ')
            : mode === 'move' && destination ? (previewPath?.error || 'Select each orthogonally adjacent tile.') : 'Select a destination, target or tile operation.';
        const capture = previewPath?.captures?.filter(site=>site.owner!==actor()?._id) || [];
        const give = mode === 'transferBundle' ? ' · Give uses estimated attack reach. Dotted outlines show possible reach.' : '';
        text('plan-cost', subtitle + give + (capture.length ? ' · Captures ' + capture.map(coordinateLabel).join(', ') : ''));
        text('plan-clear',mode==='move'?'Clear route':'Cancel order');
        const assumptions = (result?.assumptions || []).map(({ actor, field, previous, value }) => {
            const p = document.createElement('p');
            p.textContent = engine.find(view, actor).name + ' · ' + field.toUpperCase() + ' ' + describe(previous, true)
                + ' → assume ' + describe(value, true) + (result.after?.[field] && actor === actorId ? ' → after ' + describe(result.after[field], true) : '');
            return p;
        });
        e('plan-assumptions').replaceChildren(...assumptions);
        const button = e('plan-commit');
        button.textContent = result?.assumptions.length ? 'Simulate under this assumption' : 'Simulate';
        button.disabled = !canEdit() || !result || Boolean(result.error) || commands.length >= 500;
        button.onclick = () => order && apply({ ...order, confirm: true }, true);
        listManualRoute(e('plan-bridge-steps'), previewPath?.error ? null : previewPath, {
            trim: length => { steps = steps.slice(0, length); destination = steps.at(-1) || null; selected = destination || actor().position; drawOrders(true); },
            bridge: (index, build) => {
                steps[index] = { ...steps[index], buildBridge: build };
                if (build) steps = steps.map((step,i) => i > index && same(step, steps[index]) ? { ...step, buildBridge:false } : step);
                drawOrders(true);
            }
        });
        const buying = e('plan-forecast').checked && result && (result.forecast || (order?.type && result.classification !== 'blocked'
            && !result.error && result.cost.ap > 0 && forecast(actor().stats.ap, result.cost.ap, view.round, view.settings.apIncome, view.pending.apIncome)));
        text('plan-forecast-message', buying ? 'AP only · earliest possible ' + (buying.possible === null ? 'not reachable within forecast' : 'R' + buying.possible)
            + ' · earliest guaranteed ' + (buying.guaranteed === null ? 'not reachable within forecast' : 'R' + buying.guaranteed)
            : 'Advance the scenario separately. This never executes an order or moves an opponent.');
        e('plan-wait').hidden = !canEdit() || !buying || buying.possible === null || buying.possible <= view.round;
        e('plan-wait').onclick = () => {
            const start = view.round;
            if (!buying || buying.possible - start > 500 - commands.length) return;
            for (let i = start; i < buying.possible; i++) if (!apply({ type: 'advance' }, false, false)) break;
            message('Advanced scenario time. Recheck and confirm the order separately.');
            render(true);
        };
        if (updateMap) drawBoard(order, result);
        else {
            board.querySelector('.command-arrows')?.remove();
            const arrows = drawArrows(order, result);
            if (arrows) board.append(arrows);
        }
    }

    function tileOptions() {
        const active = actor();
        const on = same(active?.position, selected);
        const site = view.factories.find(factory => same(factory, selected));
        const options = [['upgrade', 'Upgrade range'], ['heal', 'Restore HP']];
        if (view.factories.some(factory => view.economyVersion ? factory.operational && !factory.owner : factory.owner === actorId)) {
            options.push(['collectAllFactories', view.economyVersion ? 'Collect all available neutral materials' : 'Collect all available stock']);
        }
        if (on) options.push(['buildFort', 'Build fortification'], ['demolishFort', 'Demolish fortification']);
        if (on && view.loot.some(cache => same(cache, selected))) options.push(['collectLoot', 'Collect loot']);
        if (site) {
            if (!view.economyVersion || !site.owner && site.operational) options.push(['collectFactory', view.economyVersion ? 'Collect neutral material' : 'Collect factory']);
            if (on) options.push(site.operational ? ['demolishFactory', 'Demolish factory'] : ['rebuildFactory', 'Rebuild factory']);
        }
        if (view.terrainRows[selected.y][selected.x] === 'B') options.push(['demolishBridge', 'Demolish bridge']);
        const drops = view.drops?.filter(drop=>rangeRules.inRange(drop.tile,selected,1)) || [];
        if (drops.length) describeSelectedDrops(drops,active);
        else text('plan-supply-status','');
        e('plan-tile-actions').replaceChildren(...drops.map(drop => {
            const order = { type:'collectDrop',actor:actorId,drop:drop.id };
            const reason = engine.run(view,order,true).error;
            return actionButton(reason ? 'Drop #' + drop.id + ' · ' + reason : 'Collect projected drop #' + drop.id,
                () => apply(order), !canEdit() || Boolean(reason));
        }), ...options.map(([type,name])=>{
            const order={type,actor:actorId,tile:selected};
            const direct=['collectFactory','collectAllFactories'].includes(type);
            const reason=direct ? engine.run(view,order,true).error : '';
            return actionButton(name+(reason ? ' · '+reason : ''),()=>{
                if (direct) return apply(order);
                pending=order;
                drawOrders(true);
            },!canEdit() || Boolean(reason));
        }));
    }

    function describeSelectedDrops(drops, actor) {
        text('plan-supply-status',drops.map(drop => {
            const distance = actor?.position ? Math.hypot(actor.position.x-drop.tile.x,actor.position.y-drop.tile.y) : null;
            const reward = Object.entries(drop.reward).map(([field,amount]) => amount + ' ' + field.toUpperCase()).join(', ');
            return 'Projected drop #' + drop.id + ' · ' + engine.dropStatus(drop,view.round) + ' · ' + reward
                + ' · Arrives R' + drop.arrival + ', expires R' + drop.expires
                + (distance === null ? '' : ' · Distance ' + Number(distance.toFixed(2)));
        }).join(' | '));
    }

    function refreshDropAdvisory() {
        const current = live && engine.publicDrops(live);
        const stale = current && plan.baseline.drops?.some(drop =>
            !current.some(item => JSON.stringify(item) === JSON.stringify(drop)));
        text('plan-drop-advisory',stale ? 'Live supply drops changed. This plan keeps its recorded assumptions.' : '');
    }

    function updateIntelStatus(player) {
        const status = e('plan-intel-status');
        const state = player && review===null && canPersist(player) ? intelligence.entry(player._id) : null;
        status.textContent = state?.status || (state && intelLoadError ? 'Save failed' : '');
        status.title = state?.error || (state ? intelLoadError : '');
        for (const meta of e('plan-fields').querySelectorAll('[data-intel-meta]')) {
            const last = state?.record?.fieldUpdates?.[meta.dataset.intelMeta];
            meta.textContent = last ? 'Updated round '+last.round : '';
            meta.title = last ? new Date(last.updatedAt).toLocaleString() : '';
        }
        if (player) for (const legend of e('plan-fields').querySelectorAll('[data-intel-legend]')) {
            if (legend.dataset.intelActor!==player._id) continue;
            const field=legend.dataset.intelLegend;
            legend.textContent=estimateLabel(field)+' · Scenario: '+describe(player.stats[field]);
        }
    }

    const estimateLabel = field => field==='range' ? 'Base attack range' : field.toUpperCase();

    function flushEstimates() {
        clearTimeout(estimateTimer);
        if (!scenarioEdits.size || !canEdit()) return;
        const pendingEdits = [...scenarioEdits];
        scenarioEdits.clear();
        for (const [target,values] of pendingEdits) {
            if (values.size) apply({type:'estimates',actor:target,values:Object.fromEntries(values)},false,false);
        }
        render(false);
        updateIntelStatus(subject());
    }

    function editingValue(player,field,persistent) {
        if (!persistent) return scenarioEdits.get(player._id)?.get(field) ?? player.stats[field];
        const state = intelligence.entry(player._id);
        if (state.edits.has(field)) return state.edits.get(field);
        if (state.sent?.has(field)) return state.sent.get(field);
        return state.record?.values[field];
    }

    function fieldEditor(player,field) {
        const persistent = canPersist(player) && review===null;
        const estimate = editingValue(player,field,persistent);
        const saved = editingDrafts(player._id).get(field);
        const id = player._id+'-'+field;
        const row = document.createElement('fieldset');
        row.className = 'plan-estimate';
        const legend = document.createElement('legend');
        const fieldName = estimateLabel(field);
        legend.dataset.intelLegend = field;
        legend.dataset.intelActor = player._id;
        legend.textContent = fieldName+' · Scenario: '+describe(player.stats[field]);
        const meta = document.createElement('small');
        meta.dataset.intelMeta = field;
        const kind = document.createElement('select');
        kind.id = 'intel-kind-'+id;
        kind.setAttribute('aria-label',fieldName+' estimate type');
        const choices = [['exact','Exact'],['interval','Interval'],['unknown','Unknown']];
        if (persistent) choices.unshift(['','No saved estimate']);
        options(kind,choices,saved?.kind ?? estimate?.kind ?? (persistent ? '' : 'unknown'));

        const error = document.createElement('small');
        error.id = 'intel-error-'+id;
        error.className = 'error';
        error.textContent = intelErrors.get(id) || '';
        const range = estimate && bounds(estimate);
        const [first,second] = ['Value','Maximum'].map((caption,index)=>{
            const wrapper = document.createElement('span');
            wrapper.className = 'plan-estimate-number';
            const label = document.createElement('label');
            const control = document.createElement('input');
            control.id = 'intel-value-'+index+'-'+id;
            control.type = 'number';
            control.inputMode = 'numeric';
            control.step = '1';
            control.min = field==='hp' || field==='range' ? '1' : '0';
            control.value = saved ? (index===0 ? saved.first : saved.second) : range?.[index] ?? '';
            control.setAttribute('aria-describedby',error.id);
            label.htmlFor = control.id;
            label.textContent = caption;
            const step = (delta,sign) => {
                const button = actionButton(sign,()=>{
                    if (!control.value) control.value = control.min;
                    else if (delta>0) control.stepUp();
                    else control.stepDown();
                    capture();
                });
                button.dataset.intelStep = String(delta);
                return button;
            };
            const lower = step(-1,'−');
            const higher = step(1,'+');
            wrapper.append(label,lower,control,higher);
            return {wrapper,label,control,lower,higher};
        });
        function toggle() {
            first.wrapper.hidden = !['exact','interval'].includes(kind.value);
            second.wrapper.hidden = kind.value!=='interval';
            first.label.textContent = kind.value==='interval' ? 'Minimum' : 'Value';
            for (const {label,control,lower,higher} of [first,second]) {
                const name = fieldName+' '+label.textContent.toLowerCase();
                control.setAttribute('aria-label',name);
                lower.setAttribute('aria-label','Decrease '+name);
                higher.setAttribute('aria-label','Increase '+name);
            }
        }
        function capture() {
            if (!canEdit() || !player.alive) return;
            const draft = {kind:kind.value,first:first.control.value,second:second.control.value};
            const input = draft.kind==='exact' ? {kind:'exact',value:asNumber(first.control)}
                : draft.kind==='interval' ? {kind:'interval',min:asNumber(first.control),max:asNumber(second.control)}
                : draft.kind ? {kind:'unknown'} : null;
            let value;
            try {
                value = input===null ? null : bopEstimates.normalize(input,field,persistent ? live.settings : view.settings,true);
            } catch (failure) {
                editingDrafts(player._id).set(field,draft);
                intelErrors.set(id,failure.message);
                scenarioEdits.get(player._id)?.delete(field);
                if (!scenarioEdits.get(player._id)?.size) scenarioEdits.delete(player._id);
                if (persistent) intelligence.invalidate(player._id,field);
                error.textContent = failure.message;
                return;
            }
            editingDrafts(player._id).delete(field);
            intelErrors.delete(id);
            error.textContent = '';
            if (persistent) intelligence.edit(player._id,field,value);
            if (!scenarioEdits.has(player._id)) scenarioEdits.set(player._id,new Map());
            try {
                const assumed = bopEstimates.normalize(value ?? {kind:'unknown'},field,view.settings,true);
                scenarioEdits.get(player._id).set(field,assumed);
                clearTimeout(estimateTimer);
                estimateTimer = setTimeout(flushEstimates,450);
            } catch { /* The campaign and this scenario may have different estimate limits. */ }
        }
        kind.onchange = () => { toggle(); capture(); };
        first.control.oninput = second.control.oninput = capture;
        toggle();
        row.append(legend,kind,first.wrapper,second.wrapper,meta,error);
        row.disabled = !canEdit() || !player.alive || persistent && !intelligence.ready();
        return row;
    }

    function showIntel() {
        const player = subject();
        const active = document.activeElement;
        const activeId = active?.id;
        const selection = active?.type === 'text' ? [active.selectionStart,active.selectionEnd,active.selectionDirection] : null;
        root.querySelectorAll('[data-plan-intel]').forEach(button=>
            button.setAttribute('aria-pressed',String(button.dataset.planIntel===intelTab)));
        text('plan-intel-context',review!==null || readonly ? 'Read-only estimates at this checkpoint.'
            : canPersist(player) ? 'Manual estimates save automatically. Scenario values reflect your simulated actions.'
            : 'Edits apply only to this scenario.');
        const inputs = player ? (intelTab === 'range' ? ['range'] : ['hp', 'ap', 'wood', 'metal']).map(field => fieldEditor(player, field)) : [];
        if (player && intelTab === 'range') {
            const current = bounds(player.stats.range);
            const prices = document.createElement('p');
            prices.textContent = (engine.effectiveBounds(view, player)?.join('–') || '?') + ' effective · cap ' + view.settings.maxRange
                + (current && current[0] < view.settings.maxRange ? ' · Possible upgrade price '
                    + bopRules.upgradePrice(effective(), current[0]) + '–'
                    + bopRules.upgradePrice(effective(), Math.min(current[1], view.settings.maxRange - 1)) + ' AP' : '');
            inputs.push(prices, actionButton('Preview paid upgrade for acting player', () => {
                pending = { type: 'upgrade', actor: actorId };
                switchTab('orders');
                drawOrders(true);
            }, !canEdit()));
        }
        e('plan-fields').replaceChildren(...inputs);
        updateIntelStatus(player);
        if (activeId?.startsWith('intel-')) {
            const replacement = e(activeId);
            replacement?.focus({ preventScroll: true });
            if (replacement && selection && replacement.type === 'text') replacement.setSelectionRange(...selection);
        }

        const box = e('plan-edit-extras');
        const blocks = [];
        if (player?.alive && !readonly) {
            blocks.push(actionButton('Assume starting stats for ' + player.name, () => {
                if (confirm('Replace this player’s estimates with public starting assumptions?')) apply({ type: 'starting', actor: player._id });
            }, !canEdit()));
        }
        const chip = document.createElement('p');
        const fort = engine.fortAt(view, selected);
        chip.textContent = coordinateLabel(selected) + ' · ' + bopTerrain[view.terrainRows[selected.y][selected.x]]
            + ' · Fortification ' + (fort === null ? 'unknown' : fort ? 'present in scenario' : 'absent in scenario');
        blocks.push(chip);
        const factory = view.factories.find(site => same(site, selected));
        if (factory) {
            const owner = engine.find(view, factory.owner)?.name || 'Neutral';
            const info = document.createElement('p');
            info.textContent = factory.resource + ' factory · ' + owner + ' · ' + (factory.operational ? 'operational' : 'disabled')
                + (view.economyVersion ? (factory.owner ? ' · Automatic income +' + effective().production + ' per round' : ' · Personal neutral collection') : ' · Stock ' + describe(factory.stock));
            blocks.push(info);
        }
        const note = view.annotations[key(selected)];
        if (note) {
            const line = document.createElement('p');
            line.textContent = note.kind + ' · ' + note.text;
            blocks.push(line);
        }
        if (canEdit()) {
            const fortState = document.createElement('select');
            fortState.setAttribute('aria-label', 'Fortification assumption');
            options(fortState, [['unknown', 'Unknown fortification'], ['0', 'Assume no fortification'], ['1', 'Assume fortification']], fort === null ? 'unknown' : fort);
            blocks.push(fortState, actionButton('Apply fort assumption', () => apply({ type: 'fort', tile: selected,
                value: fortState.value === 'unknown' ? null : Number(fortState.value) })));
            if (factory && !view.economyVersion) {
                const input = document.createElement('input');
                input.type = 'number';
                input.min = '0';
                input.max = view.settings.storageCap;
                input.setAttribute('aria-label', 'Factory stock estimate, blank for unknown');
                input.value = factory.stock.value ?? '';
                blocks.push(input, actionButton('Apply stock estimate', () => apply({ type: 'stock', tile: selected,
                    value: input.value === '' ? null : input.valueAsNumber })));
            }
            const cache = view.loot.find(item => same(item, selected));
            if (cache) for (const field of ['wood', 'metal']) {
                const input = document.createElement('input');
                input.type = 'number';
                input.min = '0';
                input.setAttribute('aria-label', 'Loot ' + field + ' estimate');
                input.value = cache[field].value ?? '';
                blocks.push(input, actionButton('Apply loot ' + field, () => apply({ type: 'loot', tile: selected, field,
                    value: input.value === '' ? { kind: 'unknown' } : { kind: 'exact', value: input.valueAsNumber } })));
            }
            const kind = document.createElement('select');
            const annotation = document.createElement('input');
            annotation.maxLength = 400;
            kind.setAttribute('aria-label', 'Annotation type');
            annotation.setAttribute('aria-label', 'Tile annotation');
            annotation.value = note?.text || '';
            options(kind, [['note', 'Tile note'], ['rally', 'Rally point'], ['suspectedFort', 'Suspected fortification']], note?.kind || 'note');
            blocks.push(kind, annotation, actionButton('Save annotation', () => apply({ type: 'annotate', tile: selected, kind: kind.value, text: annotation.value })));
            blocks.push(actionButton('Assume edited player occupies this tile', () => apply({ type: 'position', actor: intelId, tile: selected }), !player?.alive));
            blocks.push(actionButton('Assume edited player is eliminated', () => {
                if (confirm('Record a hypothetical elimination, including known loot and factory release?')) apply({ type: 'eliminate', actor: intelId });
            }, !player?.alive || view.finished));
        }
        box.replaceChildren(...blocks);
    }

    function switchTab(value) {
        tab = value;
        root.querySelectorAll('[data-plan-tab]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.planTab === tab)));
        root.querySelectorAll('[data-plan-pane]').forEach(panel => { panel.hidden = panel.dataset.planPane !== tab; });
        if (tab==='intel' && plan && canPersist(subject()) && !intelligence.ready()) {
            intelligence.load().then(()=>{ intelLoadError=''; if (plan) showIntel(); })
                .catch(error=>{ intelLoadError=error.message; if (plan) updateIntelStatus(subject()); });
        }
    }

    const updateDirectory = participantDirectory(e('plan-directory'), (player, inspect) => {
        if ((steps.length || pending || armed) && !window.confirm('Discard the pending order to locate this participant?')) return;
        mode = 'inspect';
        steps = [];
        pending = null;
        armed = false;
        destination = null;
        selected = player.position;
        if (inspect) {
            intelId = player._id;
            switchTab('intel');
        }
        render(true);
        centerBoardTile(board, selected);
    });

    function render(updateIntel) {
        if (!view) return;
        refreshDropAdvisory();
        updateDirectory(view.players.map(currentPlayer));
        const active = actor();
        const stats = active ? fields.map(field => field.toUpperCase() + ' ' + describe(active.stats[field], true)).join(' · ') : '';
        drawBranches();
        text('plan-law-status', view.law
            ? 'Projected law: ' + bopRules.councilBills[view.law.bill].name + ' · Expires R' + view.law.expires
            : 'No temporary law at this checkpoint.');
        text('plan-round', 'Live R' + (live?.roundNumber ?? '—') + ' · Baseline R' + plan.baseline.round
            + ' · Projected R' + latest.round + (review !== null ? ' · Reviewing R' + view.round : ' · +' + (latest.round - plan.baseline.round) + ' rounds'));
        text('plan-meta', plan.name + ' · ' + (dirty ? 'Unsaved changes' : 'Saved')
            + ' · Live revision ' + plan.baseline.baseRevision
            + (live?.epoch && plan.baseline.epoch !== live.epoch ? ' · Earlier test epoch' : '')
            + (live && live.revision > plan.baseline.baseRevision ? ' · Live has advanced' : '')
            + (plan.parent ? ' · Forked from ' + plan.parent.name + ' at R' + plan.parent.round + ' #' + plan.parent.checkpoint : '')
            + (plan.updatedAt ? ' · Saved ' + new Date(plan.updatedAt).toLocaleString() : ''));
        const shield = !active?.alive ? 0 : active.position ? engine.fortAt(view, active.position) : null;
        const hp = active && bounds(active.stats.hp);
        const protection = shield === null ? 'Scenario shield unknown · Effective HP unknown'
            : 'Scenario shield +' + shield + ' · Effective HP ' + (hp ? [...new Set(hp.map(value => value + shield))].join('–') : 'unknown');
        drawActingCard(e('plan-acting-card'), active && currentPlayer(active),
            stats + ' · Effective range ' + (active?.position && engine.effectiveBounds(view, active)?.join('–') || '?'), protection);
        const selectedPlayer = target();
        const selectedName = selectedPlayer && currentPlayer(selectedPlayer).name;
        const activeName = active && currentPlayer(active).name;
        text('plan-selection', armed && selectedName ? activeName + ' → ' + selectedName
            : 'Selected ' + coordinateLabel(selected) + (selectedName ? ' · ' + selectedName : ''));
        e('plan-change-target').hidden = !armed || !target();
        text('plan-act-selected', 'Act as ' + (selectedName || 'selected player'));
        if (e('plan-mobile-selected')) text('plan-mobile-selected', (activeName || 'No actor') + ' · ' + coordinateLabel(selected));
        const actors = view.players.map(player => [player._id, currentPlayer(player).name + (player.alive ? '' : ' · eliminated')]);
        options(e('plan-actor'), actors, actorId);
        options(e('plan-intel-actor'), actors, intelId);
        options(e('plan-checkpoint'), [[0, 'Baseline R' + plan.baseline.round], ...latest.events.map(event =>
            [event.checkpoint, 'R' + event.round + ' · #' + event.checkpoint + ' · ' + eventLabel(event)])], checkpoint());
        const roundFilter = e('plan-arrow-round');
        options(roundFilter, [['', 'All rounds'], ...[...new Set(latest.events.map(event => event.round))].map(round => [round, 'R' + round])], roundFilter.value);
        e('plan-review-notice').hidden = review === null;
        e('plan-checkpoint').disabled=false;
        e('plan-latest').disabled = review === null;
        if (!readonly) e('plan-branch').disabled=working || branches.size>=20 || live.status==='terminated';
        e('plan-notes').readOnly = !canEdit();
        if (!readonly) e('plan-name').readOnly = !canEdit();
        const importButton=e('plan-import-intelligence');
        if (importButton) {
            importButton.hidden=!bopIntelligence.available(live);
            importButton.disabled=!canEdit();
        }
        for (const id of ['plan-rename', 'plan-save', 'plan-duplicate', 'plan-delete', 'plan-opening', 'plan-advance', 'plan-undo', 'plan-redo']) {
            if (e(id)) e(id).disabled = !canEdit() || (id === 'plan-undo' && !commands.length)
                || (id === 'plan-redo' && !redo.length) || (id === 'plan-advance' && view.finished);
        }
        root.querySelectorAll('[data-plan-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.planMode === mode)));
        e('plan-bridge-option').hidden = mode !== 'move';
        e('plan-attack-amount').hidden = mode !== 'attack';
        e('plan-bundle').hidden = mode !== 'transferBundle';
        e('plan-bundle').disabled = !canEdit();
        e('plan-edit-target').disabled = !target();
        e('plan-act-selected').disabled = !target() || !canEdit();
        const log = view.events.slice().reverse().map(event => {
            const button = actionButton('R' + event.round + ' · #' + event.checkpoint + ' · ' + eventLabel(event)
                + (event.assumptions?.length ? ' · ' + event.assumptions.map(item => item.field + ' ' + describe(item.value, true)).join(', ') : ''),
                () => { highlighted = event.checkpoint; drawOrders(true); });
            if (!event.steps?.length) return button;
            const entry = document.createElement('div');
            const details = document.createElement('details');
            const summary = document.createElement('summary');
            summary.textContent = 'Route from ' + coordinateLabel(event.from) + ' · ' + event.steps.length + ' steps';
            const list = document.createElement('ol');
            for (const step of event.steps) {
                const row = document.createElement('li');
                row.textContent = coordinateLabel(step) + ' · ' + step.cost.ap + ' AP'
                    + (step.cost.wood ? ' + ' + step.cost.wood + ' wood' : '') + (step.buildBridge ? ' · Built bridge' : '');
                list.append(row);
            }
            details.append(summary,list);
            entry.append(button,details);
            return entry;
        });
        e('plan-history').replaceChildren(...log);
        if (updateIntel) showIntel();
        tileOptions();
        drawOrders(true);
    }

    async function request(url, method = 'GET', data) {
        const response = method === 'GET' ? await fetch(url) : await sessionRequest(url, {
            method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
        });
        if (!response.ok) throw new Error(await response.text());
        return response.status === 204 ? null : response.json();
    }

    async function list() {
        savedPlans=await request(endpoint);
        drawBranches();
    }
    async function save() {
        if (!canEdit()) return;
        flushEstimates();
        closeRename();
        working = true;
        render(true);
        try {
            const saved = await request(endpoint + (plan.id ? '/' + plan.id : ''), plan.id ? 'PUT' : 'POST', {
                schemaVersion: 2, name: plan.name, notes: plan.notes, baseline: plan.baseline, commands, parent: plan.parent,
                ...(plan.id ? { revision: plan.revision } : {})
            });
            plan = saved;
            dirty = false;
            await list();
            text('plan-management-status',live.controller ? 'Plan saved.' : 'Plan saved. Enrolled observers can review it.');
        } catch (error) { text('plan-management-status',error.message); }
        finally { working = false; render(true); }
    }

    function fork(name, index) {
        if (readonly || working || branches.size>=20 || live.status==='terminated') return;
        const atLatest=index===commands.length;
        flushEstimates();
        if (atLatest) index=commands.length;
        const history = commands.slice(0, index);
        const source = engine.replay(plan.baseline, history);
        addBranch({ baseline: plan.baseline, name, notes: plan.notes, commands: history,
            parent: { id: plan.id || null, name: plan.name, round: source.round, checkpoint: index } }, true);
        list().catch(error => message(error.message));
    }

    root.querySelectorAll('[data-plan-tab]').forEach(button => { button.onclick = () => switchTab(button.dataset.planTab); });
    root.querySelectorAll('[data-plan-intel]').forEach(button => { button.onclick = () => {
        intelTab = button.dataset.planIntel;
        root.querySelectorAll('[data-plan-intel]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
        showIntel();
    }; });
    root.querySelectorAll('[data-plan-mode]').forEach(button => { button.onclick = () => setMode(button.dataset.planMode); });
    root.querySelectorAll('[data-plan-jump]').forEach(button => { button.onclick = () => {
        if (button.dataset.planJump === 'orders') switchTab('orders');
        (button.dataset.planJump === 'map' ? e('plan-map-tools') : e('plan-orders-anchor')).scrollIntoView({ block: 'start' });
    }; });
    root.querySelectorAll('[data-plan-max]').forEach(button => { button.onclick = () => {
        const value = actor()?.stats[button.dataset.planMax];
        if (value?.kind !== 'exact') return message('Use an exact reserve or enter a specific hypothetical quantity.');
        e('plan-send-' + button.dataset.planMax).value = value.value;
        drawOrders();
    }; });
    ['plan-amount', 'plan-send-ap', 'plan-send-wood', 'plan-send-metal'].forEach(id => { e(id).oninput = () => drawOrders(); });
    ['plan-show-arrows', 'plan-combine-arrows', 'plan-all-factories', 'plan-supply-radius', 'plan-expanded', 'plan-arrow-round',
        'plan-arrow-type', 'plan-forecast', 'plan-outcome', 'plan-bridge'].forEach(id => { e(id).onchange = () => drawOrders(true); });
    e('plan-actor').onchange = event => { chooseActor(event.target.value); render(true); };
    e('plan-intel-actor').onchange = event => { intelId = event.target.value; showIntel(); };
    e('plan-undo-step').onclick = () => {
        steps.pop();
        destination = steps.at(-1) || null;
        selected = destination || actor()?.position || selected;
        drawOrders(true);
    };
    manualRoutePointer(board, () => mode === 'move' && canEdit() ? steps.at(-1) || actor()?.position : null, appendStep, message);
    e('plan-clear').onclick = () => setMode('inspect');
    e('plan-change-target').onclick = () => {
        armed = false;
        selected = actor()?.position || selected;
        e('plan-outcome').replaceChildren();
        render(true);
    };
    e('plan-clear-bundle').onclick = () => { for (const field of ['ap', 'wood', 'metal']) e('plan-send-' + field).value = 0; drawOrders(); };
    e('plan-checkpoint').onchange = event => historyTo(Number(event.target.value));
    e('plan-latest').onclick = () => historyTo(commands.length);
    e('plan-edit-actor').onclick = () => { intelId = actorId; switchTab('intel'); render(true); };
    e('plan-edit-target').onclick = () => { if (target()) { intelId = target()._id; switchTab('intel'); render(true); } };
    e('plan-act-selected').onclick = () => { if (target() && canEdit()) { chooseActor(target()._id); render(true); } };
    e('plan-notes').oninput = () => {
        if (!canEdit()) return;
        plan.notes = e('plan-notes').value;
        dirty = true;
        text('plan-meta',plan.name+' · Unsaved changes');
        text('plan-management-status','');
        drawBranches();
    };
    root.addEventListener('keydown', event => {
        if (!canEdit()) return;
        if (event.key === 'Escape') { setMode('inspect'); return; }
        if (event.ctrlKey || event.altKey || event.metaKey || event.target.closest('input, textarea, select, [contenteditable]')) return;
        const modeKey = { i: 'inspect', m: 'move', a: 'attack', t: 'transferBundle' }[event.key.toLowerCase()];
        if (modeKey) setMode(modeKey);

    });
    boardControls(board, e('plan-map-tools'), () => view?.size ?? live?.size, () => view && actor()?.position, { readable: true });

    if (readonly) {
        setPlan(JSON.parse(e('saved-plan-data').textContent));
        return;
    }

    function closeRename() {
        e('plan-rename-field').hidden=true;
        e('plan-rename').setAttribute('aria-expanded','false');
        e('plan-name').value=plan?.name || '';
    }

    function showEmpty() {
        plan=latest=view=undefined;
        commands=[];
        dirty=false;
        review=pending=null;
        steps=[];
        intelDrafts.clear();
        intelErrors.clear();
        closeRename();
        e('plan-empty').hidden=false;
        e('plan-board-layout').hidden=e('plan-dock').hidden=true;
        for (const id of ['plan-round','plan-law-status','plan-meta','plan-drop-advisory','plan-acting-card']) text(id,'');
        for (const action of ['rename','save','delete','undo','redo','advance','duplicate','branch','latest','checkpoint','import-intelligence']) {
            e('plan-'+action).disabled=true;
        }
        e('plan-review-notice').hidden=true;
        e('plan-checkpoint').replaceChildren();
        drawBranches();
    }

    document.addEventListener('bop-live', event => {
        const current = event.detail;
        const namesChanged = live && current.players.some((player,index)=>player.name!==live.players[index]?.name);
        const intelligenceChanged = bopIntelligence.available(current)!==bopIntelligence.available(live);
        live = current;
        if (plan && !root.hidden) {
            if (namesChanged || intelligenceChanged) { render(true); return; }
            refreshDropAdvisory();
            text('plan-round', 'Live R' + live.roundNumber + ' · Baseline R' + plan.baseline.round
                + ' · Projected R' + latest.round + (review !== null ? ' · Reviewing R' + view.round : ' · +' + (latest.round - plan.baseline.round) + ' rounds'));
        }
    });
    document.addEventListener('bop-portraits', () => { if (plan && !root.hidden) render(false); });
    e('planning-toggle').onclick = async () => {
        flushEstimates();
        root.hidden = !root.hidden;
        e('live-workspace').hidden = !root.hidden;
        e('planning-toggle').textContent = root.hidden ? 'Open Planning' : 'Return to Live';
        e('planning-toggle').setAttribute('aria-pressed', String(!root.hidden));
        if (!root.hidden) {
            try { await list(); } catch (error) { text('plan-management-status',error.message); }
            if (!opened) {
                opened=true;
                if (savedPlans.length) await openSaved(savedPlans[0].id);
                else await create('snapshot');
            }
            if (live.status === 'terminated') { dirty = false; message('This game was terminated. Saved plans remain available for review.'); }
        }
    };
    e('plan-import-intelligence').onclick = importIntelligence;
    e('plan-opening').onclick = () => {
        const self = live.players.find(player=>player.user_id)?._id;
        if (live.opening && self && !live.opening.players.some(actor=>actor.id===self)) {
            return message('This unit joined after the original opening. Use New snapshot to include the actual roster.');
        }
        newPlan('opening');
    };
    e('plan-advance').onclick = () => apply({ type: 'advance' });
    e('plan-undo').onclick = () => sync('undo');
    e('plan-redo').onclick = () => sync('redo');
    e('plan-save').onclick = save;
    e('plan-rename').onclick = () => {
        if (!canEdit()) return;
        if (!e('plan-rename-field').hidden) return closeRename();
        e('plan-rename-field').hidden=false;
        e('plan-rename').setAttribute('aria-expanded','true');
        e('plan-name').value=plan.name;
        e('plan-name').focus();
        e('plan-name').select();
    };
    e('plan-name').oninput = () => {
        const value=e('plan-name').value.trim();
        if (!canEdit() || !value || value===plan.name) return;
        plan.name=value;
        dirty=true;
        text('plan-meta',plan.name+' · Unsaved changes');
        text('plan-management-status','');
        drawBranches();
    };
    e('plan-name').onblur=closeRename;
    e('plan-name').onkeydown = event => {
        if (event.key!=='Enter' && event.key!=='Escape') return;
        event.preventDefault();
        event.stopPropagation();
        closeRename();
        e('plan-rename').focus();
    };
    document.addEventListener('keydown',event=>{
        if (root.hidden || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase()!=='s') return;
        event.preventDefault();
        save();
    });
    e('plan-branch').onclick = () => fork(plan.name.slice(0, 68) + ' · branch', checkpoint());
    e('plan-duplicate').onclick = () => fork(plan.name.slice(0, 68) + ' · copy', commands.length);
    async function openSaved(id) {
        if (working) return;
        const existing = [...branches].find(([key,entry])=>(key===branchId ? plan?.id : entry.plan?.id)===id);
        if (existing) return openBranch(existing[0]);
        if (branches.size>=20) return message('At most 20 branch tabs can be open in this session.');
        flushEstimates();
        working=true;
        try { addBranch(await request(endpoint + '/' + id),false); }
        catch (error) { text('plan-management-status',error.message); }
        finally {
            working=false;
            if (plan) render(true);
            else {
                showEmpty();
                e('plan-opening').disabled=live.status==='terminated';
            }
        }
    }
    e('plan-delete').onclick = async () => {
        if (!canEdit() || !confirm('Delete “'+plan.name+'”?')) return;
        flushEstimates();
        const removed=plan;
        const ids=[...branches.keys()];
        const index=ids.indexOf(branchId);
        const next=ids[index+1] ?? ids[index-1];
        working=true;
        e('plan-delete').disabled=true;
        try {
            if (removed.id) await request(endpoint + '/' + removed.id, 'DELETE', { revision: removed.revision });
            branches.delete(branchId);
            branchId=undefined;
            savedPlans=savedPlans.filter(item=>item.id!==removed.id);
            working=false;
            if (next!==undefined) openBranch(next);
            else showEmpty();
            text('plan-management-status','Plan deleted.');
        } catch (error) {
            text('plan-management-status',error.message);
        } finally {
            working=false;
            if (plan) render(true);
        }
    };
    window.addEventListener('beforeunload', event => { if (dirty || intelligence.pending() || scenarioEdits.size || hasIntelDrafts() || pending || steps.length || [...branches.values()].some(entry=>entry.dirty || entry.pending
        || entry.steps?.length || [...(entry.edits?.values() || [])].some(group=>group.size))) { event.preventDefault(); event.returnValue = ''; } });
})();
