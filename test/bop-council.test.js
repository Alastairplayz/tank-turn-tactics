const council = require('../libs/bop/council');
const { newState, join, start, accrueRounds, settleRounds } = require('../libs/bop/lifecycle');
const { eliminate, performAs } = require('../libs/bop/actions');
const { validateSchedule } = require('../libs/bop/session_clock');
const { adminCommand } = require('../libs/bop/admin');
const { bopGame } = require('../libs/game_dto');

const t = Date.UTC(2030,0,1);

function game({ count = 15, dead = 6, clockMode = 'manual', events = true, schedule, stats = false } = {}) {
    const state = newState({ mode:'sandbox', creator:'u0', name:'Unit 0', settings:{ roundInterval:1 },
        clockMode, sessionSchedule:schedule, economyVersion:2 });
    for (let i=1; i<count; i++) join(state,'u'+i,'Unit '+i);
    council.initialize(state,council.policy({ events,stats },true),'test-seed');
    start(state,t);
    const jurors = state.players.slice(count-dead);
    for (const actor of jurors) eliminate(state,actor);
    return { state, jurors, living:state.players.slice(0,count-dead) };
}

function passBill(state, jurors, bill) {
    const { closes, proposals } = state.council.session;
    council.operate(state,jurors[0],{ action:'proposal',bill,title:'Policy',argument:'Fixture' });
    for (const juror of jurors) council.operate(state,juror,{ action:'billVote',closes,choice:proposals[0].id });
    accrueRounds(state,2);
}

test.each([[0,0],[2,0],[3,1],[5,1],[6,2],[8,2],[9,3],[12,3],[21,3]])('jury count %i locks an award pool of %i', (dead,pool) => {
    const { state } = game({ count:25,dead });
    expect(state.council.jury.pool).toBe(0);
    accrueRounds(state,1);
    expect(state.council.jury.pool).toBe(pool);
});

test('jury revises privately, withholds an indivisible tie and ignores a defeated recipient', () => {
    const { state,jurors,living } = game({ count:15,dead:3 });
    accrueRounds(state,1);
    const closes = state.council.jury.closes;
    const vote = (juror,choice) => council.operate(state,juror,{ action:'juryVote',closes,choice });
    vote(jurors[0],living[1].id);
    vote(jurors[0],living[0].id);
    vote(jurors[1],living[1].id);
    vote(jurors[2],living[2].id);
    eliminate(state,living[2]);
    expect(council.view(state,jurors[0]).jury.own).toBe(living[0].id);
    expect(council.view(state,living[0]).jury.own).toBeUndefined();
    expect(council.view(state,jurors[1]).jury.own).toBe(living[1].id);
    accrueRounds(state,1);
    expect(state.council.results.find(event => event.type === 'jury').awards).toEqual([]);
    expect(() => vote(jurors[0],living[1].id)).toThrow('closed');
});

test('major law expires, cannot stack, observes cooldown and keeps AP transfers legal under embargo', () => {
    const { state,jurors,living } = game();
    accrueRounds(state,2);
    passBill(state,jurors,'embargo');
    expect(state.council.active).toEqual({ bill:'embargo',expires:5 });
    const [left,right] = living;
    left.position = {x:0,y:0}; right.position = {x:1,y:0};
    left.wood = 5;
    const before = left.ap;
    expect(() => performAs(state,left,{ action:'transferBundle',target:right.id,amounts:{ ap:1,wood:1 } })).toThrow('AP-only');
    expect(left.ap).toBe(before);
    expect(left.wood).toBe(5);
    performAs(state,left,{ action:'transferBundle',target:right.id,amounts:{ ap:1 } });
    expect(left.ap).toBe(before-1);
    expect(() => council.operate(state,jurors[0],{ action:'proposal',bill:'embargo',title:'Repeat' })).toThrow('not available');
    accrueRounds(state,1);
    expect(state.council.active).toBeUndefined();
    expect(state.settings).not.toHaveProperty('active');
});

