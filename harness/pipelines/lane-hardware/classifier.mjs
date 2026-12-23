/**
 * harness/pipelines/lane-hardware/classifier.mjs — which system lane (studio/system-lanes.json) owns an assembly, a test
 * fixture or a changed file, and which lanes a change can turn red.
 *   projectAt({ dir } | { repo, ref })   the project's assemblies, from a folder or from a commit
 *   laneIndex(doc, project)              the owner of every assembly, and the lanes' real dependencies
 *   affectedLanes(index, changed)        { all, lanes, why }: a file no lane owns selects every lane
 *   fixturesIn(project)                  the test classes in the source, each with its lane and the scene it loads
 * A lane is affected by its own files, by the files of the lanes it depends on, by every assembly its tests compile
 * against (whether dependsOn says so or not) and by its declared data reads. Reads only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { escapeRe, git, listCut, relPosix, slash } from '../../helpers.mjs';
import { filesAt } from '../../git-files.mjs';
import { globRe } from '../../merge-lane.mjs';
import { projectOf } from '../../engines/project.mjs';

const ROOT_OF = /^(.*?\/)?Assets(?:\/|$)/;
const kept = new Map(); // a commit's assemblies never change: one read per commit in this process

/** The one project folder of these assemblies: { prefix } or { why }. A folder whose name starts with "_" is a template. */
function prefixOf(nodes) {
  const all = [...new Set(nodes.map((n) => ROOT_OF.exec(n.dir)).filter(Boolean).map((m) => m[1] || ''))];
  const own = all.length > 1 ? all.filter((p) => !p.split('/').some((s) => s.startsWith('_'))) : all;
  return own.length === 1 ? { prefix: own[0] } : { why: own.length ? `${own.length} projects here (${own.join(', ')})`
    : 'no assembly under an Assets folder' };
}

function readProject({ dir, repo, ref }) {
  const all = dir ? projectOf().modules.scan(dir) : projectOf().modules.scan(null, { repo, ref });
  const { prefix, why } = prefixOf(all);
  if (prefix === undefined) return { ok: false, why, nodes: [], prefix: '', dir: dir || null };
  const texts = dir ? null : filesAt(repo, ref, all.map((n) => n.file));
  const text = (f) => {
    if (dir) return fs.readFileSync(path.join(dir, f), 'utf8');
    if (!texts.has(f)) throw new Error(`${f} can't be read at ${ref}`);
    return texts.get(f);
  };
  const nodes = all.filter((n) => n.dir.startsWith(`${prefix}Assets`)).map((n) => {
    try {
      const j = JSON.parse(text(n.file).replace(/^\uFEFF/, ''));
      return { ...n, ns: String(j.rootNamespace || n.name), noEngine: j.noEngineReferences === true };
    } catch (err) { return { ...n, ns: n.name, noEngine: false, unreadable: err.message }; }
  });
  const bad = nodes.find((n) => n.unreadable);
  return { ok: !bad, why: bad ? `${bad.file}: ${bad.unreadable}` : '', nodes, prefix, dir: dir || null };
}

