/**
 * harness/config-schemas/lanes.mjs: studio/game.json tests.* (how long one test shard may take and what a test with no
 * recorded time counts as) and the frozen shape of studio/system-lanes.json, which harness/pipelines/lane-hardware reads:
 * one system lane per planned system or asset family, with the assemblies, asset folders and tests it owns.
 */
export const LANE_CLASSES = Object.freeze([
  'core-sim', 'gameplay', 'combat', 'economy', 'ai-agents', 'world-nav', 'ui-hud', 'audio-vo', 'art-vfx', 'integration',
]);
export const LANE_KEYS = Object.freeze([
  'laneId', 'laneClass', 'systemId', 'asmdefs', 'dependsOn', 'assetFolders', 'testBuckets', 'resourceProfile',
]);
/**
 * The defaults. 120 s is the top of the 60 to 120 s an engine start takes. The two per-class figures are not measured: they
 * stand in until a run is recorded.
 */
export const TEST_DEFAULTS = Object.freeze({
  targetShardMaxMin: 10, splitThresholdRatio: 0.85, playModeIncluded: true,
  defaultEditModeSec: 30, defaultPlayModeSec: 120, unityBootOverheadSec: 120,
});
const RANGE = { targetShardMaxMin: [1, 120], splitThresholdRatio: [0.1, 1], defaultEditModeSec: [1, 3600], defaultPlayModeSec: [1, 3600],
  unityBootOverheadSec: [0, 900] };

const said = (v) => String(JSON.stringify(v)).slice(0, 40);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const LANE_ID = /^[a-z0-9][a-z0-9-]*$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const BUCKET = /^(?:EditMode|PlayMode)\.[A-Za-z0-9_.]+(?:\.\*)?$/;
const folderOk = (f) => typeof f === 'string' && /^Assets\/.+\/$/.test(f) && !f.split('/').includes('..') && !f.includes('\\');

/** tests.* laid over the defaults. */
export const testsOf = (cfg) => ({ ...TEST_DEFAULTS, ...(isObj(cfg?.tests) ? cfg.tests : {}) });

function profileProblems(at, p) {
  if (!isObj(p)) return [`${at}.resourceProfile is not an object`];
  const out = [];
  if (!(Number(p.cpuWeight) > 0)) out.push(`${at}.resourceProfile.cpuWeight ${said(p.cpuWeight)} is not a number over 0`);
  if (!(Number(p.ramReserveGb) >= 0)) out.push(`${at}.resourceProfile.ramReserveGb ${said(p.ramReserveGb)} is not a number of 0 or more`);
  if (typeof p.requiresUnity !== 'boolean') out.push(`${at}.resourceProfile.requiresUnity ${said(p.requiresUnity)} is not true or false`);
  return out;
}

function laneProblems(lane, i) {
  const at = isObj(lane) && lane.laneId ? `lane ${said(lane.laneId)}` : `lanes[${i}]`;
  if (!isObj(lane)) return [`${at} is not an object`];
  const out = LANE_KEYS.filter((k) => lane[k] === undefined).map((k) => `${at} has no ${k}`);
  out.push(...Object.keys(lane).filter((k) => !k.startsWith('_') && !LANE_KEYS.includes(k))
    .map((k) => `${at}.${k} is not a key of a lane`));
  if (out.length) return out;
  const list = (k, ok) => {
    if (!Array.isArray(lane[k])) out.push(`${at}.${k} is not a list`);
    else out.push(...lane[k].filter((v) => !ok(v)).map((v) => `${at}.${k} has ${said(v)}`));
  };
  if (!LANE_ID.test(String(lane.laneId))) out.push(`${at}: a laneId is lower case letters, digits and dashes`);
  if (!LANE_CLASSES.includes(lane.laneClass)) out.push(`${at}.laneClass ${said(lane.laneClass)} is not one of ${LANE_CLASSES.join(', ')}`);
  if (lane.systemId !== null && typeof lane.systemId !== 'string') out.push(`${at}.systemId is not a text or null`);
  list('asmdefs', (v) => typeof v === 'string' && NAME.test(v));
  list('dependsOn', (v) => typeof v === 'string' && LANE_ID.test(v));
  list('assetFolders', folderOk);
  for (const k of ['headless', 'playthrough']) {
    const b = lane.testBuckets?.[k];
    if (!Array.isArray(b)) out.push(`${at}.testBuckets.${k} is not a list`);
    else out.push(...b.filter((v) => !BUCKET.test(String(v)))
      .map((v) => `${at}.testBuckets.${k} has ${said(v)} (EditMode.<name>.* or PlayMode.<name>.*)`));
  }
  return [...out, ...profileProblems(at, lane.resourceProfile)];
}

