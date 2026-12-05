const { createHash, randomBytes } = require('crypto');
const { GameError, isLand, key, position } = require('./map');
const { inRange } = require('../../public/js/game-engine/range-rules');
const rules = require('../../public/js/game-engine/bop-rules');

const bills = rules.councilBills;
const actorId = /^[a-f0-9]{24}$/;
const rewards = [
    [15, { wood:8, metal:2 }], [30, { wood:2, metal:8 }], [50, { wood:5, metal:5 }],
    [80, { ap:1, wood:3, metal:3 }], [95, { ap:2, wood:2, metal:2 }], [100, { ap:3 }]
];

function check(ok, message, status = 400) {
    if (!ok) throw new GameError(message, status);
}

function policy(input = {}, enabled = false) {
    check(input && typeof input === 'object' && !Array.isArray(input)
        && Object.entries(input).every(([name, value]) => ['enabled','events','collective','stats'].includes(name)
            && typeof value === 'boolean'), 'Invalid council policy.');
    return { enabled, events: true, collective: true, stats: false, ...input };
}

function initialize(state, options, seed = randomBytes(24).toString('hex')) {
    state.council = {
        version: 1, policy: options, seed, sequence: 0, dropIndex: 0, nextRegular: 3, cooldowns: {}, disabled: {}, sessionIndex:0,
        results: [], stats: {}, secret: {}
    };
}

function open(state) {
    const c = state.council;
    if (!c?.policy.enabled) return;
    const electorate = state.players.filter(p => p.hp === 0).map(p => p.id);
    if (!c.jury) {
        c.jury = { closes:state.roundNumber + 1, electorate, pool:Math.min(3, Math.floor(electorate.length / 3)) };
        if (c.jury.pool) result(state,{ type:'juryOpened', closes:c.jury.closes });
    }
    if (!c.session) {
        c.session = { closes:state.roundNumber + 2, electorate, proposals:[], id:++c.sessionIndex };
        if (electorate.length >= 3) result(state,{ type:'legislationOpened', closes:c.session.closes });
    }
}

function result(state, event) {
    const outcomes = state.council.results;
    outcomes.push({ ...event, round: state.roundNumber });
    if (outcomes.length > 36) outcomes.shift();
}

function credit(actor, resources) {
    check(Object.entries(resources).every(([field, value]) => Number.isSafeInteger(actor[field] + value)),
        'The reward exceeds the supported reserve.');
    for (const [field, value] of Object.entries(resources)) actor[field] += value;
}

function award(state) {
    const c = state.council;
    const living = new Set(state.players.filter(p => p.hp > 0).map(p => p.id));
    const counts = new Map();
    for (const [juror, target] of Object.entries(c.secret.jury || {})) {
        if (c.jury.electorate.includes(juror) && living.has(target)) counts.set(target, (counts.get(target) || 0) + 1);
    }
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
    const grants = [...counts].map(([actor, count]) => ({
        actor, amount: Math.floor(count * c.jury.pool / total), remainder: count * c.jury.pool % total
    })).sort((a,b) => b.remainder - a.remainder);
    let left = c.jury.pool - grants.reduce((sum, row) => sum + row.amount, 0);
    for (let index = 0; left && index < grants.length;) {
        const group = grants.filter(row => row.remainder === grants[index].remainder);
        if (!group[0].remainder || group.length > left) break;
        for (const row of group) row.amount++;
        left -= group.length;
        index += group.length;
    }
    const awards = grants.filter(row => row.amount > 0).map(({ actor, amount }) => ({ actor, amount }));
    for (const { actor, amount } of awards) {
        const player = state.players.find(p => p.id === actor);
        const available = Math.min(amount, Number.MAX_SAFE_INTEGER - player.ap);
        player.ap += available;
        awards.find(row => row.actor === actor).amount = available;
    }
    if (c.jury.pool) result(state, { type:'jury', awards:awards.filter(row => row.amount) });
    delete c.secret.jury;
    delete c.jury;
}

