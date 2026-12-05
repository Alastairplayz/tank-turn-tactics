const daily = require('../libs/bop/daily_clock');
const council = require('../libs/bop/council');
const { newState, join, start, settleRounds } = require('../libs/bop/lifecycle');
const { adminCommand } = require('../libs/bop/admin');
const { eliminate, performAs } = require('../libs/bop/actions');
const { INDUSTRY_VERSION } = require('../libs/bop/settings');

const at = value => Date.parse('2032-' + value + ':00Z');
const schedule = {zone:'UTC',duration:60,weekly:[],once:[]};
const manual = {mode:'manual',apTime:'19:00',schedule};
function campaign(config = manual, time = at('01-03T18:00')) {
    const state = newState({mode:'custom',creator:'host',name:'Host',clockMode:'daily',economyVersion:INDUSTRY_VERSION,
        settings:{startingAp:9,apIncome:3},dailyClock:daily.configuration(config,time)});
    for (let i=0;i<7;i++) join(state,'participant'+i,'Participant '+i);
    council.initialize(state,council.policy({},true),'daily-fixture');
    start(state,time);
    return state;
}
function command(state, operation, time, args = {}) {
    settleRounds(state,time);
    return adminCommand(state,{action:'campaignTiming',operation,reason:'Test campaign clock',confirm:true,...args},time);
}

test('first manual opening starts R1 once and closed days still run all round effects', () => {
    const state = campaign();
    const [host] = state.players;
    expect(state.roundNumber).toBe(0);
    expect(host.ap).toBe(0);
    expect(settleRounds(state,at('01-05T18:00'))).toBe(false);
    expect(()=>performAs(state,host,{action:'collectAllFactories'},at('01-05T18:00'))).toThrow('orders are closed');
    command(state,'open',at('01-05T19:00'));
    expect(host.ap).toBe(3);
    expect(state.roundNumber).toBe(1);
    expect(state.dailyClock.lastDate).toBe('2032-01-05');
    expect(state.dailyClock.next.at).toBe(at('01-06T19:00'));
    command(state,'close',at('01-05T19:01'));
    command(state,'open',at('01-05T19:02'));
    command(state,'close',at('01-05T19:03'));
    for (const actor of state.players.slice(2)) eliminate(state,actor);
    state.map.factories[0].owner=host.id;
    state.industry.claims[host.id]={'0,0':1};
    const juror=state.players.at(-1);
    council.operate(state,juror,{action:'juryVote',closes:2,choice:host.id});
    council.operate(state,juror,{action:'proposal',bill:'industry'});
    council.operate(state,juror,{action:'billVote',closes:2,choice:state.council.session.proposals[0].id});
    settleRounds(state,at('01-06T19:00'));
    expect(state.roundNumber).toBe(2);
    expect(host.ap).toBe(8);
    expect(host[state.map.factories[0].resource]).toBe(state.settings[state.map.factories[0].resource === 'wood' ? 'startingWood' : 'startingMetal'] + state.settings.production + 1);
    expect(state.industry).toMatchObject({round:2,claims:{}});
    expect(state.council.active).toMatchObject({bill:'industry',expires:3});
    expect(state.council.upcoming.arrival).toBe(3);
    expect(daily.status(state,at('01-06T19:00')).open).toBe(false);
    expect(settleRounds(state,at('01-06T19:00'))).toBe(false);
});

test('missed scheduled opening starts on the actual opening date and ignores prior daily times', () => {
    const state = campaign({...manual,mode:'scheduled',schedule:{...schedule,once:[{start:'2032-01-07T19:00'}]}});
    expect(daily.status(state,at('01-03T18:00')).nextCreditAt).toBe(at('01-07T19:00'));
    settleRounds(state,at('01-09T22:00'));
    expect(state.dailyClock.firstAt).toBe(at('01-07T19:00'));
    expect(state.roundNumber).toBe(3);
    expect(state.players[0].ap).toBe(9);
    expect(daily.status(state,at('01-09T22:00')).open).toBe(false);
    expect(()=>daily.configuration({...manual,mode:'scheduled',schedule:{...schedule,once:[{start:'2032-01-02T19:00'}]}},at('01-03T18:00')))
        .toThrow('future opening');
    expect(()=>daily.configuration({...manual,mode:'scheduled',schedule:{...schedule,once:[{start:'2032-01-04T19:00'},{start:'2032-01-04T19:01'}]}},at('01-03T18:00')))
        .toThrow('overlap');
});

