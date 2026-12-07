const { createHash, randomBytes } = require('crypto');
const { GameError, isLand, key, position } = require('./map');
const { inRange } = require('../../public/js/game-engine/range-rules');
const rules = require('../../public/js/game-engine/bop-rules');

const bills = rules.councilBills;
const defaults = Object.freeze({ awardRatio:3,awardCap:3,minorJurors:3,majorJurors:6,minorPercent:50,majorPercent:0,
    sessionRounds:2,dropInterval:3,dropLifetime:3 });
const limits = { awardRatio:[1,25],awardCap:[0,20],minorJurors:[1,25],majorJurors:[1,25],
    minorPercent:[1,99],majorPercent:[0,100],sessionRounds:[2,12],dropInterval:[2,24],dropLifetime:[1,12] };
const config = c => ({ ...defaults,...c.rules });
const billFor = (c,id) => ({ ...bills[id],...c.rules?.bills?.[id] });
const eliminated = state => state.players.filter(player => player.hp === 0).map(player => player.id);
const electorateFor = (state,window) => window.version === 2 ? eliminated(state) : window.electorate;
const pool = (c,size) => c.policy.jury === false ? 0 : Math.min(config(c).awardCap,Math.floor(size/config(c).awardRatio));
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
        && Object.entries(input).every(([name, value]) => ['enabled','events','collective','stats','jury','legislation'].includes(name)
            && typeof value === 'boolean'), 'Invalid council policy.');
    return { enabled, events:true, collective:true, stats:false, jury:true, legislation:true, ...input };
}

function initialize(state, options, seed = randomBytes(24).toString('hex')) {
    state.council = {
        version: 1, policy: options, seed, sequence: 0, dropIndex: 0, nextRegular: 3, cooldowns: {}, disabled: {}, sessionIndex:0,
        results: [], stats: {}, secret: {}
    };
}

function open(state) {
    const c = state.council;
    if (!c?.policy.enabled || (c.activateAt || 0)>state.roundNumber) return;
    const electorate = eliminated(state);
    if (!c.jury) {
        c.jury = { version:2, closes:state.roundNumber + 1, electorate, pool:pool(c,electorate.length) };
        if (c.jury.pool) result(state,{ type:'juryOpened', closes:c.jury.closes });
    }
    if (!c.session && c.policy.legislation !== false) {
        c.session = { version:2, closes:state.roundNumber + config(c).sessionRounds, electorate, proposals:[], id:++c.sessionIndex };
        if (electorate.length >= config(c).minorJurors) result(state,{ type:'legislationOpened', closes:c.session.closes });
    }
}

function result(state, event) {
    const outcomes = state.council.results;
    outcomes.push({ ...JSON.parse(JSON.stringify(event)), round:state.roundNumber });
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
    const electorate = electorateFor(state,c.jury);
    const available = c.jury.version === 2 ? pool(c,electorate.length) : c.jury.pool;
    const counts = new Map();
    for (const [juror, target] of Object.entries(c.secret.jury || {})) {
        if (electorate.includes(juror) && living.has(target)) counts.set(target, (counts.get(target) || 0) + 1);
    }
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
    const grants = [...counts].map(([actor, count]) => ({
        actor, amount: Math.floor(count * available / total), remainder: count * available % total
    })).sort((a,b) => b.remainder - a.remainder);
    let left = available - grants.reduce((sum, row) => sum + row.amount, 0);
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
    if (available) result(state, { type:'jury', awards:awards.filter(row => row.amount) });
    delete c.secret.jury;
    delete c.jury;
}

function schedule(state) {
    const c = state.council;
    const arrival = Math.max(state.roundNumber + 2, c.drop && !c.drop.claimed ? c.drop.expires : 0);
    if (arrival > state.roundNumber + 2 || (!c.shipments && c.nextRegular > arrival)) return;
    const shipment = Boolean(c.shipments);
    if (shipment) c.shipments--;
    else c.nextRegular = arrival + config(c).dropInterval;
    const digest = createHash('sha256').update(c.seed + ':' + c.dropIndex++).digest();
    const occupied = new Set(state.players.filter(p => p.hp > 0).map(p => key(p.position)));
    const sites = new Set(state.map.factories.map(key));
    const land = state.map.terrainRows.flatMap((row,y) => [...row].flatMap((terrain,x) =>
        isLand(terrain) && !occupied.has(key({x,y})) ? [{x,y}] : []));
    const preferred = land.filter(tile => !sites.has(key(tile)));
    const choices = preferred.length ? preferred : land;
    if (!choices.length) return;
    const tile = choices[digest.readUInt32BE(0) % choices.length];
    const entries = c.rules?.rewards || rewards;
    const reward = entries.find(([threshold]) => digest.readUInt32BE(4)%100<threshold)[1];
    c.upcoming = { id: c.dropIndex, tile, reward, arrival, expires: arrival + config(c).dropLifetime,
        ...(shipment ? { shipment:true } : {}) };
    result(state, { type:'dropAnnounced', drop:c.upcoming });
}