function schedule(state) {
    const c = state.council;
    const arrival = Math.max(state.roundNumber + 2, c.drop && !c.drop.claimed ? c.drop.expires : 0);
    if (arrival > state.roundNumber + 2 || (!c.shipments && c.nextRegular > arrival)) return;
    const shipment = Boolean(c.shipments);
    if (shipment) c.shipments--;
    else c.nextRegular = arrival + 3;
    const digest = createHash('sha256').update(c.seed + ':' + c.dropIndex++).digest();
    const occupied = new Set(state.players.filter(p => p.hp > 0).map(p => key(p.position)));
    const sites = new Set(state.map.factories.map(key));
    const land = state.map.terrainRows.flatMap((row,y) => [...row].flatMap((terrain,x) =>
        isLand(terrain) && !occupied.has(key({x,y})) ? [{x,y}] : []));
    const preferred = land.filter(tile => !sites.has(key(tile)));
    const choices = preferred.length ? preferred : land;
    if (!choices.length) return;
    const tile = choices[digest.readUInt32BE(0) % choices.length];
    const reward = rewards.find(([threshold]) => digest.readUInt32BE(4) % 100 < threshold)[1];
    c.upcoming = { id: c.dropIndex, tile, reward, arrival, expires: arrival + 3,
        ...(shipment ? { shipment:true } : {}) };
    result(state, { type:'dropAnnounced', drop:c.upcoming });
}

function enact(state) {
    const c = state.council;
    const { electorate, proposals } = c.session;
    const votes = Object.entries(c.secret.legislation || {});
    const qualified = proposals.flatMap(proposal => {
        const bill = bills[proposal.bill];
        const support = votes.filter(([juror, id]) => electorate.includes(juror) && id === proposal.id).length;
        const enough = bill.min === 6 ? support * 3 >= electorate.length * 2 : support * 2 > electorate.length;
        const targetValid = !proposal.target || state.players.some(p => p.id === proposal.target && p.hp > 0);
        return !c.active && electorate.length >= bill.min && enough && targetValid
            && !c.disabled[proposal.bill] && (c.cooldowns[bill.group || proposal.bill] || 0) <= state.roundNumber
            && (proposal.bill !== 'shipment' || c.policy.events) ? [{ proposal, support }] : [];
    }).sort((a,b) => b.support - a.support);
    const first = qualified[0];
    if (first && first.support !== qualified[1]?.support) {
        const { proposal } = first;
        const { duration, cooldown, group } = bills[proposal.bill];
        if (duration) c.active = { bill:proposal.bill, expires:state.roundNumber + duration };
        if (proposal.bill === 'appropriation') {
            const actor = state.players.find(p => p.id === proposal.target);
            actor[proposal.material] += Math.min(4, Number.MAX_SAFE_INTEGER - actor[proposal.material]);
        }
        if (proposal.bill === 'shipment') c.shipments = (c.shipments || 0) + 1;
        c.cooldowns[group || proposal.bill] = state.roundNumber + duration + cooldown;
        result(state, { type:'enacted', bill:proposal.bill, expires:c.active?.expires });
    } else if (proposals.length) result(state, { type:'legislationClosed' });
    delete c.session;
    delete c.secret.legislation;
}

function cancelCollective(state) {
    const c = state.council;
    if (!c?.collective) return;
    delete c.collective;
    delete c.secret.collective;
    c.collectiveAfter = state.roundNumber + 1;
    result(state, { type:'collectiveCancelled' });
}

function boundary(state) {
    const c = state.council;
    if (!c?.policy.enabled) return;
    const round = state.roundNumber;
    if (c.active?.expires <= round) {
        result(state, { type:'expired', bill:c.active.bill });
        delete c.active;
    }
    if (c.jury?.closes <= round) award(state);
    if (c.session?.closes <= round) enact(state);
    if (c.collective?.closes <= round) {
        const { electorate } = c.collective;
        const passed = electorate.every(id => c.secret.collective?.[id] === true);
        result(state, { type:passed ? 'collectivePassed' : 'collectiveFailed' });
        delete c.collective;
        delete c.secret.collective;
        if (passed) {
            state.status = 'finished';
            state.winners = electorate;
            state.winner = null;
            state.nextRoundAt = null;
            state.sessionCheckAt = null;
            return;
        }
        c.collectiveAfter = round + 1;
    }
    if (c.drop?.expires <= round) {
        result(state, { type:'dropExpired' });
        delete c.drop;
    }
    if (c.upcoming?.arrival <= round) {
        c.drop = c.upcoming;
        delete c.upcoming;
    }
    if (!c.upcoming && c.policy.events) schedule(state);
    open(state);
}

