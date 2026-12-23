/**
 * harness/config-schemas/shards.mjs — studio/game.json `shards`: which files each test assembly reads, for
 * harness/engines/unity/modularity.mjs deriveLaneReadSets. { globalDataReads: [glob], dataReads: { <assembly>: [glob] },
 * <assembly>: { dataReads: [glob], reads: [glob] } }; every glob is relative to the engine project.
 */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const globOk = (g) => typeof g === 'string' && g.trim() !== ''
  && !/^([\\/]|[A-Za-z]:)/.test(g) && !g.split(/[\\/]/).includes('..');

function globs(at, v) {
  if (!Array.isArray(v)) return [`${at} ${said(v)} is not a list of globs`];
  return v.filter((g) => !globOk(g)).map((g) => `${at} has ${said(g)}: a glob is a relative path inside the project`);
}

function shard(name, v) {
  if (!NAME.test(name)) return [`shards.${name} is not an assembly name`];
  if (!isObj(v)) return [`shards.${name} ${said(v)} is not an object`];
  return Object.entries(v).filter(([k]) => !k.startsWith('_')).flatMap(([k, list]) => (['reads', 'dataReads'].includes(k)
    ? globs(`shards.${name}.${k}`, list) : [`shards.${name}.${k} is not a known key (reads, dataReads)`]));
}

export default {
  id: 'shards',
  keys: ['shards'],
  starterDefaults: {},
  validate(cfg) {
    const s = cfg?.shards;
    if (s === undefined) return [];
    if (!isObj(s)) return [`shards ${said(s)} is not an object`];
    return Object.entries(s).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
      if (k === 'globalDataReads') return globs('shards.globalDataReads', v);
      if (k !== 'dataReads') return shard(k, v);
      if (!isObj(v)) return [`shards.dataReads ${said(v)} is not an object`];
      return Object.entries(v).flatMap(([n, list]) => globs(`shards.dataReads.${n}`, list));
    });
  },
};
