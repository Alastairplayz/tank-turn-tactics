const legacyWritesEnabled = () => process.env.BOP_LEGACY_WRITES === 'enabled' ||
    (process.env.NODE_ENV === 'test' && process.env.BOP_LEGACY_WRITES !== 'disabled');
module.exports = {legacyWritesEnabled};
