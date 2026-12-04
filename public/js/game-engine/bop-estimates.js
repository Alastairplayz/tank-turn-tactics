const bopEstimates = (() => {
    const fields = ['ap', 'hp', 'wood', 'metal', 'range'];
    const bounds = (estimate) => estimate.kind === 'unknown' ? null
        : estimate.kind === 'exact' ? [estimate.value, estimate.value] : [estimate.min, estimate.max];
    const valid = (number, min, max) => Number.isSafeInteger(number) && number >= min && number <= max;
    const limit = (field, settings) => field === 'hp' ? settings.maxHp
        : field === 'range' ? settings.maxRange : Number.MAX_SAFE_INTEGER;

    function normalize(input, field, settings, alive, meta = {}) {
        const message = field.toUpperCase() + ' requires valid whole-number endpoints.';
        if (!fields.includes(field) || !input || typeof input !== 'object' || Array.isArray(input)) throw new Error(message);
        if (input.kind === 'unknown') return { kind: 'unknown', ...meta };
        if (!['exact', 'interval'].includes(input.kind)) throw new Error(message);
        const [min, max] = bounds(input);
        const lower = field === 'hp' || field === 'range' ? (alive ? 1 : 0) : 0;
        if (!valid(min, lower, limit(field, settings)) || !valid(max, min, limit(field, settings))) throw new Error(message);
        return fromBounds(min, max, meta);
    }

    function fromBounds(min, max, meta) {
        if (!valid(min, 0, Number.MAX_SAFE_INTEGER) || !valid(max, min, Number.MAX_SAFE_INTEGER)) throw new Error('Projected reserves exceed supported bounds.');
        return min === max ? { kind: 'exact', value: min, ...meta } : { kind: 'interval', min, max, ...meta };
    }

    function metadata(estimate, mark) {
        return { source: estimate.source, projected: true, ...mark };
    }

    function shift(estimate, delta, mark) {
        if (delta === 0) return estimate;
        const provenance = metadata(estimate, mark);
        if (estimate.kind === 'unknown') {
            const knownDelta = (estimate.knownDelta || 0) + delta;
            if (!Number.isSafeInteger(knownDelta)) throw new Error('Known delta exceeds supported bounds.');
            return { kind: 'unknown', knownDelta, ...provenance };
        }
        const [lo, hi] = bounds(estimate);
        return fromBounds(lo + delta, hi + delta, provenance);
    }

    function costStatus(estimate, cost) {
        if (cost === 0) return 'guaranteed';
        const range = bounds(estimate);
        if (!range) return 'unknown';
        return range[0] >= cost ? 'guaranteed' : range[1] >= cost ? 'conditional' : 'unaffordable';
    }

    function narrow(estimate, low, high, mark) {
        const initial = bounds(estimate);
        if (!initial) throw new Error('An explicit estimate is required.');
        return fromBounds(Math.max(initial[0], low), Math.min(initial[1], high), {
            source: 'assumed', projected: true, ...mark
        });
    }

    function forecast(ap, cost, round, income, pendingIncome, max = 500) {
        const range = bounds(ap);
        if (!range) return null;
        const date = start => {
            if (start >= cost) return round;
            const rate = pendingIncome ?? income;
            if (!Number.isSafeInteger(rate) || rate <= 0) return null;
            const wait = Math.ceil((cost - start) / rate);
            return wait <= max ? round + wait : null;
        };
        return { possible: date(range[1]), guaranteed: date(range[0]) };
    }

    return { fields, bounds, limit, normalize, fromBounds, shift, narrow, costStatus, forecast };
})();
if (typeof module !== 'undefined') module.exports = bopEstimates;
