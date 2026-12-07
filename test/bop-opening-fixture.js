const { randomUUID } = require('crypto');
const Game = require('../models/GameModel');
const { newState, join, start } = require('../libs/bop/lifecycle');
const { configuration } = require('../libs/bop/daily_clock');
const { validateSchedule } = require('../libs/bop/session_clock');
const { adminCommand } = require('../libs/bop/admin');
const { transition, VERSION } = require('../libs/bop/store');
const opening = require('../libs/bop/opening_work');
const council = require('../libs/bop/council');

const at = label => Date.parse(label + '+08:00');
const closed = at('2026-12-08T20:30:00');
const opens = at('2026-12-08T21:00:00');
const minute = 60000;
const tile = (x,y) => ({x,y});
const user = n => n.toString(16).padStart(24,'0');
const map = {width:8,height:8,terrainRows:Array(8).fill('........')};
const clock = now => () => now;
const schedule = { zone:'Asia/Singapore',duration:60,weekly:[],once:[
    {start:'2026-12-08T21:00'},{start:'2026-12-09T21:00'}
] };

async function fixture({ dailyMode='scheduled', timing='daily', dailySchedule=schedule, apTime='21:00',
    players=3, lobby=false, adjMap=map, creator=user(1) } = {}) {
    const state = newState({mode:'custom',clockMode:timing,creator,name:'Existing host',map:adjMap,
        settings:{startingAp:0,apIncome:2,roundInterval:10}, economyVersion:2,
        dailyClock:timing==='daily' ? configuration({ mode:dailyMode,apTime,schedule:dailySchedule },closed) : undefined,
        sessionSchedule:timing==='session' ? validateSchedule(dailySchedule,closed) : undefined});
    for (let index=2;index<=players;index++) join(state,user(index),'Original '+index);
    council.initialize(state,council.policy({events:false},true),'local-opening-fixture');
    if (!lobby) {
        start(state,closed);
        state.players.forEach((actor,index)=>{ actor.position=tile(index+1,2); });
    }
    return Game.createWithInviteCode({name:'Existing campaign',creator_id:creator,ruleset:VERSION,
        hasStarted:!lobby, ...(lobby ? {} : {startedAt:new Date(closed)}),bop:state,size:adjMap});
}

const put = (game, actor, now, path, version=0, requestId=randomUUID()) => transition(game.id,{
    clock:clock(now),openingWrite:true,apply:(state,at)=>opening.premove(state,state.players[actor],{orders:[{action:'move',path}],version,requestId},at)
});
const read = (game, now) => transition(game.id,{clock:clock(now)});
const changeTiming = (game, now, operation, input={}) => transition(game.id,{clock:clock(now),
    action:'campaignTiming',apply:state=>adminCommand(state,{action:'campaignTiming',operation,reason:'Test timing',confirm:true,...input},now)});

module.exports = { fixture, at, opens, closed, tile, put, read, changeTiming, clock, minute, user, schedule, map };