/** A cycle in the lanes' dependsOn as [a, b, ..., a], or null. */
export function laneCycle(lanes) {
  const by = new Map(lanes.map((l) => [l.laneId, l.dependsOn || []]));
  const done = new Set();
  const visit = (id, trail) => {
    if (trail.includes(id)) return [...trail.slice(trail.indexOf(id)), id];
    if (done.has(id) || !by.has(id)) return null;
    for (const d of by.get(id)) { const c = visit(d, [...trail, id]); if (c) return c; }
    done.add(id);
    return null;
  };
  for (const id of by.keys()) { const c = visit(id, []); if (c) return c; }
  return null;
}

/** What is wrong with a system-lanes.json: its shape, a name or folder two lanes own, an unknown lane, a cycle. [] = sound. */
export function systemLanesProblems(doc) {
  if (!isObj(doc) || doc.schemaVersion !== '1.0.0' || !Array.isArray(doc.lanes)) {
    return ['system-lanes.json is not { schemaVersion: "1.0.0", lanes: [...] }'];
  }
  const out = doc.lanes.flatMap(laneProblems);
  if (out.length) return out;
  const ids = new Set();
  const owned = new Map();
  for (const l of doc.lanes) {
    if (ids.has(l.laneId)) out.push(`lane "${l.laneId}" is listed twice`);
    ids.add(l.laneId);
    for (const x of [...l.asmdefs, ...l.assetFolders]) {
      if (owned.has(x)) out.push(`${x} is owned by "${owned.get(x)}" and "${l.laneId}"`);
      owned.set(x, l.laneId);
    }
  }
  for (const l of doc.lanes) {
    out.push(...l.dependsOn.filter((d) => !ids.has(d)).map((d) => `lane "${l.laneId}" depends on "${d}", which is not a lane`));
  }
  const cycle = laneCycle(doc.lanes);
  return cycle ? [...out, `the lanes depend on each other in a circle: ${cycle.join(' -> ')}`] : out;
}

export default {
  id: 'lanes',
  keys: Object.keys(TEST_DEFAULTS).map((k) => `tests.${k}`),
  starterDefaults: { tests: { targetShardMaxMin: 10, playModeIncluded: true, splitThresholdRatio: 0.85 } },
  validate(cfg) {
    const t = cfg?.tests;
    if (t === undefined) return [];
    if (!isObj(t)) return [`tests ${said(t)} is not an object`];
    const out = Object.entries(RANGE).filter(([k, [lo, hi]]) => t[k] !== undefined
      && !(typeof t[k] === 'number' && t[k] >= lo && t[k] <= hi))
      .map(([k, [lo, hi]]) => `tests.${k} ${said(t[k])} is not a number from ${lo} to ${hi}`);
    if (t.playModeIncluded !== undefined && typeof t.playModeIncluded !== 'boolean') {
      out.push(`tests.playModeIncluded ${said(t.playModeIncluded)} is not true or false`);
    }
    const odd = Object.keys(t).filter((k) => !k.startsWith('_') && !(k in TEST_DEFAULTS));
    return [...out, ...odd.map((k) => `tests.${k} is not a setting (${Object.keys(TEST_DEFAULTS).join(', ')})`)];
  },
};