/** The assemblies of a project folder, or of a commit (kept in this process by its id). */
export function projectAt({ dir = null, repo = null, ref = null } = {}) {
  if (dir) return readProject({ dir });
  const r = git(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (r.status !== 0) return { ok: false, why: `${ref} is not a commit of ${repo}`, nodes: [], prefix: '', dir: null };
  const sha = r.stdout.trim();
  const key = `${path.resolve(repo)}|${sha}`;
  if (!kept.has(key)) kept.set(key, readProject({ repo, ref: sha }));
  if (kept.size > 8) kept.delete(kept.keys().next().value);
  return kept.get(key);
}

/** Every assembly this one compiles against, itself included. */
function closureOf(node, graph) {
  const seen = new Map();
  const walk = (n) => {
    if (seen.has(n.name)) return;
    seen.set(n.name, n);
    for (const r of n.refs) { const t = projectOf().modules.resolve(r, graph.byName, graph.byGuid); if (t) walk(t); }
  };
  walk(node);
  return [...seen.values()];
}

/** The lane that owns an assembly: named by it, under a name it owns ("Game.Fishing.Extra"), else (a test) by what it tests. */
function ownerOf(node, doc, named, graph) {
  if (named.has(node.name)) return named.get(node.name);
  const under = [...named.keys()].filter((a) => a.includes('.') && node.name.startsWith(`${a}.`)).sort((a, b) => b.length - a.length)[0];
  if (under) return named.get(under);
  if (!node.test) return null;
  const refs = node.refs.map((r) => projectOf().modules.resolve(r, graph.byName, graph.byGuid)).filter((n) => n && !n.test);
  const lanes = [...new Set(refs.map((n) => named.get(n.name)).filter(Boolean))];
  const base = doc.lanes.find((l) => l.laneClass === 'core-sim')?.laneId;
  const own = lanes.length > 1 ? lanes.filter((id) => id !== base) : lanes;
  if (own.length === 1) return own[0];
  return own.length ? doc.lanes.find((l) => l.laneClass === 'integration')?.laneId || null : null;
}

/**
 * { lanes, laneOfAsm, tests, unowned (test assemblies no lane owns) }: what the questions below read.
 * dataReads: game.json shards, the globs a test assembly reads besides its code (harness/config-schemas/shards.mjs).
 */
export function laneIndex(doc, project, { shards = null } = {}) {
  const graph = projectOf().modules.graph(project.nodes);
  const lanes = new Map(doc.lanes.map((l) => [l.laneId, l]));
  const named = new Map(doc.lanes.flatMap((l) => l.asmdefs.map((a) => [a, l.laneId])));
  const laneOfAsm = new Map(project.nodes.map((n) => [n.name, ownerOf(n, doc, named, graph)]));
  const tests = project.nodes.filter((n) => n.test).map((n) => ({
    ...n, lane: laneOfAsm.get(n.name), platform: n.play ? 'PlayMode' : 'EditMode', closure: closureOf(n, graph),
  })).map((t) => ({ ...t, runner: t.platform === 'EditMode' && t.closure.every((c) => c.noEngine) ? 'headless' : 'engine' }));
  return { doc, project, lanes, laneOfAsm, tests, shards, unowned: tests.filter((t) => !t.lane).map((t) => t.name) };
}

/** A lane and every lane it depends on, by dependsOn. */
function upstream(index, id, seen = new Set()) {
  if (seen.has(id) || !index.lanes.has(id)) return seen;
  seen.add(id);
  for (const d of index.lanes.get(id).dependsOn) upstream(index, d, seen);
  return seen;
}

/** The regex source of a folder's files less the assemblies nested in it that `inside` does not hold; its .meta counts. */
function dirSource(dir, nodes, inside) {
  const nested = nodes.filter((n) => n.dir.startsWith(`${dir}/`) && !inside.has(n.name))
    .map((n) => `${escapeRe(n.dir.slice(dir.length + 1))}/`);
  return `${escapeRe(dir)}(?:\\.meta$|/${nested.length ? `(?!${nested.join('|')})` : ''})`;
}

const dataReadsOf = (shards, name) => {
  const short = name.replace(/\.(?:Play)?Tests$/i, '');
  const at = (k) => [...(shards?.[k]?.dataReads || []), ...(shards?.dataReads?.[k] || [])];
  return [...new Set([...(shards?.globalDataReads || []), ...at(name), ...at(short)].map(String))];
};

/** The regex (source) of every path that can turn this lane's tests red. runner: only its tests of that runner. */
export function affectsLane(index, id, { runner = null } = {}) {
  const { project, tests, laneOfAsm, lanes } = index;
  const mine = tests.filter((t) => t.lane === id && (!runner || t.runner === runner));
  const up = upstream(index, id);
  const inside = new Set(mine.flatMap((t) => t.closure.map((n) => n.name)));
  for (const n of project.nodes) if (!n.test && up.has(laneOfAsm.get(n.name))) inside.add(n.name);
  const parts = project.nodes.filter((n) => inside.has(n.name)).map((n) => dirSource(n.dir, project.nodes, inside));
  for (const l of up) {
    for (const f of lanes.get(l).assetFolders) parts.push(dirSource(project.prefix + f.replace(/\/$/, ''), project.nodes, inside));
  }
  const globs = mine.flatMap((t) => dataReadsOf(index.shards, t.name)).map((g) => globRe(project.prefix + g).source);
  return [...new Set([...parts.map((p) => `^${p}`), ...globs])].join('|') || '(?!)';
}

/**
 * The lanes a change can turn red: its own and those downstream. { all, lanes: [ids], why, unowned: [paths] }. A path that
 * no lane owns (project settings, packages, editor tools, a new folder) selects every lane, as does an unknown change.
 */
export function affectedLanes(index, changed) {
  const ids = [...index.lanes.keys()];
  const every = (why, unowned = []) => ({ all: true, lanes: ids, why: `ALL_LANES: ${why}`, unowned });
  if (!Array.isArray(changed) || !changed.length) return every('the changed files are not known');
  const res = ids.map((id) => [id, new RegExp(affectsLane(index, id))]);
  const hit = new Set();
  const unowned = [];
  for (const p of changed.map((x) => slash(x).replace(/^\.\//, ''))) {
    const by = res.filter(([, re]) => re.test(p));
    if (!by.length) unowned.push(p);
    for (const [id] of by) hit.add(id);
  }
  if (unowned.length) return every(`no lane owns ${listCut(unowned, 3)}`, unowned);
  return { all: false, lanes: ids.filter((id) => hit.has(id)), why: `${changed.length} changed file(s) reach ${hit.size} lane(s)`,
    unowned };
}

// ---------- the test classes in the source ----------

const TEST_ATTR = /\[\s*(?:[A-Za-z.]+\s*,\s*)*(?:UnityTest|Test|TestCase|TestCaseSource|Theory)\s*[\](,]/;
/** Comments and strings blanked, every offset kept, so a class body can be read in the original text as well. */
const TEXT = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|@"(?:[^"]|"")*"|\$?"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)+'/g;
const blanked = (text) => text.replace(TEXT, (m) => m.replace(/[^\n]/g, ' '));

/** The outermost classes of a C# file: [{ name (with its namespace), base, body (blanked), raw }]. A nested class is its parent's. */
export function classesIn(source) {
  const text = blanked(source);
  const out = [];
  const stack = [];
  let ns = '';
  const re = /\bnamespace\s+([A-Za-z_][\w.]*)\s*([;{])|\b(?:class|record|struct|interface)\s+([A-Za-z_]\w*)([^{;]*)\{|[{}]/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1] && m[2] === ';') ns = m[1];
    else if (m[1]) stack.push({ ns: m[1] });
    else if (m[3]) {
      const top = !stack.some((s) => s.cls);
      const name = [ns, ...stack.map((s) => s.ns), m[3]].filter(Boolean).join('.');
      stack.push({ cls: top ? { name, base: /:\s*([A-Za-z_][\w.]*)/.exec(m[4])?.[1] || null, from: re.lastIndex } : true });
    } else if (m[0] === '{') stack.push({});
    else {
      const s = stack.pop();
      if (s?.cls?.name) out.push({ name: s.cls.name, base: s.cls.base, body: text.slice(s.cls.from, m.index),
        raw: source.slice(s.cls.from, m.index) });
    }
  }
  return out;
}

function csFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && !e.name.startsWith('.') && !e.name.endsWith('~')) csFiles(p, out);
    else if (e.isFile() && e.name.endsWith('.cs')) out.push(p);
  }
  return out;
}