function operate(state, actor, input) {
    const c = state.council;
    check(c?.policy.enabled && state.status === 'active', 'Council is closed.', 409);
    check(actor, 'Council unavailable.', 404);
    const alive = actor.hp > 0;
    const { action } = input;
    if (action === 'collectivePropose') {
        const eligible = state.players.filter(p => p.hp > 0).map(p => p.id);
        check(alive && c.policy.collective && !c.collective && (c.collectiveAfter || 0) <= state.roundNumber
            && eligible.length > 1 && eligible.length * 2 <= state.players.length, 'Collective victory is unavailable.', 409);
        c.collective = { electorate:eligible, closes: state.roundNumber + 1 };
        return { details: {}, public: {} };
    }
    if (action === 'proposal') {
        const session = c.session;
        const bill = Object.hasOwn(bills, input.bill) && bills[input.bill];
        check(!alive && session?.electorate.includes(actor.id) && bill && session.electorate.length >= bill.min
            && !c.disabled[input.bill] && (c.cooldowns[bill.group || input.bill] || 0) <= session.closes
            && !session.proposals.some(item => item.proposer === actor.id), 'This bill is not available to this juror.', 409);
        const title = typeof input.title === 'string' ? input.title.trim() : '';
        const argument = typeof input.argument === 'string' ? input.argument.trim() : '';
        check(title && title.length <= 80 && argument.length <= 600, 'Enter a title and an argument of up to 600 characters.');
        const targeted = input.bill === 'appropriation';
        check(targeted ? state.players.some(p => p.id === input.target && p.hp > 0) && ['wood','metal'].includes(input.material)
            : input.target === undefined && input.material === undefined, 'Invalid bill target or material.');
        const id = createHash('sha256').update(c.seed + ':proposal:' + session.id + ':' + actor.id).digest('hex').slice(0,24);
        const proposal = { id, proposer:actor.id, bill:input.bill, title, argument,
            ...(targeted ? { target:input.target, material:input.material } : {}) };
        session.proposals.push(proposal);
        return { details: { proposal:proposal.id }, public: {} };
    }
    const type = Object.hasOwn(ballotTypes,action) && ballotTypes[action];
    check(typeof type === 'string', 'Unknown council command.');
    const window = c[type === 'legislation' ? 'session' : type];
    check(window?.electorate.includes(actor.id) && alive === (type === 'collective') && input.closes === window.closes,
        'This ballot is closed to this actor.', 409);
    const { choice } = input;
    const valid = type === 'collective' ? typeof choice === 'boolean' : type === 'jury'
        ? c.jury.pool > 0 && state.players.some(p => p.id === choice && p.hp > 0)
        : window.proposals.some(proposal => proposal.id === choice);
    check(choice === null || valid, 'Invalid ballot choice.');
    (c.secret[type] ||= {})[actor.id] = choice;
    return {};
}

function administer(state, input) {
    const c = state.council;
    check(c && ['lobby','active','paused'].includes(state.status), 'Council controls are unavailable.', 409);
    switch (input.action) {
        case 'councilPolicy': {
            const next = policy(input.policy, c.policy.enabled);
            check(state.status === 'lobby' || !Object.hasOwn(input.policy || {},'stats')
                || next.stats === c.policy.stats, 'Postgame disclosures must be chosen before start.', 409);
            c.policy = { ...c.policy, ...Object.fromEntries(Object.keys(input.policy || {}).map(key => [key,next[key]])) };
            if (!c.policy.enabled) {
                delete c.jury;
                delete c.session;
                delete c.active;
                c.secret = {};
            }
            if (!c.policy.enabled || !c.policy.collective) cancelCollective(state);
            if (!c.policy.enabled || !c.policy.events) {
                delete c.drop;
                delete c.upcoming;
                c.shipments = 0;
            }
            if (state.startedAt !== null && c.policy.enabled && !c.jury) open(state);
            break;
        }
        case 'councilBill':
            check(Object.hasOwn(bills, input.bill) && typeof input.disabled === 'boolean', 'Choose a bill and its status.');
            c.disabled[input.bill] = input.disabled;
            if (input.disabled && c.active?.bill === input.bill) delete c.active;
            break;
        case 'councilCancel':
            if (input.target === 'collective') cancelCollective(state);
            else if (input.target === 'legislation') { delete c.session; delete c.secret.legislation; open(state); }
            else if (input.target === 'drop') { delete c.drop; delete c.upcoming; }
            else if (input.target === 'law') delete c.active;
            else throw new GameError('Choose a council event to cancel.');
            break;
        case 'councilShipment':
            check(c.policy.enabled && c.policy.events && (c.shipments || 0) < 3, 'Shipments are unavailable.');
            c.shipments = (c.shipments || 0) + 1;
            break;
        case 'councilDropFixture': {
            check(state.mode === 'sandbox' && state.players.every(p => p.fictional && p.user === null)
                && state.status === 'active' && c.policy.enabled && c.policy.events, 'Use an isolated fictional sandbox with supply drops enabled.');
            const tile = position(state.map, input.tile);
            check(isLand(state.map.terrainRows[tile.y][tile.x]), 'Choose a land tile.');
            const reward = rewards[input.reward]?.[1];
            check(Number.isInteger(input.reward) && reward, 'Choose a known reward.');
            if (c.drop || c.upcoming) result(state, { type:'dropCancelled' });
            delete c.drop;
            c.upcoming = { id: ++c.dropIndex, tile, reward, arrival:state.roundNumber+2, expires:state.roundNumber+5 };
            c.nextRegular = c.upcoming.expires;
            result(state, { type:'dropAnnounced', drop:c.upcoming });
            break;
        }
        default: throw new GameError('Unknown council control.');
    }
    return { control: input.action, policy:c.policy, ...(input.bill ? { bill:input.bill, disabled:input.disabled } : {}) };
}