test('demobilization blocks only regular income and existing awards, AP transfers and drops still work', () => {
    const { state,jurors,living } = game();
    accrueRounds(state,2);
    council.operate(state,jurors[0],{ action:'proposal',bill:'demobilize',title:'Pause income' });
    const { closes,proposals } = state.council.session;
    for (const juror of jurors) council.operate(state,juror,{ action:'billVote',closes,choice:proposals[0].id });
    accrueRounds(state,1);
    for (const juror of jurors) council.operate(state,juror,{ action:'juryVote',closes:4,choice:living[0].id });
    const before = living.map(actor => actor.ap);
    accrueRounds(state,1);
    expect(living[0].ap).toBe(before[0]+2);
    expect(living[1].ap).toBe(before[1]);
    expect(state.settings.apIncome).toBe(1);
    state.council.drop = { id:5,arrival:4,expires:7,tile:living[0].position,reward:{ap:3} };
    performAs(state,living[0],{ action:'collectDrop',drop:5 });
    living[1].position = { ...living[0].position };
    performAs(state,living[0],{ action:'transfer',target:living[1].id,resource:'ap',amount:1 });
    expect(living[0].ap).toBe(before[0]+4);
    expect(living[1].ap).toBe(before[1]+1);
});

test('collective dissent stays anonymous, roster changes cancel, and a unanimous roll closes game', () => {
    const { state,living } = game({ dead:9,stats:true });
    const propose = () => council.operate(state,living[0],{action:'collectivePropose'});
    const vote = (actor,choice = true) => council.operate(state,actor,{action:'collectiveVote',choice,closes:state.council.collective.closes});
    propose();
    for (const actor of living) vote(actor,actor !== living[1]);
    expect(council.forObserver(state).council.collective).not.toHaveProperty('own',false);
    accrueRounds(state,1);
    expect(state.status).toBe('active');
    expect(state.council.results).toContainEqual({type:'collectiveFailed',round:1});
    expect(propose).toThrow();
    accrueRounds(state,1);
    propose();
    eliminate(state,living.at(-1));
    expect(state.council.collective).toBeUndefined();
    accrueRounds(state,1);
    propose();
    for (const actor of living.slice(0,-1)) vote(actor);
    accrueRounds(state,2);
    expect(state.status).toBe('finished');
    expect(state.winners).toEqual(living.slice(0,-1).map(actor=>actor.id));
    expect(bopGame({_id:'test',size:state.map,bop:state},living[0].user).council.report).toBeDefined();
    expect(() => propose()).toThrow('closed');
});

test('announcements arrive two rounds ahead, only one drop is active and the claimant stays private', () => {
    const { state,living } = game();
    accrueRounds(state,1);
    const upcoming = state.council.upcoming;
    expect(upcoming.arrival).toBe(3);
    expect(upcoming.expires).toBe(6);
    expect(() => performAs(state,living[0], { action:'collectDrop',drop:upcoming.id })).toThrow();
    accrueRounds(state,2);
    living[0].position = upcoming.tile;
    expect(performAs(state,living[0],{ action:'collectDrop',drop:upcoming.id })).not.toHaveProperty('public');
    expect(() => performAs(state,living[0],{ action:'collectDrop',drop:upcoming.id })).toThrow();
    accrueRounds(state,1);
    expect(state.council.upcoming.arrival).toBe(6);
    accrueRounds(state,2);
    expect(state.council.drop.arrival).toBe(6);
    expect(state.council.upcoming).toBeUndefined();
    adminCommand(state,{action:'councilPolicy',policy:{events:false},reason:'Fixture'},t);
    accrueRounds(state,9);
    expect(state.council.drop).toBeUndefined();
});