test('timed extensions, date edits and full suspension keep a single ledger', () => {
    const state = campaign({...manual,mode:'always'});
    expect(state.players[0].ap).toBe(3);
    command(state,'close',at('01-03T18:01'));
    command(state,'duration',at('01-03T18:02'),{minutes:10});
    command(state,'duration',at('01-03T18:03'),{minutes:15});
    expect(state.dailyClock.override.until).toBe(at('01-03T18:27'));
    settleRounds(state,at('01-03T18:27'));
    expect(state.dailyClock.override).toBeUndefined();
    expect(daily.status(state,at('01-03T18:27')).open).toBe(true);
    command(state,'configure',at('01-03T18:28'),{config:{...manual,apTime:'23:00'}});
    expect(state.dailyClock.next).toEqual({at:at('01-04T23:00'),date:'2032-01-04'});
    command(state,'configure',at('01-04T05:00'),{config:{...manual,apTime:'23:00',schedule:{...schedule,zone:'Asia/Singapore'}}});
    expect(state.dailyClock.next.at).toBe(at('01-04T15:00'));
    settleRounds(state,at('01-04T15:00'));
    command(state,'configure',at('01-04T15:01'),{config:{...manual,apTime:'19:00'}});
    expect(state.dailyClock.next.at).toBe(at('01-05T19:00'));
    adminCommand(state,{action:'pause',reason:'Pause all rounds'},at('01-04T15:02'),true);
    expect(settleRounds(state,at('01-07T19:00'))).toBe(false);
    expect(()=>council.operate(state,state.players[0],{action:'collectivePropose'})).toThrow('closed');
    adminCommand(state,{action:'resume',reason:'Resume all rounds'},at('01-07T19:00'),true);
    expect(state.dailyClock.next.at).toBe(at('01-08T19:00'));
    settleRounds(state,at('01-08T19:00'));
    expect(state.roundNumber).toBe(3);
});

test('daily credits occur once through both DST transitions', () => {
    const spring = campaign({...manual,mode:'always',apTime:'02:30',schedule:{...schedule,zone:'America/New_York'}},at('03-13T15:00'));
    expect(spring.dailyClock.next.at).toBe(at('03-14T07:00'));
    settleRounds(spring,at('03-14T09:00'));
    expect(spring.roundNumber).toBe(2);
    const fall = campaign({...manual,mode:'always',apTime:'01:30',schedule:{...schedule,zone:'America/New_York'}},at('11-06T15:00'));
    expect(fall.dailyClock.next.at).toBe(at('11-07T05:30'));
    settleRounds(fall,at('11-07T07:00'));
    expect(fall.roundNumber).toBe(2);
});

test('an expired finite lobby schedule must be replaced before Start', ()=>{
    const created=Date.UTC(2035,1,3,18);
    const schedule={zone:'UTC',duration:60,weekly:[],once:[{start:'2035-02-03T19:00'}]};
    const {validateSchedule}=require('../libs/bop/session_clock');
    const {newState,join,start}=require('../libs/bop/lifecycle');
    const daily=require('../libs/bop/daily_clock');
    for (const [clockMode,clock] of [['session',{sessionSchedule:validateSchedule(schedule,created)}],
        ['daily',{dailyClock:daily.configuration({mode:'scheduled',apTime:'19:00',schedule},created)}]]) {
        const state=newState({mode:'custom',creator:'host',name:'Host',clockMode,...clock});
        join(state,'member','Member');
        expect(()=>start(state,created+86400000)).toThrow('no current or future opening');
        expect(state.status).toBe('lobby');
        expect(()=>start(state,created)).not.toThrow();
    }
});
