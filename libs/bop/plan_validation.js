const { GameError, makeMap, position, key } = require('./map');
const { DEFAULTS, validateSettings, BOUNDARY_KEYS, INDUSTRY_VERSION } = require('./settings');
const { fields, normalize } = require('../../public/js/game-engine/bop-estimates');
const { councilBills } = require('../../public/js/game-engine/bop-rules');
const planner = require('../../public/js/game-engine/bop-planner');

const MAX_PLANS = 20;
const MAX_COMMANDS = 500;
const MAX_BYTES = 256 * 1024;
const ID = /^[a-f0-9]{24}$/;

function check(value, message) {
    if (!value) throw new GameError(message);
}
function object(value, keys, label) {
    check(value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).every(name => keys.includes(name)), 'Invalid ' + label + ' fields.');
}
function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
    return Number.isSafeInteger(value) && value >= min && value <= max;
}

const coordinate = (map, point, step = false) => {
    object(point, step ? ['x', 'y', 'buildBridge'] : ['x', 'y'], 'coordinate');
    position(map, point);
};

function estimate(value, field, settings, alive, fallback, allowMeta = true) {
    // Older scalar/null shapes need no game-derived defaults on load.
    let input = value === null ? { kind: 'unknown' } :
        typeof value === 'number' ? { kind: 'exact', value } : value;
    const meta = ['source', 'projected', 'round', 'checkpoint', 'knownDelta'];
    object(input, ['kind', 'value', 'min', 'max', ...(allowMeta ? meta : [])], 'estimate');
    const keys = input.kind === 'exact' ? ['value'] : input.kind === 'interval' ? ['min', 'max'] : [];
    check(['exact', 'interval', 'unknown'].includes(input.kind)
        && Object.keys(input).every(k => k === 'kind' || keys.includes(k) || (allowMeta && meta.includes(k))),
        'Invalid ' + field + ' estimate shape.');
    const source = input.source ?? fallback;
    check(['unknown', 'assumed', 'observed'].includes(source), 'Invalid estimate provenance.');
    if (input.knownDelta !== undefined) check(input.kind === 'unknown' && integer(input.knownDelta, -Number.MAX_SAFE_INTEGER), 'Invalid known delta.');
    if (input.projected !== undefined) check(typeof input.projected === 'boolean', 'Invalid projection.');
    for (const name of ['round', 'checkpoint']) if (input[name] !== undefined) check(integer(input[name]), 'Invalid estimate checkpoint.');
    try {
        return normalize(input, field, settings, alive, Object.fromEntries(
            [['source', source], ...meta.slice(1).filter(name => input[name] !== undefined).map(name => [name, input[name]])]
        ));
    } catch (error) { throw new GameError(error.message); }
}

function estimateValues(values,settings,strict=true) {
    object(values,fields,'grouped estimates');
    return Object.fromEntries(Object.entries(values).map(([field,input])=>{
        if (strict) check(input && typeof input==='object','Choose an estimate type for '+field+'.');
        const {source,...value} = estimate(input,field,settings,true,'assumed',false);
        return [field,value];
    }));
}

