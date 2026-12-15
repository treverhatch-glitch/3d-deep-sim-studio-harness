/** A whole number of milliseconds, at least 1: spawnSync and spawn throw ERR_OUT_OF_RANGE for a fractional timeout. */
export const wholeMs = (x) => Math.max(1, Math.round(Number(x) || 0));