/**
 * The test classes of a project folder: { fixtures: [{ name, lane, asm, platform, runner, scene, file }], problems }. A class
 * that inherits its tests counts. problems: a test class no lane owns, one outside every assembly, and one whose
 * namespace is not its assembly's (its lane's filter would never run it).
 */
export function fixturesIn(index) {
  const { project, tests } = index;
  if (!project.dir) throw new Error('fixturesIn reads a project folder');
  const by = new Map(tests.map((t) => [t.name, t]));
  const found = [];
  const problems = [];
  for (const file of csFiles(path.join(project.dir, 'Assets')).sort()) {
    const rel = relPosix(project.dir, file);
    const asm = projectOf().modules.ownerOf(rel, project.nodes);
    if (asm && !asm.test) continue;
    for (const c of classesIn(fs.readFileSync(file, 'utf8'))) found.push({ ...c, rel, asm: asm ? by.get(asm.name) : null,
      own: TEST_ATTR.test(c.body) });
  }
  const short = (name) => name.split('.').pop();
  const has = new Set(found.filter((c) => c.own).map((c) => c.name));
  for (let size = -1; size !== has.size;) {
    size = has.size;
    const bases = new Set([...has].map(short));
    for (const c of found) if (c.base && bases.has(short(c.base))) has.add(c.name);
  }
  const fixtures = new Map();
  for (const c of found.filter((x) => has.has(x.name))) {
    if (!c.asm) { if (c.own) problems.push(`UNOWNED_TEST: ${c.name} (${c.rel}) is in no test assembly`); continue; }
    if (!c.asm.lane) { problems.push(`UNOWNED_TEST: ${c.name} (${c.rel}): no lane owns the assembly ${c.asm.name}`); continue; }
    if (!c.name.startsWith(`${c.asm.ns}.`)) {
      problems.push(`TEST_OUTSIDE_ITS_LANE: ${c.name} (${c.rel}) is not in the namespace ${c.asm.ns} of its assembly`);
    }
    const scene = /LoadScene(?:Async)?\s*\(\s*"([^"]+)"/.exec(c.raw)?.[1] || null;
    const was = fixtures.get(c.name);
    fixtures.set(c.name, { name: c.name, lane: c.asm.lane, asm: c.asm.name, platform: c.asm.platform, runner: c.asm.runner,
      scene: was?.scene || scene, file: was?.file || c.rel });
  }
  return { fixtures: [...fixtures.values()].sort((a, b) => (a.name < b.name ? -1 : 1)), problems };
}
