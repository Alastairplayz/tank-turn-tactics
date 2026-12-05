const { GameError, spawnCandidates } = require('./map');
const { join, participant } = require('./lifecycle');

function roster(state) {
    return state.admission ||= { policy:'invitation', pending:[], blocked:[] };
}

function requestJoin(state,user,name,now) {
    const settings = state.admission;
    if (settings?.blocked.includes(user)) throw new GameError('This account cannot rejoin this lobby.',403);
    if (settings?.policy !== 'reviewed') return join(state,user,name) ? {details:{name}} : false;
    if (settings.pending.some(item=>item.user===user)) return false;
    const capacity = Math.min(1024,spawnCandidates(state.map).length*2);
    if (settings.pending.length>=capacity) throw new GameError('This lobby has too many pending requests.',409);
    settings.pending.push({user,name,at:now});
    return {details:{admission:'requested'}};
}

function administer(state,input,game) {
    if (state.status !== 'lobby' || state.mode === 'sandbox' || state.recovery) throw new GameError('Admission is available in competitive lobbies.',409);
    const settings = roster(state);
    const { action,target } = input;
    if (action === 'policy') {
        if (!['invitation','reviewed'].includes(input.policy)) throw new GameError('Choose an admission policy.');
        const old=settings.policy;
        settings.policy=input.policy;
        return {details:{old,new:input.policy},public:{}};
    }
    if (typeof target !== 'string' || !/^[a-f0-9]{24}$/.test(target)) throw new GameError('Choose a lobby account.');
    const request = settings.pending.find(item=>item.user===target);
    const player = participant(state,target);
    if (action === 'accept' || action === 'deny') {
        if (!request) throw new GameError('This request is no longer pending.',409);
        if (action==='accept') {
            if (settings.blocked.includes(target) || state.observers.includes(target)) throw new GameError('This account cannot be admitted.',409);
            join(state,target,request.name);
        }
        settings.pending = settings.pending.filter(item=>item!==request);
    } else if (action === 'remove') {
        if (!player || target===String(game.creator_id)) throw new GameError('Choose a removable lobby participant.',409);
        state.players=state.players.filter(item=>item!==player);
        if (!settings.blocked.includes(target)) settings.blocked.push(target);
    } else if (action === 'allow') settings.blocked=settings.blocked.filter(id=>id!==target);
    else throw new GameError('Unknown admission change.');
    return {details:{ target, action, ...(request ? {name:request.name} : {}) }};
}

module.exports = { requestJoin, administer };
