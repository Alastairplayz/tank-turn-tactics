const bopPlanner = ((estimates, rules, geometry, paths) => {
    const { fields, bounds, normalize, shift, costStatus, narrow, fromBounds } = estimates;
    const { inRange } = geometry;
    const { key, same } = paths;
    const clone = value => JSON.parse(JSON.stringify(value));
    const unknown = (source = 'unknown') => ({ kind: 'unknown', source });
    const exact = (value, source = 'assumed') => ({ kind: 'exact', value, source });
    const land = tile => ['.', 'F', 'M'].includes(tile);
    const terrain = (state, tile) => state.terrainRows[tile.y][tile.x];
    const find = (state, id) => state.players.find(p => p._id === id);
    const tileAt = (items, position) => items.find(item => same(item, position));
    const require = (condition, message) => { if (!condition) throw new Error(message); };

    function publicDrops(game) {
        return [game.council?.drop, game.council?.upcoming].filter(Boolean).map(drop => ({
            id:drop.id, tile:{ x:drop.tile.x, y:drop.tile.y },
            reward:Object.fromEntries(['ap','wood','metal'].filter(field => Object.hasOwn(drop.reward,field))
                .map(field => [field,drop.reward[field]])),
            arrival:drop.arrival, expires:drop.expires, claimed:drop.claimed === true,
            source:'hypothetical'
        }));
    }

    function dropStatus(drop, round) {
        if (drop.claimed) return 'claimed';
        if (round >= drop.expires) return 'expired';
        return round < drop.arrival ? 'announced' : 'active';
    }

    function projectedIndustry(game,round,context) {
        const ledger=game.industry || {round,claims:{},paid:{}};
        if (!context) return ledger;
        const fictional=new Set(game.players.filter(player=>player.fictional).map(player=>player._id));
        return {round:ledger.round,claims:Object.fromEntries(Object.entries(ledger.claims).filter(([actor])=>fictional.has(actor))),
            paid:Object.fromEntries(Object.entries(ledger.paid).filter(([,actor])=>fictional.has(actor)))};
    }

    function baseline(game, stage = 'snapshot', context, intelligence = []) {
        const viewer = context || game.players.find(player => player.user_id)?._id;
        const opening = stage === 'opening' && game.opening?.players.some(actor=>actor.id===viewer) ? game.opening : null;
        const starting = stage === 'opening' || stage === 'starting';
        const settings = opening?.settings || game.settings;
        const drops = starting ? [] : publicDrops(game);
        const round = opening ? 0 : game.roundNumber;
        const state = {
            baseRevision: game.revision, settingsVersion: game.settingsVersion, round, checkpoint: 0,
            ...(game.timingVersion ? { timingVersion: opening?.timingVersion || game.timingVersion,
                clockMode: opening?.clockMode || game.clockMode } : {}),
            ...(game.epoch ? { epoch: game.epoch } : {}),
            self: viewer,
            stage: opening ? 'opening' : starting ? 'starting' : 'snapshot',
            size: game.size, terrainRows: opening?.terrainRows || game.terrainRows,
            settings, ...(!starting && game.council?.active ? { law:game.council.active } : {}), pending: starting ? {} : game.pending || {}, finished: !starting && ['finished', 'terminated'].includes(game.status),
            winner: !starting ? game.winner || null : null, events: [], annotations: {}, forts: {},
            players: [], factories: [], loot: [], ...(drops.length ? { drops } : {}),
            ...(game.economyVersion === rules.INDUSTRY_VERSION ? { economyVersion: game.economyVersion,
                industry: opening ? { round, claims: {}, paid: {} } : projectedIndustry(game,round,context) } : {})
        };
        state.players = game.players.filter(player=>!opening || opening.players.some(actor=>actor.id===player._id)).map(player => {
            const spawn = opening?.players.find(p => p.id === player._id);
            const alive = opening ? Boolean(spawn) : player.alive;
            const mark = { round, checkpoint: 0 };
            const stats = Object.fromEntries(fields.map(field => {
                let value = unknown();
                if (starting && alive || alive && ['hp', 'range'].includes(field)) {
                    const initial = { hp: settings.startingHp, range: settings.baseRange, ap: state.clockMode === 'daily' ? 0 : settings.startingAp, wood: settings.startingWood ?? 0, metal: settings.startingMetal ?? 0 };
                    value = exact(initial[field]);
                }
                if (!starting && (player._id === state.self || context && player.fictional) && Number.isSafeInteger(player[field])) {
                    value = exact(player[field], 'observed');
                }
                if (!alive && field === 'hp') value = exact(0, 'observed');
                return [field, { ...value, ...mark }];
            }));
            return { _id: player._id, name: player.name, color: player.color, position: spawn?.position || player.position, alive, stats };
        });
        state.factories = (opening?.factories || game.factories).map(({ x, y, resource, operational, owner, stored }) =>
            ({ x, y, resource, operational, owner, stock: opening ? exact(0) : stored === undefined ? unknown() : exact(stored, 'observed') }));
        if (!opening) {
            for (const fort of game.forts) state.forts[key(fort)] = fort.durability;
            state.loot = game.loot.map(({ x, y, wood, metal }) => ({
                x, y, wood: wood === undefined ? unknown() : exact(wood, 'observed'),
                metal: metal === undefined ? unknown() : exact(metal, 'observed')
            }));
            const self = find(state, state.self);
            if (self?.alive && self.position) {
                for (let y = Math.max(0, self.position.y - 3); y < Math.min(state.size.height, self.position.y + 4); y++) {
                    for (let x = Math.max(0, self.position.x - 3); x < Math.min(state.size.width, self.position.x + 4); x++) {
                        const tile = { x, y };
                        const radius = { '.': 2, F: 1, M: 3 }[terrain(state, tile)];
                        if (radius && inRange(self.position, tile, radius) && !Object.hasOwn(state.forts, key(tile))) state.forts[key(tile)] = 0;
                    }
                }
            }
        }
        if (stage === 'snapshot') {
            for (const record of intelligenceEntries(state,intelligence)) {
                Object.assign(find(state,record.target).stats, importedValues(state,record,{round:record.round,checkpoint:0}));
            }
        }
        return clone(state);
    }

    function intelligenceEntries(state, records, live) {
        const players = new Map(state.players.map(player=>[player._id,player]));
        const visible = live && new Map(live.players.map(player=>[player._id,player]));
        return records.flatMap(record=>{
            const actor = players.get(record.target);
            if (!actor?.alive || record.target===state.self || visible && !visible.get(record.target)?.alive) return [];
            const values = {};
            const fieldRounds = {};
            for (const field of fields) {
                if (!Object.hasOwn(record.values,field) || actor.stats[field].source==='observed') continue;
                try {
                    values[field] = normalize(record.values[field],field,state.settings,true);
                    const round=record.fieldUpdates?.[field]?.round ?? record.fieldRounds?.[field] ?? record.round;
                    if (round!==record.round) fieldRounds[field]=round;
                }
                catch { /* Saved estimates may exceed a historical scenario's limits. */ }
            }
            return Object.keys(values).length ? [{target:record.target,round:record.round,values,
                ...(Object.keys(fieldRounds).length ? {fieldRounds} : {})}] : [];
        });
    }

    function importedValues(state,record,at) {
        return Object.fromEntries(Object.entries(record.values).map(([field,value])=>
            [field,normalize(value,field,state.settings,true,{source:'assumed',...at,round:record.fieldRounds?.[field] ?? record.round})]));
    }

    function position(state, point) {
        require(point && Number.isInteger(point.x) && Number.isInteger(point.y) && state.terrainRows[point.y]?.[point.x],
            'Choose a tile inside the map.');
        return { x: point.x, y: point.y };
    }

    const mark = state => ({ round: state.round, checkpoint: state.checkpoint + 1 });
    const livingAt = (state, tile, except) => state.players.find(player =>
        player !== except && player.alive && same(player.position, tile));
    const fortAt = (state, tile) => state.forts[key(tile)] ?? (state.stage === 'opening' || !land(terrain(state, tile)) ? 0 : null);

    function changeTerrain(state, { x, y }, value) {
        const row = state.terrainRows[y];
        state.terrainRows[y] = row.slice(0, x) + value + row.slice(x + 1);
    }

    function effectiveBounds(state, actor) {
        const range = bounds(actor.stats.range);
        const bonus = terrain(state, actor.position) === 'M' ? state.settings.mountainBonus : 0;
        return range?.map(value => rules.effectiveAttackRange(value + bonus,state.law));
    }

    function edit(state, command) {
        const actor = find(state, command.actor);
        const point = command.tile && position(state, command.tile);
        const now = mark(state);
        switch (command.type) {
            case 'importIntelligence': {
                const records = command.entries;
                require(Array.isArray(records) && records.length>0
                    && new Set(records.map(record=>record.target)).size===records.length,'Choose distinct intelligence targets.');
                const eligible = intelligenceEntries(state,records);
                require(eligible.length===records.length && eligible.every((record,index)=>
                    Object.keys(record.values).length===Object.keys(records[index].values).length),'Intelligence cannot overwrite verified or ineligible estimates.');
                for (const record of eligible) Object.assign(find(state,record.target).stats,importedValues(state,record,now));
                return {type:'importIntelligence',targets:eligible.map(({target,round,fieldRounds})=>
                    ({target,round,...(fieldRounds ? {fieldRounds} : {})}))};
            }
            case 'estimates': {
                require(actor?.alive, 'Only estimates for living participants can change.');
                const entries = Object.entries(command.values || {});
                require(entries.length > 0 && entries.every(([field]) => fields.includes(field)), 'Choose valid estimate fields.');
                const values = Object.fromEntries(entries.map(([field, input]) =>
                    [field, normalize(input, field, state.settings, actor.alive, { source: 'assumed', ...now })]));
                const previous = Object.fromEntries(entries.map(([field]) => [field, actor.stats[field]]));
                Object.assign(actor.stats, values);
                return { type: 'estimates', actor: actor._id, previous, values };
            }
            case 'estimate': {
                require(actor?.alive, 'Only estimates for living participants can change.');
                const value = normalize(command.value, command.field, state.settings, actor.alive, { source: 'assumed', ...now });
                const previous = actor.stats[command.field];
                if (previous.source === 'assumed' && !previous.knownDelta && !previous.projected
                    && JSON.stringify(bounds(previous)) === JSON.stringify(bounds(value))) return false;
                actor.stats[command.field] = value;
                return { type: 'estimate', actor: actor._id, field: command.field, previous, value };
            }
            case 'starting': {
                require(actor?.alive, 'Select a living participant.');
                for (const [field, value] of Object.entries({ ap: state.clockMode === 'daily' ? 0 : state.settings.startingAp, hp: state.settings.startingHp,
                    range: state.settings.baseRange, wood: state.settings.startingWood ?? 0, metal: state.settings.startingMetal ?? 0 })) actor.stats[field] = { ...exact(value), ...now };
                return { type: 'starting', actor: actor._id };
            }
            case 'eliminate':
                require(actor?.alive, 'Select a living participant.');
                eliminate(state, actor, now);
                return { type: 'eliminate', actor: actor._id, tile: actor.position };
            case 'position':
                require(actor?.alive && point && !livingAt(state, point, actor), 'Select an open tile and a living participant.');
                actor.position = point;
                return { type: 'position', actor: actor._id, tile: point };
            case 'fort':
                require(point && land(terrain(state, point)) && [null, 0, 1].includes(command.value), 'Choose unknown, absent or one fortification on land.');
                if (command.value === null) delete state.forts[key(point)];
                else state.forts[key(point)] = command.value;
                return { type: 'fort', tile: point, value: command.value };
            case 'stock': {
                const factory = point && tileAt(state.factories, point);
                require(factory && (command.value === null || Number.isSafeInteger(command.value)
                    && command.value >= 0 && command.value <= state.settings.storageCap) && state.economyVersion !== rules.INDUSTRY_VERSION, 'Choose a factory and valid stock.');
                factory.stock = { ...(command.value === null ? unknown() : exact(command.value)), ...now };
                return { type: 'stock', tile: point };
            }
            case 'loot': {
                const cache = point && tileAt(state.loot, point);
                require(cache && ['wood', 'metal'].includes(command.field), 'Choose a visible loot cache and resource.');
                cache[command.field] = normalize(command.value, command.field, state.settings, true, { source: 'assumed', ...now });
                return { type: 'loot', tile: point, field: command.field };
            }
            case 'annotate':
                require(point && typeof command.text === 'string' && command.text.length <= 400
                    && ['note', 'rally', 'suspectedFort'].includes(command.kind), 'Choose a tile, annotation type and at most 400 characters.');
                if (!command.text) delete state.annotations[key(point)];
                else state.annotations[key(point)] = { kind: command.kind, text: command.text };
                return { type: 'annotate', tile: point };
            case 'advance': {
                require(!state.finished, 'This hypothetical game is finished.');
                Object.assign(state.settings, state.pending);
                state.pending = {};
                state.round++;
                if (state.law?.expires <= state.round) delete state.law;
                const boundary = mark(state);
                const effective = rules.effectiveSettings(state.settings,state.law);
                for (const player of state.players) if (player.alive) player.stats.ap = shift(player.stats.ap, effective.apIncome, boundary);
                if (state.economyVersion === rules.INDUSTRY_VERSION) {
                    const living = state.players.filter(player => player.alive);
                    const { paid, income } = rules.factoryPayouts(state.factories, new Set(living.map(player => player._id)), effective.production, 1);
                    for (const player of living) for (const [field, amount] of Object.entries(income[player._id] || {})) {
                        player.stats[field] = shift(player.stats[field], amount, boundary);
                    }
                    state.industry = { round: state.round, claims: {}, paid, projected: true };
                } else for (const factory of state.factories) if (factory.operational && factory.owner) {
                    const range = bounds(factory.stock);
                    if (range) factory.stock = fromBounds(...range.map(value => Math.min(state.settings.storageCap,
                        value + state.settings.production)), { source: factory.stock.source, projected: true, ...boundary });
                    else factory.stock = { ...factory.stock, projected: true, ...boundary };
                }
                return { type: 'advance', income: effective.apIncome };
            }
            default: throw new Error('Unsupported planning command.');
        }
    }

    function eliminate(state, target, now) {
        target.alive = false;
        target.stats.hp = { ...exact(0, target.stats.hp.source), projected: true, ...now };
        target.stats.ap = { ...exact(0, target.stats.ap.source), projected: true, ...now };
        let cache = tileAt(state.loot, target.position);
        if (!cache) cache = { ...target.position, wood: exact(0), metal: exact(0) };
        for (const field of ['wood', 'metal']) {
            const a = bounds(cache[field]);
            const b = bounds(target.stats[field]);
            cache[field] = a && b ? fromBounds(a[0] + b[0], a[1] + b[1], { source: 'assumed', projected: true, ...now })
                : { ...unknown(), knownDelta: (cache[field].knownDelta || a?.[0] || 0) + (target.stats[field].knownDelta || b?.[0] || 0), ...now };
            target.stats[field] = { ...exact(0), projected: true, ...now };
        }
        if (!state.loot.includes(cache) && (bounds(cache.wood)?.[1] !== 0 || bounds(cache.metal)?.[1] !== 0)) state.loot.push(cache);
        for (const factory of state.factories) if (factory.owner === target._id) factory.owner = null;
        const survivors = state.players.filter(player => player.alive);
        if (survivors.length <= 1) {
            state.finished = true;
            state.winner = survivors[0]?._id || null;
        }
    }

    function neutralCollection(state, actor, candidates, now, event, bulk) {
        require(actor._id === state.self || state.stage === 'opening' || state.industry.projected === true,
            'This actor’s current-round entitlement is unknown. Advance the scenario to reset it.');
        const sites = candidates.filter(site => site?.operational && site.owner === null
            && inRange(actor.position, site, rules.collectionRange(rules.effectiveSettings(state.settings,state.law)))
            && rules.allowance(state.industry, state.round, state.settings, site, actor._id) > 0);
        require(sites.length, bulk ? 'No neutral factories in range have personal allowance left.'
            : 'Choose a neutral factory in range with personal allowance left.');
        event.collected = sites.map(site => ({ x: site.x, y: site.y, resource: site.resource, amount: 1 }));
        return () => {
            for (const site of sites) {
                actor.stats[site.resource] = shift(actor.stats[site.resource], 1, now);
                rules.claim(state.industry, actor._id, site);
            }
        };
    }

    function action(state, command, info, legacyGive) {
        const actor = find(state, command.actor);
        require(!state.finished, 'This hypothetical game is finished.');
        require(actor?.alive && actor.position, 'Select a living acting participant.');
        const settings = rules.effectiveSettings(state.settings,state.law);
        const from = { ...actor.position };
        const target = find(state, command.target);
        const tile = command.tile ? position(state, command.tile) : from;
        const here = same(tile, from);
        const factory = tileAt(state.factories, tile);
        const fort = fortAt(state, from);
        const now = mark(state);
        const event = { type: command.type, actor: actor._id, from, tile, cost: info.cost, assumptions: info.assumptions };
        let effect = () => {};

        function assume(player, field, min, max) {
            const previous = player.stats[field];
            const value = narrow(previous, min, max, now);
            info.assumptions.push({ actor: player._id, field, previous, value });
            player.stats[field] = value;
        }
        function chooseTarget() {
            require(target?.alive && target !== actor, 'Select another living participant.');
            event.target = target._id;
            event.tile = { ...target.position };
        }
        switch (command.type) {
            case 'move': {
                require(Array.isArray(command.path) && command.path.length > 0 && command.path.length <= 4096, 'Provide a movement path.');
                let previous = from;
                const steps = [];
                for (const raw of command.path) {
                    const next = position(state, raw);
                    require(Math.abs(previous.x - next.x) + Math.abs(previous.y - next.y) === 1, 'Use orthogonal movement.');
                    require(!livingAt(state, next, actor), 'A living participant occupies that tile.');
                    require(raw.buildBridge === undefined || typeof raw.buildBridge === 'boolean', 'Invalid bridge option.');
                    const cost = rules.stepCost(settings, terrain(state, next), raw.buildBridge);
                    require(cost, 'A bridge can only be built while entering a river tile.');
                    info.cost.ap += cost.ap;
                    info.cost.wood += cost.wood;
                    if (raw.buildBridge) changeTerrain(state, next, 'B');
                    steps.push({ ...next, buildBridge: Boolean(raw.buildBridge), cost });
                    const site = tileAt(state.factories, next);
                    if (site?.operational) site.owner = actor._id;
                    previous = next;
                }
                event.steps = steps;
                event.tile = previous;
                effect = () => { actor.position = previous; };
                break;
            }
            case 'attack': {
                chooseTarget();
                const distance = Math.hypot(from.x - target.position.x, from.y - target.position.y);
                const reach = effectiveBounds(state, actor);
                require(reach, 'Estimate the acting player’s range in Upgrades.');
                require(distance <= reach[1], 'Target is out of estimated range.');
                const blocker = rules.shotBlocker(state.players, from, target.position);
                require(!blocker, 'Line of fire blocked by ' + blocker?.name + '.');
                if (distance > reach[0]) {
                    const bonus = reach[0] - bounds(actor.stats.range)[0];
                    assume(actor, 'range', Math.ceil(distance - bonus), settings.maxRange);
                }
                require(Number.isSafeInteger(command.amount) && command.amount > 0, 'Enter a positive whole attack amount.');
                const defense = fortAt(state, target.position);
                require(defense !== null, 'Resolve the target tile’s unknown fortification in Intelligence.');
                info.cost.ap = command.amount * settings.attackCost;
                const damage = command.amount * settings.attackDamage;
                require(Number.isSafeInteger(damage), 'Damage exceeds supported bounds.');
                const hp = bounds(target.stats.hp);
                const unabsorbed = Math.max(0, damage - defense);
                if (unabsorbed > 0) require(hp, 'Estimate the target’s HP in Intelligence.');
                if (hp && hp[0] <= unabsorbed && hp[1] > unabsorbed) {
                    info.outcomes = [
                        { id: 'eliminate', label: 'Eliminate if HP is ' + hp[0] + '–' + unabsorbed },
                        { id: 'survive', label: 'Survive at starting HP ' + (unabsorbed + 1) + '–' + hp[1] + ' → HP 1–' + (hp[1] - unabsorbed) }
                    ];
                    if (command.outcome === 'eliminate') assume(target, 'hp', hp[0], unabsorbed);
                    if (command.outcome === 'survive') assume(target, 'hp', unabsorbed + 1, hp[1]);
                }
                event.damage = damage;
                effect = () => {
                    if (defense) state.forts[key(target.position)] = Math.max(0, defense - damage);
                    if (!unabsorbed) return;
                    if (bounds(target.stats.hp)[1] <= unabsorbed) eliminate(state, target, now);
                    else target.stats.hp = shift(target.stats.hp, -unabsorbed, now);
                };
                break;
            }
            case 'transferBundle': {
                chooseTarget();
                if (legacyGive) {
                    require(inRange(from, target.position, settings.transferRange), 'Recipient is outside the saved transfer radius.');
                } else {
                    const reach = effectiveBounds(state, actor);
                    require(reach, 'Estimate the acting participant’s range before giving.');
                    require(inRange(from, target.position, reach[1]), 'Recipient is outside estimated Give reach.');
                    require(inRange(from, target.position, reach[0]), 'Narrow the acting participant’s range estimate to confirm this Give.');
                }
                const amounts = rules.bundleAmounts(command.amounts);
                require(amounts, 'Enter at least one positive whole transfer amount.');
                require(state.law?.bill !== 'embargo' || (!amounts.wood && !amounts.metal), 'The materials embargo allows AP-only bundles.');
                Object.assign(info.cost, amounts);
                event.amounts = amounts;
                effect = () => {
                    const changes = [];
                    for (const [field, amount] of Object.entries(amounts)) {
                        target.stats[field] = shift(target.stats[field], amount, now);
                        const next = bounds(target.stats[field]);
                        changes.push(field.toUpperCase() + ' ' + (next ? (next[0] === next[1] ? next[0] : next.join('–'))
                            : '? (known delta ' + target.stats[field].knownDelta + ')'));
                    }
                    info.recipient = target.name + ' · ' + changes.join(' · ');
                };
                break;
            }
            case 'upgrade': {
                const range = bounds(actor.stats.range);
                require(range && range[0] === range[1], 'Set an exact starting range in Upgrades before paying for an upgrade.');
                require(range[0] < settings.maxRange, 'Permanent range is at its cap.');
                info.cost.ap = rules.upgradePrice(settings, range[0]);
                effect = () => { actor.stats.range = shift(actor.stats.range, 1, now); };
                break;
            }
            case 'heal': {
                const hp = bounds(actor.stats.hp);
                require(hp && hp[1] < settings.maxHp, 'Healing requires known HP below the cap throughout the estimate.');
                Object.assign(info.cost, { ap: settings.healAp, metal: settings.healMetal });
                effect = () => { actor.stats.hp = shift(actor.stats.hp, 1, now); };
                break;
            }
            case 'buildFort':
                require(land(terrain(state, from)) && fort === 0, 'Resolve fortification and choose unfortified land.');
                Object.assign(info.cost, { ap: settings.fortAp, wood: settings.fortWood });
                effect = () => { state.forts[key(from)] = 1; };
                break;
            case 'demolishFort':
                require(fort > 0, 'The acting player must occupy a known fortification.');
                info.cost.ap = settings.fortDemolishAp;
                effect = () => { state.forts[key(from)] = 0; };
                break;
            case 'demolishBridge':
                require(inRange(from, tile, 1) && terrain(state, tile) === 'B' && !livingAt(state, tile, actor), 'Choose an open adjacent bridge or the bridge under the actor.');
                info.cost.ap = settings.demolishBridgeAp;
                effect = () => changeTerrain(state, tile, 'R');
                break;
            case 'collectFactory': {
                if (state.economyVersion === rules.INDUSTRY_VERSION) {
                    effect = neutralCollection(state, actor, [factory], now, event, false);
                    break;
                }
                require(factory?.operational && factory.owner === actor._id && inRange(from, tile, rules.collectionRange(settings)), 'Choose an owned operational factory in collection range.');
                const stock = bounds(factory.stock);
                require(stock && stock[0] === stock[1] && stock[0] > 0, 'Set the selected factory’s stock to a known positive amount.');
                effect = () => {
                    actor.stats[factory.resource] = shift(actor.stats[factory.resource], stock[0], now);
                    factory.stock = { ...exact(0), projected: true, ...now };
                };
                break;
            }
            case 'collectAllFactories': {
                if (state.economyVersion === rules.INDUSTRY_VERSION) {
                    effect = neutralCollection(state, actor, state.factories, now, event, true);
                    break;
                }
                const inReach = state.factories.filter(site => site.operational && site.owner === actor._id
                    && inRange(from, site, rules.collectionRange(settings)));
                const stocks = inReach.map(site => [site, bounds(site.stock)]);
                require(stocks.every(([, stock]) => stock && stock[0] === stock[1]),
                    'Resolve uncertain stock for the owned factories in reach before collecting all.');
                const available = stocks.filter(([, stock]) => stock[0] > 0);
                require(available.length, 'No owned factories in collection range have stock ready.');
                event.collected = available.map(([site, stock]) => ({ x: site.x, y: site.y, resource: site.resource, amount: stock[0] }));
                effect = () => {
                    for (const [site, stock] of available) {
                        actor.stats[site.resource] = shift(actor.stats[site.resource], stock[0], now);
                        site.stock = { ...exact(0), projected: true, ...now };
                    }
                };
                break;
            }
            case 'demolishFactory':
                require(here && factory?.operational, 'Stand on an operational factory.');
                info.cost.ap = settings.demolishFactoryAp;
                effect = () => Object.assign(factory, { operational: false, owner: null, stock: exact(0) });
                break;
            case 'rebuildFactory':
                require(here && factory && !factory.operational, 'Stand on a disabled factory.');
                Object.assign(info.cost, { ap: settings.rebuildFactoryAp, wood: settings.rebuildFactoryWood, metal: settings.rebuildFactoryMetal });
                effect = () => Object.assign(factory, { operational: true, owner: actor._id, stock: exact(0) });
                break;
            case 'collectDrop': {
                const drop = state.drops?.find(item => item.id === command.drop);
                require(drop, 'Choose a known supply drop.');
                const status = dropStatus(drop,state.round);
                require(status !== 'announced', 'This drop arrives at R' + drop.arrival + '.');
                require(status !== 'expired', 'This drop has expired.');
                require(status !== 'claimed', 'This drop has already been collected.');
                const site = position(state,drop.tile);
                require(inRange(from,site,1), 'Move within one tile of the supply drop.');
                Object.assign(event,{ drop:drop.id, tile:site, reward:{ ...drop.reward } });
                effect = () => {
                    for (const [field, amount] of Object.entries(drop.reward)) {
                        actor.stats[field] = shift(actor.stats[field],amount,now);
                    }
                    drop.claimed = true;
                };
                break;
            }
            case 'collectLoot': {
                const cache = tileAt(state.loot, from);
                require(cache, 'Occupy a loot cache.');
                const amounts = ['wood', 'metal'].map(field => [field, bounds(cache[field])]);
                require(amounts.every(([, range]) => range && range[0] === range[1]), 'Resolve both quantities in this loot cache first.');
                effect = () => {
                    for (const [field, amount] of amounts) actor.stats[field] = shift(actor.stats[field], amount[0], now);
                    state.loot.splice(state.loot.indexOf(cache), 1);
                };
                break;
            }
            default: throw new Error('Unknown hypothetical order.');
        }

        const pending = [];
        for (const [field, cost] of Object.entries(info.cost)) {
            require(Number.isSafeInteger(cost) && cost >= 0, 'Order cost exceeds supported bounds.');
            if (!cost) continue;
            const status = costStatus(actor.stats[field], cost);
            if (status === 'unknown' || status === 'unaffordable') pending.push({ field, status, cost });
            if (status === 'conditional') assume(actor, field, cost, Number.MAX_SAFE_INTEGER);
        }
        const failure = pending.find(item => item.status === 'unaffordable') || pending[0];
        if (failure) {
            if (pending.length === 1 && failure.field === 'ap' && failure.status === 'unaffordable'
                && (command.type !== 'transferBundle' || info.assumptions.every(item => item.field === 'ap'))) {
                info.forecast = estimates.forecast(actor.stats.ap, failure.cost, state.round, settings.apIncome, state.pending.apIncome);
            }
            info.classification = failure.status;
            throw new Error(failure.status === 'unknown' ? 'Estimate the acting player’s ' + failure.field.toUpperCase() + ' in Intelligence.'
                : 'Insufficient projected ' + failure.field.toUpperCase() + '.');
        }
        require(!info.outcomes || info.outcomes.some(option => option.id === command.outcome), 'Choose a compatible survival outcome.');
        for (const [field, cost] of Object.entries(info.cost)) actor.stats[field] = shift(actor.stats[field], -cost, now);
        effect();
        info.after = Object.fromEntries(Object.keys(info.cost).map(field => [field, actor.stats[field]]));
        return event;
    }

    const actionTypes = new Set(['move', 'attack', 'transferBundle', 'upgrade', 'heal', 'buildFort', 'demolishFort',
        'demolishBridge', 'collectFactory', 'collectAllFactories', 'demolishFactory', 'rebuildFactory', 'collectLoot', 'collectDrop']);

    function run(state, command, preview = false) {
        return simulate(state, command, preview, false);
    }

    function simulate(state, command, preview, legacyGive) {
        const draft = clone(state);
        const info = { assumptions: [], cost: { ap: 0, wood: 0, metal: 0 }, classification: 'guaranteed' };
        try {
            const event = actionTypes.has(command.type) ? action(draft, command, info, legacyGive) : edit(draft, command);
            info.classification = info.assumptions.length ? 'conditional' : 'guaranteed';
            require(preview || !info.assumptions.length || command.confirm === true, 'Confirm simulation under these assumptions.');
            if (event === false) return { ...info, state };
            draft.checkpoint++;
            draft.events.push({ ...event, round: draft.round, checkpoint: draft.checkpoint });
            return { ...info, event, state: draft };
        } catch (error) {
            if (info.classification === 'guaranteed') info.classification = info.outcomes ? 'conditional' : 'blocked';
            return { ...info, error: error.message };
        }
    }

    function replay(initial, commands) {
        return commands.reduce((state, command) => {
            // Give commands saved before effective reach use the radius recorded in the baseline.
            const savedRadius = command.type === 'transferBundle' && command.reach === undefined;
            const result = simulate(state, command, false, savedRadius);
            if (result.error) throw new Error(result.error);
            return result.state;
        }, clone(initial));
    }

    return { baseline, run, replay, effectiveBounds, fortAt, find, actionTypes, publicDrops, dropStatus, intelligenceEntries };
})(typeof module === 'undefined' ? bopEstimates : require('./bop-estimates'),
    typeof module === 'undefined' ? bopRules : require('./bop-rules'),
    typeof module === 'undefined' ? rangeRules : require('./range-rules'),
    typeof module === 'undefined' ? bopPath : require('./bop-path'));

if (typeof module !== 'undefined') module.exports = bopPlanner;