function applyBill(state, proposal) {
    const c = state.council;
    const { duration, cooldown, group, changes, range } = billFor(c,proposal.bill);
    if (duration) c.active = { bill:proposal.bill,expires:state.roundNumber+duration,
        ...(c.rules?.bills?.[proposal.bill] ? { modifier:{ ...(changes ? {changes} : {}), ...(range === undefined ? {} : {range}) } } : {}) };
    if (proposal.bill === 'appropriation') {
        const actor = state.players.find(p => p.id === proposal.target);
        actor[proposal.material] += Math.min(4, Number.MAX_SAFE_INTEGER - actor[proposal.material]);
    }
    if (proposal.bill === 'shipment') c.shipments = (c.shipments || 0) + 1;
    c.cooldowns[group || proposal.bill] = state.roundNumber + duration + cooldown;
    result(state, { type:'enacted', bill:proposal.bill, expires:duration ? c.active.expires : undefined });
}

function enact(state) {
    const c = state.council;
    const { proposals } = c.session;
    const electorate = electorateFor(state,c.session);
    const votes = Object.entries(c.secret.legislation || {}).filter(([juror,id]) => electorate.includes(juror)
        && (c.session.version !== 2 || proposals.some(proposal => proposal.id === id)));
    const turnout = c.session.version === 2 ? votes.length : electorate.length;
    const qualified = proposals.flatMap(proposal => {
        const bill = billFor(c,proposal.bill);
        const support = votes.filter(([, id]) => id === proposal.id).length;
        const { minimum, numerator, denominator, inclusive } = voteRule(c,proposal.bill);
        const difference = support * denominator - turnout * numerator;
        const enough = inclusive ? difference >= 0 : difference > 0;
        const targetValid = !proposal.target || state.players.some(p => p.id === proposal.target && p.hp > 0);
        return c.policy.legislation !== false && !c.active && electorate.length >= minimum && turnout > 0 && enough && targetValid
            && !c.disabled[proposal.bill] && (c.cooldowns[bill.group || proposal.bill] || 0) <= state.roundNumber
            && (proposal.bill !== 'shipment' || c.policy.events) ? [{ proposal, support }] : [];
    }).sort((a,b) => b.support - a.support);
    const first = qualified[0];
    if (first && first.support !== qualified[1]?.support) {
        applyBill(state,first.proposal);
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
    if ((c.activateAt || 0)>round) return;
    if (c.activateAt) {
        delete c.activateAt;
        result(state,{type:'councilActivated'});
    }
    if (c.active?.expires <= round) {
        result(state, { type:'expired', bill:c.active.bill });
        delete c.active;
    }
    if (c.jury?.closes <= round) award(state);
    if (c.session?.closes <= round) enact(state);
    if (c.collective?.closes <= round) {
        const { electorate } = c.collective;
        const living = state.players.filter(player=>player.hp>0);
        const passed = living.length === electorate.length && living.every(player=>electorate.includes(player.id))
            && electorate.every(id => c.secret.collective?.[id] === true);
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
        result(state,{type:'dropArrived',drop:c.drop});
    }
    if (!c.upcoming && c.policy.events) schedule(state);
    open(state);
}

function victoryProgress(state) {
    const survivors = state.players.filter(player => player.hp > 0).length;
    const original = state.initialRoster && new Set(state.initialRoster);
    const starting = original ? state.players.filter(player => original.has(player.id)) : state.players;
    return {
        survivors,
        eliminated: starting.filter(player => player.hp === 0).length,
        requiredEliminations: Math.ceil(starting.length / 2),
        minimumSurvivors: 2
    };
}

function voteRule(c, id) {
    const settings = config(c);
    return bills[id].min === 6
        ? { minimum:settings.majorJurors, ...(settings.majorPercent
            ? { numerator:settings.majorPercent,denominator:100,inclusive:true }
            : { numerator:2,denominator:3,inclusive:true }) }
        : { minimum:settings.minorJurors,numerator:settings.minorPercent,denominator:100,inclusive:false };
}

function operate(state, actor, input) {
    const c = state.council;
    check(c?.policy.enabled && !(c.activateAt > state.roundNumber) && state.status === 'active', 'Council is closed.', 409);
    check(actor, 'Council unavailable.', 404);
    const alive = actor.hp > 0;
    const { action } = input;
    if (action === 'collectivePropose') {
        const eligible = state.players.filter(p => p.hp > 0).map(p => p.id);
        const { minimumSurvivors, requiredEliminations, eliminated } = victoryProgress(state);
        check(alive && c.policy.collective && !c.collective && (c.collectiveAfter || 0) <= state.roundNumber
            && eligible.length >= minimumSurvivors && eliminated >= requiredEliminations,
        'Collective victory is unavailable.', 409);
        c.collective = { electorate:eligible, closes: state.roundNumber + 1 };
        return { details:{council:[{type:'collectiveProposed',closes:c.collective.closes,round:state.roundNumber}]},public:{} };
    }
    if (action === 'proposal') {
        const session = c.session;
        const bill = Object.hasOwn(bills,input.bill) && billFor(c,input.bill);
        check(!alive && session && electorateFor(state,session).includes(actor.id) && bill && electorateFor(state,session).length >= voteRule(c,input.bill).minimum
            && !c.disabled[input.bill] && (c.cooldowns[bill.group || input.bill] || 0) <= session.closes
            && !session.proposals.some(item => item.proposer === actor.id), 'This bill is not available to this juror.', 409);
        const title = session.version === 2 ? bill.name : typeof input.title === 'string' ? input.title.trim() : '';
        const argument = typeof input.argument === 'string' ? input.argument.trim() : '';
        check(title && title.length <= 80 && argument.length <= 600, 'Enter a title and an argument of up to 600 characters.');
        const targeted = input.bill === 'appropriation';
        check(targeted ? state.players.some(p => p.id === input.target && p.hp > 0) && ['wood','metal'].includes(input.material)
            : input.target === undefined && input.material === undefined, 'Invalid bill target or material.');
        const id = createHash('sha256').update(c.seed + ':proposal:' + session.id + ':' + actor.id).digest('hex').slice(0,24);
        const proposal = { id, proposer:actor.id, bill:input.bill, title, argument,
            ...(targeted ? { target:input.target, material:input.material } : {}) };
        session.proposals.push(proposal);
        return { details:{proposal:proposal.id,council:[{type:'proposalCreated',bill:proposal.bill,closes:session.closes,round:state.roundNumber}]},public:{} };
    }
    const type = Object.hasOwn(ballotTypes,action) && ballotTypes[action];
    check(typeof type === 'string', 'Unknown council command.');
    const window = c[type === 'legislation' ? 'session' : type];
    check(window && electorateFor(state,window).includes(actor.id) && alive === (type === 'collective') && input.closes === window.closes,
        'This ballot is closed to this actor.', 409);
    const { choice } = input;
    const valid = type === 'collective' ? typeof choice === 'boolean' : type === 'jury'
        ? (window.version === 2 ? pool(c,electorateFor(state,window).length) : window.pool) > 0 && state.players.some(p => p.id === choice && p.hp > 0)
        : window.proposals.some(proposal => proposal.id === choice);
    check(choice === null || valid, 'Invalid ballot choice.');
    (c.secret[type] ||= {})[actor.id] = choice;
    return {};
}

function sandboxPolitics(state, input) {
    const c = state.council;
    check(c?.policy.enabled && !(c.activateAt > state.roundNumber), 'Enable Council before testing politics.',409);
    const previous = new Set(c.results);
    const { operation } = input;
    if (operation === 'expire') {
        check(c.active,'No temporary law is active.',409);
        const { bill } = c.active;
        delete c.active;
        result(state,{type:'expired',bill});
    } else if (operation === 'clear') {
        delete c.active;
        delete c.jury;
        delete c.session;
        c.cooldowns = {};
        cancelCollective(state);
        c.secret = {};
        open(state);
        result(state,{type:'testPoliticsCleared'});
    } else {
        const bill = Object.hasOwn(bills,input.bill) && billFor(c,input.bill);
        check(bill && c.policy.legislation !== false && !c.disabled[input.bill]
            && (input.bill !== 'shipment' || c.policy.events), 'Choose an enabled bill.');
        const target = input.bill === 'appropriation' ? input.target : undefined;
        const material = input.bill === 'appropriation' ? input.material : undefined;
        check(input.bill !== 'appropriation' || state.players.some(actor=>actor.id===target && actor.hp>0)
            && ['wood','metal'].includes(material), 'Choose a living recipient and material.');
        if (operation === 'apply') {
            // A mechanic test may replace a temporary law. One-time bills leave it alone.
            applyBill(state,{bill:input.bill,target,material});
        } else {
            check(operation === 'stage' || operation === 'stageVotes','Choose a political test action.');
            const jurors = state.players.filter(actor=>actor.hp===0);
            const minimum = voteRule(c,input.bill).minimum;
            check(jurors.length >= minimum,'This bill needs at least ' + minimum + ' eliminated actors.');
            const counts = operation === 'stageVotes' ? [input.support,input.opposition,input.abstain] : [0,0,0];
            check(counts.every(count=>Number.isSafeInteger(count) && count>=0)
                && counts.reduce((sum,count)=>sum+count,0)<=jurors.length,'Vote counts cannot exceed the eliminated roster.');
            const [support,opposition,abstain] = counts;
            const rival = opposition && Object.keys(bills).find(id=>id!==input.bill && bills[id].duration
                && voteRule(c,id).minimum<=jurors.length && !c.disabled[id]
                && (c.cooldowns[bills[id].group || id] || 0)<=state.roundNumber+config(c).sessionRounds);
            check(!opposition || rival && jurors.length>1,'No competing bill is available for this test.');
            check((c.cooldowns[bill.group || input.bill] || 0)<=state.roundNumber+config(c).sessionRounds,
                'The selected bill is on cooldown at the ballot deadline.');
            delete c.session;
            delete c.secret.legislation;
            open(state);
            const { closes, proposals } = c.session;
            operate(state,jurors[0],{action:'proposal',bill:input.bill,target,material,argument:'Sandbox test proposal'});
            if (rival) operate(state,jurors[1],{action:'proposal',bill:rival,argument:'Competing sandbox test proposal'});
            for (const [index,actor] of jurors.slice(0,support+opposition+abstain).entries()) {
                const choice = index<support ? proposals[0].id : index<support+opposition ? proposals[1].id : null;
                operate(state,actor,{action:'billVote',closes,choice});
            }
        }
    }
    const added = c.results.filter(event=>!previous.has(event));
    return {operation,...(input.bill ? {bill:input.bill} : {}),council:added};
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
            if (c.policy.jury === false) { delete c.jury; delete c.secret.jury; }
            if (c.policy.legislation === false) { delete c.session; delete c.secret.legislation; delete c.active; }
            if (!c.policy.enabled || !c.policy.collective) cancelCollective(state);
            if (!c.policy.enabled || !c.policy.events) {
                delete c.drop;
                delete c.upcoming;
                c.shipments = 0;
            }
            if (state.startedAt !== null && c.policy.enabled) open(state);
            break;
        }
        case 'councilRules':
            applyCouncilRules(state,input.rules);
            break;
        case 'councilOverride':
            return override(state,input);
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

function applyCouncilRules(state, patch) {
    check(patch && typeof patch === 'object' && !Array.isArray(patch)
        && Object.keys(patch).length && Object.keys(patch).every(key=>Object.hasOwn(limits,key) || ['bills','rewards'].includes(key)),
        'Choose supported Council rule fields.');
    const c = state.council;
    const next = { ...c.rules };
    for (const [field,bounds] of Object.entries(limits)) if (Object.hasOwn(patch,field)) {
        const value = patch[field];
        check(Number.isInteger(value) && value>=bounds[0] && value<=bounds[1],'Invalid Council value for '+field+'.');
        next[field]=value;
    }
    if (patch.bills !== undefined) {
        check(patch.bills && typeof patch.bills === 'object' && !Array.isArray(patch.bills),'Invalid bill overrides.');
        next.bills={ ...next.bills };
        for (const [id,entry] of Object.entries(patch.bills)) {
            const base = Object.hasOwn(bills,id) && bills[id];
            check(base && entry && typeof entry==='object' && !Array.isArray(entry)
                && Object.keys(entry).every(key=>['duration','cooldown','changes','range'].includes(key)), 'Invalid bill override.');
            const values = { ...next.bills[id] };
            for (const [key,max] of [['duration',12],['cooldown',24]]) if (Object.hasOwn(entry,key)) {
                check(Number.isInteger(entry[key]) && entry[key] >= (key==='duration' && base.duration ? 1 : 0)
                    && entry[key] <= (key==='duration' && !base.duration ? 0 : max),'Invalid bill timing.');
                values[key]=entry[key];
            }
            if (entry.changes !== undefined) {
                check(entry.changes && typeof entry.changes==='object' && !Array.isArray(entry.changes)
                    && Object.entries(entry.changes).every(([field,value])=>Object.hasOwn(base.changes || {},field)
                        && Number.isInteger(value) && Math.abs(value)<=10),'Invalid bill price modifier.');
                values.changes={ ...base.changes,...values.changes,...entry.changes };
            }
            if (entry.range !== undefined) {
                check(base.range && Number.isInteger(entry.range) && Math.abs(entry.range)<=10,'Invalid effective attack range override.');
                values.range=entry.range;
            }
            next.bills[id]=values;
        }
    }
    if (patch.rewards !== undefined) {
        check(Array.isArray(patch.rewards) && patch.rewards.length>=1 && patch.rewards.length<=12,'Invalid reward table.');
        let total=0;
        next.rewards=patch.rewards.map(entry=>{
            check(Number.isInteger(entry?.weight) && entry.weight>0 && entry.weight<=100 && validReward(entry.reward),
                'Choose a bounded positive reward and weight.');
            total+=entry.weight;
            return [total,{...entry.reward}];
        });
        check(total===100,'Reward weights must total 100.');
    }
    check((next.majorJurors ?? defaults.majorJurors)>=(next.minorJurors ?? defaults.minorJurors),'The major threshold must meet the minor threshold.');
    c.rules=next;
    delete c.jury;
    delete c.session;
    delete c.secret.jury;
    delete c.secret.legislation;
    if (state.startedAt!==null) open(state);
}

function validReward(reward) {
    return Boolean(reward && typeof reward==='object' && !Array.isArray(reward) && Object.keys(reward).length
        && Object.entries(reward).every(([field,value])=>['ap','wood','metal'].includes(field)
            && Number.isInteger(value) && value>0 && value<=100));
}

function override(state,input) {
    const c=state.council;
    check(c.policy.enabled && state.status==='active','Council overrides require active Council.',409);
    const events=[];
    if (input.operation==='award') {
        const actor=state.players.find(p=>p.id===input.target && p.hp>0);
        check(actor && validReward(input.amounts),'Choose a living recipient and a bounded award.');
        credit(actor,input.amounts);
        if (input.amounts.ap) { delete c.jury; delete c.secret.jury; }
        events.push({type:'manualAward',round:state.roundNumber,actor:actor.id});
    } else if (input.operation==='law') {
        const bill=Object.hasOwn(bills,input.bill) && billFor(c,input.bill);
        check(bill?.duration && !c.disabled[input.bill],'Choose an enabled, temporary bill.');
        c.active={bill:input.bill,expires:state.roundNumber+bill.duration,
            ...(c.rules?.bills?.[input.bill] ? { modifier:{ ...(bill.changes ? {changes:bill.changes} : {}),
                ...(bill.range === undefined ? {} : {range:bill.range}) } } : {})};
        c.cooldowns[bill.group || input.bill]=c.active.expires+bill.cooldown;
        delete c.session;
        delete c.secret.legislation;
        events.push({type:'enacted',round:state.roundNumber,bill:input.bill,expires:c.active.expires});
    } else if (input.operation==='drop') {
        const tile=position(state.map,input.tile);
        check(c.policy.events && isLand(state.map.terrainRows[tile.y][tile.x]) && validReward(input.reward),
            'Choose an announcement location and reward.');
        const arrival=Math.max(state.roundNumber+2,c.drop && !c.drop.claimed ? c.drop.expires : 0);
        c.upcoming={id:++c.dropIndex,tile,reward:{...input.reward},arrival,expires:arrival+config(c).dropLifetime};
        events.push({type:'dropAnnounced',round:state.roundNumber,drop:c.upcoming});
    } else if (input.operation==='reopen') {
        check(['jury','legislation','collective'].includes(input.window),'Choose a ballot.');
        if (input.window==='jury') { delete c.jury; delete c.secret.jury; }
        if (input.window==='legislation') { delete c.session; delete c.secret.legislation; }
        if (input.window==='collective') cancelCollective(state);
        open(state);
    } else throw new GameError('Unknown Council override.');
    for (const event of events) result(state,event);
    return {operation:input.operation,council:events,...(input.operation==='award' ? {target:input.target,amounts:input.amounts} : {})};
}

function collect(state, actor, id) {
    const c = state.council;
    const drop = c?.drop;
    check(c?.policy.enabled && c.policy.events && drop && drop.id === id && !drop.claimed && drop.arrival <= state.roundNumber
        && state.roundNumber < drop.expires, 'There is no available supply drop.', 409);
    check(inRange(actor.position, drop.tile, 1), 'Move within one tile of the supply drop.');
    credit(actor, drop.reward);
    drop.claimed = true;
    stat(state, actor, { drops:1 });
    return { details:{ tile:drop.tile,reward:drop.reward,
        council:[{type:'dropCollected',round:state.roundNumber,tile:drop.tile}] } };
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
    const juryIds = jury && electorateFor(state,jury);
    const sessionIds = session && electorateFor(state,session);
    return { policy:c.policy, rules:config(c), activateAt:c.activateAt, active:c.active, drop:c.drop, upcoming:c.upcoming, cooldowns:c.cooldowns, disabled:c.disabled,
        results:c.results, collectiveAfter:c.collectiveAfter,
        victory: victoryProgress(state),
        legislationRequirements:Object.fromEntries(Object.keys(bills).map(id=>[id,voteRule(c,id)])),
        jury:jury && { closes:jury.closes, pool:jury.version === 2 ? pool(c,juryIds.length) : jury.pool, size:juryIds.length, eligible:juryIds.includes(id), own:juryIds.includes(id) ? c.secret.jury?.[id] : undefined },
        session:session && { closes:session.closes, size:sessionIds.length, proposals:session.proposals, castVotes:session.version === 2,
            eligible:sessionIds.includes(id), own:sessionIds.includes(id) ? c.secret.legislation?.[id] : undefined },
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
        const window = c[type === 'legislation' ? 'session' : type];
        const electorate = window && electorateFor(state,window);
        check(votes && typeof votes === 'object' && !Array.isArray(votes) && Object.entries(votes).every(([id, choice]) =>
            electorate?.includes(id) && (choice === null || (type === 'collective' ? typeof choice === 'boolean'
                : actorId.test(choice) && (type === 'jury' ? state.players.some(p => p.id === choice)
                    : c.session.proposals.some(item => item.id === choice))))), 'Invalid council ballot backup.');
    }
}

const ballotTypes = Object.freeze({ juryVote:'jury', billVote:'legislation', collectiveVote:'collective' });
function invalidateElectorate(state,id) {
    const c = state.council;
    if (!c) return;
    cancelCollective(state);
    for (const [kind,window] of [['jury',c.jury],['legislation',c.session]]) {
        if (!window || window.version !== 2 && !window.electorate.includes(id)) continue;
        window.electorate = window.electorate.filter(actor=>actor!==id);
        delete c.secret[kind]?.[id];
        if (kind === 'jury') window.pool = pool(c,window.electorate.length);
        else {
            const removed=window.proposals.filter(proposal=>proposal.proposer===id).map(proposal=>proposal.id);
            window.proposals=window.proposals.filter(proposal=>proposal.proposer!==id);
            for (const [actor,choice] of Object.entries(c.secret.legislation || {})) {
                if (removed.includes(choice)) delete c.secret.legislation[actor];
            }
        }
    }
}

const privateActions = new Set(Object.keys(ballotTypes));
module.exports = { policy, initialize, open, boundary, operate, administer, collect, cancelCollective, stat, view,
    forObserver, validateSecret, privateActions, invalidateElectorate, sandboxPolitics };