test('timed and scheduled catch-up produce the same round state as successive boundaries', () => {
    const minutes = 60000;
    const schedule = validateSchedule({ zone:'UTC', duration:20, once:[{ start:'2030-01-01T00:00' }], weekly:[] },t);
    for (const clockMode of ['timed','session']) {
        const { state } = game({ clockMode,schedule });
        const successive = JSON.parse(JSON.stringify(state));
        settleRounds(state,t+7*minutes);
        for (let round=1;round<=7;round++) settleRounds(successive,t+round*minutes);
        expect(state.roundNumber).toBe(7);
        expect(state.council).toEqual(successive.council);
        expect(state.players).toEqual(successive.players);
        state.status = 'paused';
        expect(settleRounds(state,t+8*minutes)).toBe(false);
        state.status = 'terminated';
        expect(settleRounds(state,t+9*minutes)).toBe(false);
    }
});

test('administrative activation starts on a current boundary, and explicit suspension stays off', () => {
    const state = newState({mode:'custom',creator:'old-host',name:'Old host',economyVersion:2});
    join(state,'old-guest','Old guest');
    start(state,t);
    accrueRounds(state,3);
    expect(() => adminCommand(state,{action:'councilInitialize',confirmRound:2,reason:'Review'},t,true)).toThrow('Review the round');
    expect(state.council).toBeUndefined();
    adminCommand(state,{action:'councilInitialize',confirmRound:3,reason:'Review'},t,true);
    expect(state.council.activateAt).toBe(4);
    expect(state.council.results).toEqual([]);
    accrueRounds(state,1);
    expect(state.council.results).toContainEqual({type:'councilActivated',round:4});
    expect(state.council.results.every(event=>event.round>=4)).toBe(true);
    expect(() => adminCommand(state,{action:'councilInitialize',confirmRound:4,reason:'Review'},t,true)).toThrow();
    adminCommand(state,{action:'councilPolicy',policy:{enabled:false},reason:'Suspend council'},t,true);
    accrueRounds(state,5);
    expect(state.council.policy.enabled).toBe(false);
    expect(state.council.drop).toBeUndefined();
});

test('Council override bounds do not alter Standard and restoration invalidates a pending electorate', () => {
    const { state,jurors,living } = game();
    accrueRounds(state,2);
    expect(() => adminCommand(state,{ action:'councilRules',rules:{awardCap:200},reason:'Bad test limit' },t,true)).toThrow();
    adminCommand(state,{ action:'councilRules',rules:{awardRatio:2,awardCap:4},reason:'Fictional exercise' },t,true);
    expect(state.council.jury.pool).toBe(3);
    expect(state.settings.apIncome).toBe(1);
    const juror=jurors[0];
    council.operate(state,juror,{action:'juryVote',closes:state.council.jury.closes,choice:living[0].id});
    const tile=state.map.terrainRows.flatMap((row,y)=>[...row].flatMap((type,x)=>
        ['.','F','M'].includes(type) && living.every(actor=>actor.position.x!==x || actor.position.y!==y) ? [{x,y}] : []))[0];
    adminCommand(state,{action:'restoreActor',target:juror.id,tile,values:{ap:0,hp:1,wood:0,metal:0,range:1},reason:'Restore drill'},t,true);
    expect(state.council.secret.jury[juror.id]).toBeUndefined();
    expect(state.council.jury.electorate).not.toContain(juror.id);
    expect(juror.hp).toBe(1);
});
test('political view reports the actual voting rules and odd-roster victory threshold', () => {
    const { state, jurors, living } = game({count:9, dead:5});
    state.council.rules = {minorJurors:4, majorJurors:5, minorPercent:60, majorPercent:60};
    accrueRounds(state,2);
    const view = council.view(state,jurors[0]);
    expect(view.legislationRequirements.medical).toEqual({minimum:4,numerator:60,denominator:100,inclusive:false});
    expect(view.legislationRequirements.embargo).toEqual({minimum:5,numerator:60,denominator:100,inclusive:true});
    expect(view.victory).toEqual({survivors:4,eliminated:5,requiredEliminations:5,minimumSurvivors:2});
    const { closes, proposals } = state.council.session;
    council.operate(state,jurors[0],{action:'proposal',bill:'medical',title:'Discount'});
    council.operate(state,jurors[1],{action:'proposal',bill:'infrastructure'});
    for (const juror of jurors) council.operate(state,juror,{action:'billVote',choice:jurors.indexOf(juror) < 3 ? proposals[0].id : proposals[1].id,closes});
    expect(council.view(state,jurors[0]).session.own).toBe(proposals[0].id);
    expect(council.view(state,living[0]).session.own).toBeUndefined();
    accrueRounds(state,2);
    expect(state.council.active).toBeUndefined();
    const next = state.council.session;
    council.operate(state,jurors[0],{action:'proposal',bill:'embargo',title:'Embargo'});
    council.operate(state,jurors[1],{action:'proposal',bill:'medical'});
    for (const [index,juror] of jurors.entries()) council.operate(state,juror,{action:'billVote',choice:next.proposals[index < 3 ? 0 : 1].id,closes:next.closes});
    accrueRounds(state,2);
    expect(state.council.active.bill).toBe('embargo');
    expect(() => council.operate(state,living[0],{action:'collectivePropose'})).not.toThrow();
});

