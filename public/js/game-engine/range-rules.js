const rangeRules = (() => {
    function inRange(position, target, range) {
        return Math.sqrt(Math.pow(target.x - position.x, 2) + Math.pow(target.y - position.y, 2)) <= range;
    }

    function transferRange(range, offset) {
        // The existing server rule treats both a zero and a negative offset as unlimited.
        return offset && offset > 0 ? range + offset : Infinity;
    }

    return { inRange, transferRange };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = rangeRules;
