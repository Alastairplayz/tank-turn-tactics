const { randomBytes } = require('crypto');
const privateActions = new Set(['attack', 'transfer', 'transferBundle']);
const limit = 60;
const otherActor = (state, event) => event.details?.actingId || state.players.find(player => player.user === event.actor)?.id;
const transferAmounts = details => details.amounts || { [details.resource]: details.count };

function deliver(state, event) {
    const { action, details } = event;
    const actors = new Set(state.players.map(player => player.id));
    const capacity = Math.min(limit, Math.max(2, Math.floor(16000 / state.players.length)));
    function send(actor, data) {
        if (!actor || !actors.has(actor)) return;
        state.inbox ||= {};
        const entries = (state.inbox[actor] ||= []);
        entries.push({ id: randomBytes(12).toString('hex'), version: event.version, round: event.round,
            timestamp: event.timestamp, ...(state.epoch ? { epoch: state.epoch } : {}),
            ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) });
        if (entries.length > capacity) entries.splice(0, entries.length - capacity);
    }
    if (action === 'premoveResult') send(details.recipient, { action, reason:details.reason,
        orderId:details.orderId, orderAction:details.orderAction, outcome:details.outcome, privateOnly:details.privateOnly || undefined });
    if (action === 'hotjoin') for (const player of state.players) {
        send(player.id, { action, name:event.public.name, x:details.tile.x, y:details.tile.y });
    }
    if (action === 'collectDrop') send(otherActor(state,event), { action, x:details.tile.x, y:details.tile.y, amounts:details.reward });
    if (action === 'attack') {
        send(details.target, { action, other: otherActor(state, event),
            damage: details.hpLost, absorbed: details.absorbed, defeated: details.defeated });
        for (const site of details.lostFactories || []) send(details.target, {
            action: 'loseFactory', x: site.x, y: site.y, resource: site.resource
        });
    }
    if (action === 'transfer' || action === 'transferBundle') send(details.target, { action: 'transfer',
        other: otherActor(state, event), amounts: transferAmounts(details) });
    if (action === 'move') for (const site of details.captured || []) {
        send(otherActor(state, event), { action: 'captureFactory', x: site.x, y: site.y, resource: site.resource });
        send(site.previousOwner, { action: 'loseFactory', x: site.x, y: site.y, resource: site.resource });
    }
    const kind = ['sandbox:advance','sandbox:testBoundary','forceRound'].includes(action) ? 'rounds' : action;
    if (['rounds', 'pause', 'resume', 'terminate', 'settings'].includes(kind)) {
        for (const player of state.players) if (player.user || state.mode === 'sandbox') send(player.id, {
            action: kind, from: kind === 'rounds' ? details.from : undefined,
            to: kind === 'rounds' ? details.to : undefined,
            amounts: kind === 'rounds' ? details.industryIncome?.[player.id] : undefined,
            reason: kind === 'terminate' ? details.reason : undefined
        });
    }
    const events = details.council || (action === 'councilFixture' ? details.rounds?.council : []);
    for (const item of events || []) {
        const point = item.drop?.tile || item.tile;
        for (const player of state.players) {
            if (item.recipient && player.id !== item.recipient || !player.user && state.mode !== 'sandbox') continue;
            if (item.type === 'collectiveProposed' && player.hp===0) continue;
            send(player.id,{action:item.type,round:item.round,bill:item.bill,closes:item.closes,expires:item.expires,
                ...(point ? { x:point.x,y:point.y } : {}),
                ...(item.drop?.arrival ? { arrival:item.drop.arrival } : {}),
                ...(item.type==='jury' ? {award:item.awards.find(award=>award.actor===player.id)?.amount} : {})});
        }
    }
    if (event.public && details.reason && !['terminate','pause','resume','settings','forceRound'].includes(kind)) {
        for (const player of state.players) if (player.user || state.mode==='sandbox') send(player.id,{action:'adminChanged'});
    }
}

function unread(entry, reads) {
    return (entry.privateOnly || entry.version > (reads?.through ?? 0)) && !reads?.ids?.includes(entry.id);
}

function notificationView(state, reads, actor) {
    return (state?.inbox?.[actor] || []).map(({ version, privateOnly, ...entry }) => ({
        ...entry, unread: unread({ ...entry, version, privateOnly }, reads?.[actor])
    })).reverse();
}

module.exports = { privateActions, otherActor, transferAmounts, deliver, unread, notificationView };
