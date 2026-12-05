const { makeMap, GameError } = require('./map');

const presets = [
    ['brookfield', 'Brookfield', 4, 6, require('../../config/maps/brookfield.json')],
    ['crossford', 'Crossford', 7, 9, require('../../config/maps/crossford.json')],
    ['timber-reach', 'Timber Reach', 10, 12, require('../../config/maps/timber-reach.json')],
    ['twinford', 'Twinford', 13, 16, require('../../config/maps/twinford.json')],
    ['riverlands-c', 'Riverlands C', 17, 20, require('../../config/maps/riverlands-c.json')],
    ['longwater', 'Longwater', 21, 25, require('../../config/maps/longwater.json')]
].map(([id, name, min, max, template]) => ({ id, name, min, max, template }));

function presetMap(id) {
    const preset = presets.find(item => item.id === id);
    if (!preset) throw new GameError('Choose a built-in battlefield.');
    return makeMap(preset.template);
}

module.exports = { presets, presetMap };