test('five substantive votes among ten jurors decide a bill while abstentions and restored actors do not count', () => {
    const {state,jurors,living} = game({count:13,dead:9});
    eliminate(state,living[2]);
    expect(council.view(state,living[2]).session.eligible).toBe(true);
    council.operate(state,living[2],{action:'proposal',bill:'medical',title:'Ignored'});
    council.operate(state,jurors[0],{action:'proposal',bill:'industry'});
    const {proposals,closes} = state.council.session;
    expect(proposals[0].title).toBe('Medical Subsidy');
    const vote = (actor,choice) => council.operate(state,actor,{action:'billVote',choice,closes});
    for (const juror of jurors.slice(0,3)) vote(juror,proposals[0].id);
    for (const juror of jurors.slice(3,5)) vote(juror,proposals[1].id);
    for (const juror of jurors.slice(5,8)) vote(juror,null);
    expect(()=>vote(living[0],proposals[0].id)).toThrow('closed');
    accrueRounds(state,2);
    expect(state.council.active.bill).toBe('medical');
});

test.each([false,true])('legislation with no valid majority remains inactive (tie: %s)', tie => {
    const {state,living,jurors}=game();
    council.operate(state,jurors[0],{action:'proposal',bill:'medical'});
    const {proposals,closes}=state.council.session;
    if (tie) council.operate(state,jurors[1],{action:'proposal',bill:'industry'});
    council.operate(state,jurors[0],{action:'billVote',closes,choice:tie ? proposals[0].id : null});
    council.operate(state,jurors[1],{action:'billVote',closes,choice:tie ? proposals[1].id : null});
    accrueRounds(state,2);
    expect(state.council.active).toBeUndefined();
    expect(state.council.results).toContainEqual({type:'legislationClosed',round:2});
    expect(living.every(actor=>actor.hp>0)).toBe(true);
});

test('an existing ballot retains its original electorate and denominator until the next window', () => {
    const {state,jurors,living}=game({count:8,dead:4});
    accrueRounds(state,2);
    delete state.council.session.version;
    const closes=state.council.session.closes;
    eliminate(state,living.at(-1));
    expect(council.view(state,living.at(-1)).session.eligible).toBe(false);
    council.operate(state,jurors[0],{action:'proposal',bill:'medical',title:'Original title'});
    council.operate(state,jurors[0],{action:'billVote',closes,choice:state.council.session.proposals[0].id});
    accrueRounds(state,2);
    expect(state.council.active).toBeUndefined();
    expect(council.view(state,living.at(-1)).session.eligible).toBe(true);
});