function collect(state, actor) {
    const c = state.council;
    const drop = c?.drop;
    check(c?.policy.enabled && c.policy.events && drop && !drop.claimed && drop.arrival <= state.roundNumber
        && state.roundNumber < drop.expires, 'There is no available supply drop.', 409);
    check(inRange(actor.position, drop.tile, 1), 'Move within one tile of the supply drop.');
    credit(actor, drop.reward);
    drop.claimed = true;
    stat(state, actor, { drops:1 });
    return { details: { tile:drop.tile, reward:drop.reward } };
}

function stat(state, actor, increments) {
    const c = state.council;
    if (!c) return;
    const stats = c.stats[actor.id] ||= {};
    for (const [name, value] of Object.entries(increments)) {
        stats[name] = Math.min(Number.MAX_SAFE_INTEGER, (stats[name] || 0) + value);
    }
}

function view(state, actor) {
    const c = state.council;
    if (!c) return undefined;
    const id = actor?.id;
    const { jury, session, collective } = c;
    return { policy:c.policy, active:c.active, drop:c.drop, upcoming:c.upcoming, cooldowns:c.cooldowns, disabled:c.disabled,
        results:c.results, collectiveAfter:c.collectiveAfter,
        jury:jury && { closes:jury.closes, pool:jury.pool, size:jury.electorate.length, eligible:jury.electorate.includes(id), own:c.secret.jury?.[id] },
        session:session && { closes:session.closes, size:session.electorate.length, proposals:session.proposals,
            eligible:session.electorate.includes(id), own:c.secret.legislation?.[id] },
        collective:collective && { closes:collective.closes, eligible:collective.electorate.includes(id), own:c.secret.collective?.[id] },
        report:state.status === 'finished' && c.policy.stats ? c.stats : undefined };
}

function forObserver(state) {
    if (!state.council) return state;
    const { councilSeed, ...opening } = state.sandboxOpening || {};
    return { ...state, council:view(state), ...(state.sandboxOpening ? { sandboxOpening:opening } : {}) };
}

function validateSecret(state, secret) {
    const c = state.council;
    check(c?.version === 1 && secret && Object.keys(secret).every(type => ['jury','legislation','collective'].includes(type)),
        'Invalid council backup.');
    for (const [type, votes] of Object.entries(secret)) {
        const electorate = c[type === 'legislation' ? 'session' : type]?.electorate;
        check(votes && typeof votes === 'object' && !Array.isArray(votes) && Object.entries(votes).every(([id, choice]) =>
            electorate?.includes(id) && (choice === null || (type === 'collective' ? typeof choice === 'boolean'
                : actorId.test(choice) && (type === 'jury' ? state.players.some(p => p.id === choice)
                    : c.session.proposals.some(item => item.id === choice))))), 'Invalid council ballot backup.');
    }
}

const ballotTypes = Object.freeze({ juryVote:'jury', billVote:'legislation', collectiveVote:'collective' });
const privateActions = new Set(Object.keys(ballotTypes));
module.exports = { policy, initialize, open, boundary, operate, administer, collect, cancelCollective, stat, view,
    forObserver, validateSecret, privateActions };