function validateBaseline(value, game, owner, controller, historical) {
    object(value, ['baseRevision', 'settingsVersion', 'round', 'checkpoint', 'self', 'stage', 'size', 'terrainRows',
        'settings', 'law', 'pending', 'timingVersion', 'clockMode', 'epoch', 'economyVersion', 'industry', 'finished', 'winner', 'events', 'annotations', 'forts', 'players', 'factories', 'loot', 'drops'], 'baseline');
    check(Array.isArray(value.events) && !value.events.length && value.checkpoint === 0
        && (!value.annotations || !Object.keys(value.annotations).length)
        && ['snapshot', 'opening', 'starting'].includes(value.stage) && typeof value.finished === 'boolean'
        && integer(value.round) && integer(value.baseRevision) && integer(value.settingsVersion, 1), 'Invalid baseline metadata.');
    object(value.size, ['width', 'height'], 'map size');
    check(Array.isArray(value.factories), 'Invalid factories.');
    check(!game.size || (game.size.width === value.size.width && game.size.height === value.size.height), 'Invalid baseline dimensions.');
    const map = makeMap({ ...value.size, terrainRows: value.terrainRows, resourceSites: value.factories });
    check(value.economyVersion === game.bop.economyVersion, 'Invalid baseline economy.');
    const settings = validateSettings(value.settings, {}, false, value.timingVersion, value.economyVersion);
    check(Object.keys(DEFAULTS).every(k => Object.hasOwn(settings, k) || ['upgradeCostStep', 'factoryCollectionRange', 'startingWood', 'startingMetal'].includes(k)),
        'Incomplete public baseline settings.');
    check([undefined,2].includes(value.timingVersion) && [undefined,'manual','timed','session','daily'].includes(value.clockMode)
        && (value.epoch === undefined || integer(value.epoch,1)), 'Invalid baseline timing or epoch.');
    if (value.law !== undefined) {
        object(value.law, ['bill','expires','modifier'], 'temporary law');
        check(Object.hasOwn(councilBills,value.law.bill) && integer(value.law.expires,value.round+1,value.round+12)
            && councilBills[value.law.bill].duration > 0, 'Invalid temporary law.');
        if (value.law.modifier !== undefined) {
            const base = councilBills[value.law.bill];
            const modifier = value.law.modifier;
            object(modifier,['changes','range'],'temporary law modifier');
            if (modifier.changes !== undefined) {
                object(modifier.changes,Object.keys(base.changes || {}),'temporary law prices');
                check(Object.values(modifier.changes).every(delta=>integer(delta,-10,10)),'Invalid price modifier.');
            }
            if (modifier.range !== undefined) check(base.range && integer(modifier.range,-10,10),'Invalid range modifier.');
        }
    }
    object(value.pending, [...BOUNDARY_KEYS], 'pending rules');
    validateSettings(value.pending, settings, false, value.timingVersion, value.economyVersion);
    const players = new Map(game.bop.players.map(p => [p.id, p]));
    const self = players.get(value.self);
    const authorized = controller ? game.bop.mode === 'sandbox' && self?.fictional === true && self.user === null
        && integer(value.epoch,1,game.bop.epoch) : self?.user === owner;
    check(authorized && Array.isArray(value.players) && value.players.length <= players.size, 'Invalid baseline members.');
    check(value.winner === null || players.has(value.winner), 'Invalid winner.');
    const ids = new Set();
    const tiles = new Set();
    const historicalLabels = new Map(historical?.players?.map(actor=>[actor._id,actor.name]));
    const actors = value.players.map(actor => {
        object(actor, ['_id', 'name', 'color', 'position', 'alive', 'stats'], 'actor');
        const live = players.get(actor._id);
        check(live && !ids.has(actor._id) && typeof actor.alive === 'boolean', 'Invalid baseline player.');
        ids.add(actor._id);
        if (actor.position !== null) coordinate(map, actor.position);
        if (actor.alive) {
            check(actor.position && !tiles.has(key(actor.position)), 'Living positions overlap.');
            tiles.add(key(actor.position));
        }
        object(actor.stats, fields, 'reserve');
        const stats = Object.fromEntries(fields.map(field => {
            const entry = estimate(actor.stats[field], field, settings, actor.alive, 'assumed');
            check(actor._id === value.self || controller && live.fictional && live.user === null || entry.source !== 'observed' || (field === 'hp' && !actor.alive && entry.value === 0),
                'An opponent cannot have private observed estimates.');
            return [field, entry];
        }));
        const name = historicalLabels.get(actor._id) ?? live.name;
        check(typeof name==='string' && name.length<=80, 'Invalid historical player name.');
        return { _id: actor._id, name, color: live.color, position: actor.position, alive: actor.alive, stats };
    });
    check(ids.has(value.self), 'Missing owning participant.');
    if (value.economyVersion === INDUSTRY_VERSION) {
        object(value.industry, ['round', 'claims', 'paid'], 'factory ledger');
        check(value.industry.round === value.round && integer(settings.neutralAllowance, 1, 10), 'Invalid neutral factory rules.');
        const authorized = controller ? [...players.values()].filter(actor=>actor.fictional && actor.user===null).map(actor=>actor.id) : [value.self];
        object(value.industry.claims,authorized,'personal claims');
        const sites = map.factories.map(key);
        for (const claims of Object.values(value.industry.claims)) {
            object(claims,sites,'claimed sites');
            check(Object.values(claims).every(amount=>integer(amount,1,10)),'Invalid personal factory entitlement.');
        }
        object(value.industry.paid,sites,'paid sites');
        check(Object.values(value.industry.paid).every(actor=>authorized.includes(actor)),'Invalid personal factory entitlement.');
    } else check(value.industry === undefined, 'Legacy plans do not track factory entitlements.');
    const factories = value.factories.map(site => {
        object(site, ['x', 'y', 'resource', 'operational', 'owner', 'stock'], 'factory');
        check(typeof site.operational === 'boolean' && (site.owner === null || ids.has(site.owner)), 'Invalid factory ownership.');
        const stock = estimate(site.stock, 'wood', settings, true, 'unknown');
        check(stock.kind === 'unknown' || (stock.value ?? stock.max) <= settings.storageCap, 'Invalid factory stock.');
        return { ...site, stock };
    });
    check(value.forts && typeof value.forts === 'object' && !Array.isArray(value.forts), 'Invalid fortifications.');
    for (const [name, durability] of Object.entries(value.forts)) {
        check(/^(0|[1-9]\d*),(0|[1-9]\d*)$/.test(name) && [0, 1].includes(durability), 'Invalid fortification.');
        const [x, y] = name.split(',').map(Number);
        position(map, { x, y });
    }
    check(Array.isArray(value.loot) && value.loot.length <= map.width * map.height, 'Invalid loot.');
    const loot = value.loot.map(cache => {
        object(cache, ['x', 'y', 'wood', 'metal'], 'loot');
        position(map, cache);
        return { x: cache.x, y: cache.y, wood: estimate(cache.wood, 'wood', settings, true, 'unknown'),
            metal: estimate(cache.metal, 'metal', settings, true, 'unknown') };
    });
    const drops = value.drops === undefined ? undefined : validateDrops(value.drops,map,value.stage,value.round);
    return { ...value, players: actors, settings, factories, loot, ...(drops === undefined ? {} : { drops }), annotations: {} };
}

