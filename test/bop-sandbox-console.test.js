const { start, newState, join } = require('../libs/bop/lifecycle');
const { addFictional, sandboxControl } = require('../libs/bop/setup');
const { adminCommand } = require('../libs/bop/admin');
const council = require('../libs/bop/council');
const { sandboxGame } = require('../libs/game_dto');

const now = Date.UTC(2034, 3, 6, 16);
function setup({mode='sandbox',mixed=false}={}) {
    const state=newState({ mode,clockMode:'manual',creator:'host',name:'Host',controllerOnly:true,economyVersion:2 });
    if (mode==='sandbox') for (let index=1;index<=12;index++) addFictional(state,'Actor '+index);
    if (mixed || mode!=='sandbox') join(state,'member','Ordinary player');
    if (mode!=='sandbox') join(state,'second','Second player');
    council.initialize(state,council.policy({},true),'sandbox-political-test');
    start(state,now);
    return state;
}
function control(state,action,input={}) {
    return sandboxControl(state,{action,confirm:true,reason:'Release commissioning',...input},now);
}
function stage(state,bill='embargo') {
    return control(state,'testPolitics',{operation:'stageVotes',bill,support:3,opposition:1,abstain:2});
}

test('fictional bill staging casts actual private votes and the real boundary enacts the winner', () => {
    const state=setup();
    control(state,'testRoster',{operation:'stage',count:10});
    const jurors=state.players.filter(actor=>!actor.hp);
    expect(stage(state).details).not.toHaveProperty('support');
    const {proposals} = state.council.session;
    expect(council.view(state,jurors[0]).session.own).toBe(proposals[0].id);
    expect(council.view(state,jurors[3]).session.own).toBe(proposals[1].id);
    expect(council.view(state,jurors[4]).session.own).toBeNull();
    expect(council.view(state,jurors[9]).session.own).toBeUndefined();
    expect(council.view(state).session.own).toBeUndefined();
    expect(control(state,'testBoundary',{operation:'ballot'}).details.to).toBe(2);
    expect(state.council.active.bill).toBe('embargo');
    expect(state.players[0].ap).toBeGreaterThan(1);
});

test('ordinary campaigns and mixed sandboxes cannot run fixture, bypass or boundary actions', () => {
    for (const state of [setup({mode:'custom'}),setup({mixed:true})]) {
        expect(()=>stage(state)).toThrow(/fictional actors|Sandbox only/);
        expect(()=>control(state,'testFirstOpening')).toThrow(/fictional actors|Sandbox only/);
        expect(()=>control(state,'testBoundary',{operation:'next'})).toThrow(/fictional actors|Sandbox only/);
        expect(()=>control(state,'testRoster',{operation:'stage',count:3})).toThrow(/fictional actors|Sandbox only/);
        expect(state.roundNumber).toBe(0);
    }
});

test('direct effects share the engine, roster restoration removes ballots, and a clear keeps the battlefield', () => {
    const state=setup();
    control(state,'testRoster',{operation:'stage',count:6});
    stage(state);
    const juror=state.players.find(actor=>!actor.hp);
    control(state,'testRoster',{operation:'toggle',target:juror.id});
    expect(juror.hp).toBeGreaterThan(0);
    expect(state.council.session.proposals).toHaveLength(1);
    expect(council.view(state,juror).session.own).toBeUndefined();
    control(state,'testPolitics',{operation:'apply',bill:'embargo'});
    const recipient=state.players[0];
    const metal=recipient.metal;
    control(state,'testPolitics',{operation:'apply',bill:'appropriation',target:recipient.id,material:'metal'});
    expect(recipient.metal).toBe(metal+4);
    expect(state.council.active.bill).toBe('embargo');
    control(state,'testPolitics',{operation:'expire'});
    expect(state.council.active).toBeUndefined();
    const map=JSON.stringify(state.map);
    control(state,'testPolitics',{operation:'clear'});
    expect(state.council.secret).toEqual({});
    expect(JSON.stringify(state.map)).toBe(map);
    expect(()=>control(state,'testRoster',{operation:'stage',count:11})).toThrow('two survivors');
    expect(()=>control(state,'testPolitics',{operation:'stageVotes',bill:'medical',support:999,opposition:0,abstain:0})).toThrow('cannot exceed');
});

test('first-opening reset and early daily boundaries preserve the test ledger and original scenario', () => {
    const state=setup();
    control(state,'testFirstOpening');
    expect(state.roundNumber).toBe(0);
    expect(state.players.every(actor=>actor.ap===0)).toBe(true);
    expect(()=>control(state,'testBoundary',{operation:'next'})).toThrow('opened fictional daily sandbox');
    const game={_id:'test',bop:state};
    expect(sandboxGame(game,'host').daily.openedAt).toBeNull();
    const open = operation=>adminCommand(state,{action:'campaignTiming',operation,confirm:true,reason:'Check test clock'},now);
    open('open');
    open('close');
    const credit=state.dailyClock.next.date;
    control(state,'testBoundary',{operation:'next'});
    expect(state.roundNumber).toBe(2);
    expect(state.dailyClock.lastDate).toBe(credit);
    expect(state.dailyClock.next.date>credit).toBe(true);
    expect(sandboxGame(game,'host').daily.open).toBe(false);
    control(state,'reset');
    expect(state.clockMode).toBe('manual');
    expect(state.roundNumber).toBe(0);
});
