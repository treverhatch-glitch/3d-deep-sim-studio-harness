/**
 * harness/lane-groups.mjs: the order in which a train batch's lanes run, as pure functions (no file, process or network):
 *   footprintOf      the test names a lane's changed files touch, from the focus map and observed results ('*' = unknown)
 *   groupLanes       lanes that share a test run together; groups run fail-first (risk, unknown, size, then queue order)
 *   firstRedMinutes  a replay: the virtual minutes until the first group holding a red lane has run
 * For the owner of the train: a lane that will go red fails early, and lanes that touch the same tests share one group.
 */

const UNKNOWN = '*';

/** The test-name tokens of a focus-map filter; `$1` is the match's first group. */
function tokensOf(filter, m) {
  const group = m?.[1] ?? '';
  return String(filter ?? '')
    .split(/[;|]/)
    .map((t) => t.replace(/\$1/g, () => group).trim())
    .filter(Boolean);
}

/**
 * The sorted unique tokens of a lane's changed files. Each file gives the tokens of the first map entry that matches it
 * (an entry whose regex is invalid is skipped); a file no entry matches gives '*'. Every observed prefix a file starts
 * with adds its test names.
 */
export function footprintOf({ files, map, observed } = {}) {
  const compiled = [];
  for (const entry of Array.isArray(map) ? map : []) {
    if (typeof entry?.match !== 'string') continue;
    try {
      compiled.push({ entry, re: new RegExp(entry.match) });
    } catch {
      // an invalid regex entry is skipped
    }
  }
  const tokens = new Set();
  const prefixes = Object.entries(observed && typeof observed === 'object' ? observed : {});
  for (const file of (Array.isArray(files) ? files : []).filter((f) => typeof f === 'string')) {
    let matched = false;
    for (const c of compiled) {
      const m = c.re.exec(file);
      if (!m) continue;
      matched = true;
      for (const t of tokensOf(c.entry.filter, m)) tokens.add(t);
      break;
    }
    if (!matched) tokens.add(UNKNOWN);
    for (const [prefix, names] of prefixes) {
      if (!file.startsWith(prefix)) continue;
      for (const t of Array.isArray(names) ? names : []) if (String(t).trim()) tokens.add(String(t).trim());
    }
  }
  return [...tokens].sort();
}

/**
 * Groups lanes (in queue order) that share a footprint token; union-find, so sharing is transitive. A lane with '*' in
 * its footprint is alone in its own group. Groups run fail-first: group risk (the max of its lanes', default 0) descending,
 * then groups with an unknown footprint, then smaller groups, then the queue position of their first lane.
 */
export function groupLanes({ lanes, risk } = {}) {
  const list = (Array.isArray(lanes) ? lanes : []).map((l) => ({
    task: l?.task,
    fp: Array.isArray(l?.footprint) ? l.footprint.map(String) : [],
  }));
  const parent = list.map((_, i) => i);
  const find = (i) => {
    let x = i;
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const owner = new Map(); // token -> the first lane index that holds it
  list.forEach((lane, i) => {
    if (lane.fp.includes(UNKNOWN)) return;
    for (const t of lane.fp) {
      if (owner.has(t)) union(owner.get(t), i);
      else owner.set(t, i);
    }
  });
  const byRoot = new Map();
  list.forEach((_, i) => {
    const r = find(i);
    if (!byRoot.has(r)) byRoot.set(r, []);
    byRoot.get(r).push(i);
  });
  const riskOf = (task) => {
    const r = Number(risk?.[task]);
    return Number.isFinite(r) ? r : 0;
  };
  const groups = [...byRoot.values()].map((idx) => {
    const tokens = [...new Set(idx.flatMap((i) => list[i].fp))].sort();
    return {
      lanes: idx.map((i) => list[i].task),
      tokens,
      risk: Math.max(...idx.map((i) => riskOf(list[i].task))),
      unknown: tokens.includes(UNKNOWN),
      size: idx.length,
      first: idx[0],
    };
  });
  groups.sort((a, b) => (b.risk - a.risk)
    || (Number(b.unknown) - Number(a.unknown))
    || (a.size - b.size)
    || (a.first - b.first));
  const out = groups.map((g) => ({ lanes: g.lanes, tokens: g.tokens, risk: g.risk }));
  return { groups: out, order: out.flatMap((g) => g.lanes) };
}

/**
 * A replay: lanes run in `order`, and a group (from `groups`; a lane in no group is a group of its own) runs at its first
 * lane and takes minutesPerGroup(group). Returns the minutes at which the first group holding a red task has finished,
 * or { minutes: null } when no red task is in the order.
 */
export function firstRedMinutes({ order, redTasks, minutesPerGroup, groups } = {}) {
  const seq = Array.isArray(order) ? order : [];
  const red = new Set(Array.isArray(redTasks) ? redTasks : []);
  if (!seq.some((t) => red.has(t))) return { minutes: null };
  const groupOf = new Map();
  for (const g of Array.isArray(groups) ? groups : []) for (const t of g?.lanes ?? []) groupOf.set(t, g);
  const ran = new Set();
  let minutes = 0;
  for (const task of seq) {
    const g = groupOf.get(task) ?? { lanes: [task], tokens: [], risk: 0 };
    if (ran.has(g)) continue;
    ran.add(g);
    minutes += typeof minutesPerGroup === 'function' ? Number(minutesPerGroup(g)) || 0 : 0;
    if (g.lanes.some((t) => red.has(t))) return { minutes, group: g };
  }
  return { minutes: null };
}

/**
 * The lanes a failing test is suspected of when nobody owns it by class or file: those whose footprint holds the test's
 * class (the last name before the method). A lane with an unknown footprint (`*`) is no specific suspect, and a test
 * that more than `max` lanes touch is nobody's in particular. { <test>: [tasks] }; a suspicion for the alone-proof only.
 */
export function footprintOwners({ tests = [], lanes = [], max = 3 } = {}) {
  const out = {};
  for (const t of Array.isArray(tests) ? tests : []) {
    const cls = String(t).replace(/\(.*$/s, '').split('.').slice(0, -1).pop() || '';
    if (!cls) continue;
    const hit = (Array.isArray(lanes) ? lanes : [])
      .filter((l) => Array.isArray(l?.footprint) && !l.footprint.includes(UNKNOWN)
        && l.footprint.some((tok) => tok === cls || tok.split('.').pop() === cls))
      .map((l) => l.task);
    if (hit.length && hit.length <= max) out[t] = hit;
  }
  return out;
}