function validateDrops(drops, map, stage, round) {
    check(Array.isArray(drops) && drops.length <= 2 && (stage === 'snapshot' || drops.length === 0), 'Invalid supply drop snapshot.');
    const seen = new Set();
    const limits = { ap:100, wood:100, metal:100 };
    return drops.map(drop => {
        object(drop,['id','tile','reward','arrival','expires','claimed','source'],'supply drop');
        coordinate(map,drop.tile);
        object(drop.reward,Object.keys(limits),'supply drop reward');
        check(integer(drop.id,1) && !seen.has(drop.id)
            && integer(drop.arrival,1,Math.min(Number.MAX_SAFE_INTEGER,round+24)) && integer(drop.expires) && integer(drop.expires-drop.arrival,1,12)
            && round < drop.expires && (!drop.claimed || round >= drop.arrival)
            && typeof drop.claimed === 'boolean' && drop.source === 'hypothetical'
            && Object.values(drop.reward).some(amount => amount > 0)
            && Object.entries(drop.reward).every(([field,amount]) => integer(amount,1,limits[field])),
        'Invalid supply drop snapshot.');
        seen.add(drop.id);
        return { id:drop.id,tile:{ ...drop.tile },
            reward:Object.fromEntries(Object.keys(limits).filter(field => Object.hasOwn(drop.reward,field))
                .map(field => [field,drop.reward[field]])),
            arrival:drop.arrival,expires:drop.expires,claimed:drop.claimed,source:'hypothetical' };
    });
}

