/**
 * harness/config-schemas/brief.mjs — studio/game.json `brief`: the "Evidence" section of a task's brief
 * (harness/focus-evidence.mjs). evidenceWords: the most words it may take, 0 for no section at all. evidenceShare: the
 * share of tasks that get it (0 to 1, by a hash of the task id) while its cost is measured against the tasks without it.
 */
export const EVIDENCE_DEFAULTS = Object.freeze({ evidenceWords: 900, evidenceShare: 0.5 });
const LEAST = 150;
const MOST = 5000;
const good = {
  evidenceWords: (v) => v === 0 || (Number.isInteger(v) && v >= LEAST && v <= MOST),
  evidenceShare: (v) => typeof v === 'number' && v >= 0 && v <= 1,
};
const wants = { evidenceWords: `0 or a whole number from ${LEAST} to ${MOST}`, evidenceShare: 'a number from 0 to 1' };

/** { words, share } in `game` (the parsed studio/game.json); a value that is unset or out of range is the default. */
export function briefEvidence(game) {
  const of = (k) => (good[k](game?.brief?.[k]) ? game.brief[k] : EVIDENCE_DEFAULTS[k]);
  return { words: of('evidenceWords'), share: of('evidenceShare') };
}

export default {
  id: 'brief',
  keys: ['brief'],
  starterDefaults: { brief: { ...EVIDENCE_DEFAULTS } },
  validate(cfg) {
    const b = cfg?.brief;
    if (b === undefined) return [];
    if (!b || typeof b !== 'object' || Array.isArray(b)) return ['brief is not an object'];
    const said = (v) => String(JSON.stringify(v)).slice(0, 40);
    return Object.keys(b).flatMap((k) => {
      if (!good[k]) return [`brief.${k} is not a setting (${Object.keys(good).join(', ')})`];
      return good[k](b[k]) ? [] : [`brief.${k} ${said(b[k])} is not ${wants[k]}`];
    });
  },
};
