/**
 * harness/config-schemas/train-verify.mjs — engines.<x>.landRecords in studio/game.json: globs of the files a land script
 * writes about its landings in the engine repo. A tip that differs from the last checked one by such files only takes over
 * its post-land verdict (harness/pipelines/train-verify/post-land.mjs). Documents, and text or data files the land script
 * was seen to commit after a merge, count without it.
 */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export default {
  id: 'train-verify',
  keys: ['engines.*.landRecords'],
  starterDefaults: {},
  validate(cfg) {
    return Object.entries(isObj(cfg?.engines) ? cfg.engines : {}).flatMap(([x, e]) => {
      const v = e?.landRecords;
      if (v === undefined) return [];
      const at = `engines.${x}.landRecords`;
      if (!Array.isArray(v) || v.some((g) => typeof g !== 'string' || !g.trim())) return [`${at} is not a list of path globs`];
      const wide = v.filter((g) => /^[*/\\. ]+$/.test(g));
      return wide.map((g) => `${at} ${JSON.stringify(g)} covers every file: no tip would be checked again`);
    });
  },
};
