/**
 * harness/config-schemas/gates.mjs: studio/game.json gates.strictStopGate. true: a stop gate that cannot finish its fast
 * checks holds the session's end instead of letting it pass with a note (.claude/hooks/stop-gate.mjs).
 */
export default {
  id: 'gates',
  keys: ['gates.strictStopGate'],
  starterDefaults: {},
  validate(cfg) {
    const v = cfg?.gates?.strictStopGate;
    return v === undefined || typeof v === 'boolean' ? []
      : [`gates.strictStopGate ${String(JSON.stringify(v)).slice(0, 40)} is not true or false`];
  },
};
