/**
 * harness/config-schemas/kickoff.mjs: studio/game.json kickoff.requireSignedV2. true: no build task starts until the Game
 * Bible is version 2, complete and signed (harness/bible-v2.mjs). A version 2 Bible is held to that without the key.
 */
export default {
  id: 'kickoff',
  keys: ['kickoff.requireSignedV2'],
  starterDefaults: {},
  validate(cfg) {
    const v = cfg?.kickoff?.requireSignedV2;
    return v === undefined || typeof v === 'boolean' ? []
      : [`kickoff.requireSignedV2 ${String(JSON.stringify(v)).slice(0, 40)} is not true or false`];
  },
};