const commandFields = {
    estimate: ['actor', 'field', 'value'], estimates: ['actor', 'values'], starting: ['actor'], eliminate: ['actor'], position: ['actor', 'tile'],
    importIntelligence: ['entries'],
    fort: ['tile', 'value'], stock: ['tile', 'value'], loot: ['tile', 'field', 'value'],
    annotate: ['tile', 'kind', 'text'], advance: [],
    move: ['actor', 'path', 'confirm'], attack: ['actor', 'target', 'amount', 'outcome', 'confirm'],
    transferBundle: ['actor', 'target', 'amounts', 'confirm', 'reach'],
    collectDrop: ['actor', 'drop', 'confirm']
};

function validatePlan(body, game, owner, controller = false, historical) {
    object(body, ['schemaVersion', 'name', 'notes', 'baseline', 'commands', 'parent', 'revision'], 'plan');
    check(Buffer.byteLength(JSON.stringify(body)) <= MAX_BYTES
        && [undefined, 1, 2].includes(body.schemaVersion)
        && typeof body.name === 'string' && body.name.trim().length > 0 && body.name.trim().length <= 80
        && typeof body.notes === 'string' && body.notes.length <= 4000
        && Array.isArray(body.commands) && body.commands.length <= MAX_COMMANDS, 'Plan exceeds limits or is invalid.');
    const initial = validateBaseline(body.baseline, game, owner, controller, historical);
    const commands = body.commands.map(command => {
        const keys = commandFields[command?.type] ?? (planner.actionTypes.has(command?.type) ? ['actor', 'tile', 'confirm'] : null);
        check(Array.isArray(keys), 'Unknown plan command.');
        object(command, ['type', ...keys], 'command');
        if (command.reach !== undefined) check(command.reach === 'effective', 'Invalid Give reach version.');
        if (command.type === 'collectDrop') check(integer(command.drop,1), 'Invalid supply drop ID.');
        if (Object.hasOwn(command, 'tile')) coordinate(initial.size, command.tile);
        if (command.path) {
            check(Array.isArray(command.path) && command.path.length <= 4096, 'Invalid path.');
            command.path.forEach(point => coordinate(initial.size, point, true));
        }
        if (command.type === 'estimates') {
            return { ...command, values:estimateValues(command.values,initial.settings,false) };
        }
        if (command.type === 'importIntelligence') {
            check(Array.isArray(command.entries) && command.entries.length>0
                && command.entries.length<initial.players.length,'Select valid intelligence import entries.');
            const entries = command.entries.map(record=>{
                object(record,['target','round','values','fieldRounds'],'intelligence import entry');
                check(typeof record.target==='string' && ID.test(record.target) && integer(record.round),'Invalid intelligence source.');
                const values=estimateValues(record.values,initial.settings);
                if (record.fieldRounds!==undefined) {
                    object(record.fieldRounds,Object.keys(values),'intelligence field rounds');
                    check(Object.values(record.fieldRounds).every(round=>integer(round)),'Invalid intelligence field round.');
                }
                return {...record,values};
            });
            return { ...command,entries };
        }
        if (['estimate', 'loot'].includes(command.type)) {
            const normalized = estimate(command.value, command.field, initial.settings, true, 'assumed', false);
            const { source, ...value } = normalized;
            return { ...command, value };
        }
        if (command.confirm !== undefined) check(typeof command.confirm === 'boolean', 'Invalid confirmation.');
        if (command.outcome !== undefined) check(['eliminate', 'survive'].includes(command.outcome), 'Invalid outcome.');
        return command;
    });
    let state;
    try { state = planner.replay(initial, commands); }
    catch (error) { throw new GameError('Plan replay rejected: ' + error.message); }
    const parent = body.parent ?? null;
    if (parent) {
        object(parent, ['id', 'name', 'round', 'checkpoint'], 'branch');
        check((parent.id === null || ID.test(parent.id)) && typeof parent.name === 'string' && parent.name.length <= 80
            && integer(parent.round) && integer(parent.checkpoint, 0, commands.length), 'Invalid branch metadata.');
    }
    return { schemaVersion: 2, name: body.name.trim(), notes: body.notes, baseline: initial, commands, parent,
        round: state.round, checkpoint: state.checkpoint };
}

module.exports = { MAX_PLANS, MAX_COMMANDS, MAX_BYTES, ID, validatePlan, estimateValues };
