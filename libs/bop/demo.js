const { requireRule, performAs } = require('./actions');
const { accrueRounds } = require('./lifecycle');

const demoRoster = ['Amber Atlas','Birch Beacon','Copper Comet','Dune Dial','Ember Echo','Flint Fable','Grove Glyph','Harbor Halo','Iris Isle','Jade Junction','Kite Key','Larch Lantern','Moss Meridian','Nova Nook','Opal Orbit','Pine Prism','Quartz Quill','Reed Relay','Sable Signal','Tern Tower'];
const configurations = {
    opening: { title: 'Opening', points: [[0,1],[1,0]] },
    industrial: { title: 'Industrial midgame', points: [[0,1],[2,1],[14,1],[8,0]] },
    offensive: { title: 'Coordinated offensive', points: [[0,0],[0,1],[2,0],[0,2]] }
};

function scenario(name) {
    requireRule(typeof name === 'string' && Object.hasOwn(configurations, name), 'This demonstration scenario is unavailable.');
    const { title, points } = configurations[name];
    return { name, title, version: 1, spawns: points.map(([x,y]) => ({x,y})) };
}

function stageDemonstration(state, now) {
    if (!state.demonstration) return;
    const demo = scenario(state.demonstration.name);
    requireRule(state.demonstration.version === demo.version && state.mode === 'sandbox' && state.clockMode === 'manual'
        && state.players.length === demoRoster.length && state.players.every(actor => actor.fictional === true && actor.user === null),
    'The stored demonstration configuration is invalid.', 409);
    if (demo.name !== 'industrial') return { scenario: demo.name };
    const [wood, metal, demolisher, builder] = state.players;
    const actions = [];
    function run(actor, input) {
        actions.push({ actor: actor.id, action: input.action, details: performAs(state, actor, input, now).details });
    }
    const grants = [{ actor: wood.id, wood: state.settings.fortWood },
        { actor: demolisher.id, ap: state.settings.demolishFactoryAp },
        { actor: builder.id, wood: state.settings.buildBridgeWood }];
    wood.wood += grants[0].wood;
    demolisher.ap += grants[1].ap;
    builder.wood += grants[2].wood;
    run(wood, { action:'move', path:[{ x:1,y:1 }] });
    run(metal, { action:'move', path:[{ x:3,y:1 }] });
    run(demolisher, { action:'move', path:[{ x:15,y:1 }] });
    run(demolisher, { action:'demolishFactory' });
    run(wood, { action:'buildFort' });
    run(builder, { action:'move', path:[{ x:9,y:0,buildBridge:true }] });
    const production = accrueRounds(state, 1);
    return { scenario: demo.name, grants, actions, production };
}

module.exports = { scenario, demoRoster, stageDemonstration };
