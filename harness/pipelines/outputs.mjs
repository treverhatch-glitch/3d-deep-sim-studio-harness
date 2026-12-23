/**
 * harness/pipelines/outputs.mjs — what a pipeline let through, hashed and grouped: one entry for each group the change
 * touches, in the run's record (run.mjs `outputs`) and in .studio/records/outputs/<domain>.jsonl.
 *   withOutputs(domain, stages, pathsOf)   a pipeline's stages and, after them all, the one that writes the entries
 *   groupsStage(o)            the lane check's stage: a new file belongs to one group, and code uses only what its group says
 *   carrierOf(repo, ...)      the commit on the target that already holds everything a lane changed
 * An entry: { id, domain, group, paths, contentHash (the files' bytes), inputsHash (what the group builds on, the studio's
 * settings and the harness version), dependsOn, tests (the test groups that read it), producedBy, at }.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR } from '../event.mjs';
import { withFileLock, writeAtomic } from '../fsafe.mjs';
import { git, readJsonl, readTextOrEmpty, relPosix, sha256Hex, short8, slash } from '../helpers.mjs';
import { LANES_REL, projectDirOf } from './lane-hardware/lifecycle.mjs';
import { projectAt } from './lane-hardware/classifier.mjs';
import { filesAt, groupOf, groupsAt, hashOf, selectGroups } from './selector.mjs';
import { projectOf } from '../engines/project.mjs';

const KEEP = 500;
const PATHS = 200;
/** The group of a file outside the engine project, by the pipeline that judged it. */
const HOME = { asset: 'art-vfx', audio: 'audio-vo' };
const stateDir = (root) => (root && path.resolve(root) !== REPO_ROOT ? path.join(root, '.studio') : STUDIO_STATE_DIR);
const outputsFile = (root, domain) => path.join(stateDir(root), 'records', 'outputs', `${domain}.jsonl`);

/** Git's id of a file on disk, so a file and its commit have one content id; null when it is not there. */
export function contentId(file) {
  if (!fs.existsSync(file)) return null;
  const bytes = fs.readFileSync(file);
  return crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/** The groups a group builds on, itself left out. */
function upstream(view, id, seen = new Set()) {
  for (const d of view?.index.lanes.get(id)?.dependsOn || []) if (!seen.has(d)) { seen.add(d); upstream(view, d, seen); }
  return [...seen].sort();
}

/** What every entry rests on beside its group's own dependencies: the studio's settings and the harness version. */
const settingsId = (root) => sha256Hex([readTextOrEmpty(path.join(root, 'studio', 'game.json')),
  readTextOrEmpty(path.join(root, 'package.json')).match(/"version":\s*"([^"]+)"/)?.[1] || ''].join('\0'));

/**
 * The entries of one run. files: [[path, content id]] the change holds; view: groupsAt's result, or null without a project;
 * all: every file of the commit, for what a group builds on.
 */
export function entriesOf({ root, domain, files, view = null, all = [], by = '', now = Date.now() }) {
  const groups = new Map();
  for (const f of files) {
    const g = (view?.ok ? groupOf(view, f[0]).group : null) || HOME[domain] || 'project';
    groups.set(g, [...(groups.get(g) || []), f]);
  }
  const base = settingsId(root);
  const of = new Map();
  if (view?.ok) for (const f of all) { const { group } = groupOf(view, f[0]); if (group) of.set(group, [...(of.get(group) || []), f]); }
  return [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([group, list]) => {
    const dependsOn = view?.ok ? upstream(view, group) : [];
    const inputs = [base, ...dependsOn.map((d) => `${d}\0${hashOf(of.get(d) || [])}`)].join('\n');
    const paths = list.map(([p]) => p).sort();
    const tests = view?.ok ? selectGroups(view, paths).filter((t) => t.run).map((t) => t.id) : [];
    return { id: `${domain}.${group}`, domain, group, paths: paths.slice(0, PATHS), contentHash: `sha256:${hashOf(list)}`,
      inputsHash: `sha256:${sha256Hex(inputs)}`, dependsOn, tests, producedBy: by, at: new Date(now).toISOString() };
  });
}

/** Adds entries to the domain's manifest (the newest 500); one that says nothing new is not written again. */
export function recordOutputs(root, domain, entries) {
  const file = outputsFile(root, domain);
  const same = (a) => (b) => ['id', 'contentHash', 'inputsHash', 'producedBy'].every((k) => a[k] === b[k]);
  withFileLock('outputs', () => {
    const was = readJsonl(file) || [];
    const fresh = entries.filter((e) => !was.some(same(e)));
    if (fresh.length) writeAtomic(file, `${[...was, ...fresh].slice(-KEEP).map((e) => JSON.stringify(e)).join('\n')}\n`);
  }, { dir: path.join(stateDir(root), 'locks') });
}

/** The change a pipeline judged: { files, view, all, by }. ctx has the lane's commit (repo, head, paths) or files on disk. */
function changeOf(ctx, paths) {
  const task = ctx.task || 'no task';
  if (ctx.repo && ctx.head) {
    const all = filesAt(ctx.repo, ctx.head);
    if (!all) throw new Error(`${short8(ctx.head)} cannot be read`);
    const wanted = new Set(paths);
    return { files: all.filter(([p]) => wanted.has(p)), view: groupsAt({ root: ctx.root, repo: ctx.repo, ref: ctx.head }), all,
      by: `${task}@${short8(ctx.head)}` };
  }
  const dir = projectDirOf(ctx.root);
  const abs = paths.map((p) => path.resolve(ctx.root, p));
  const name = (f) => { const r = dir ? relPosix(dir, f) : ''; return r && !r.startsWith('..') ? r : relPosix(ctx.root, f); };
  const files = abs.map((f) => [name(f), contentId(f)]).filter(([, id]) => id);
  return { files, view: dir ? groupsAt({ root: ctx.root, dir }) : null, all: [], by: String(task) };
}

/**
 * The stage withOutputs ends with. needs: the stages that must not be red; pathsOf(ctx): the files the change holds. The
 * entries go into the record and the manifest. It never refuses: a change that passed is not held over its own record.
 */
export function outputsStage(domain, { needs = [], pathsOf }) {
  return { id: 'outputs', needs, applies: (c) => (pathsOf(c)?.length ? true : 'the change holds no file'), run: (c) => {
    try {
      const { files, view, all, by } = changeOf(c, pathsOf(c));
      if (!files.length) return { ok: true, data: { groups: [] } };
      const entries = entriesOf({ root: c.root, domain, files, view, all, by });
      recordOutputs(c.root, domain, entries);
      return { ok: true, outputs: entries.map(({ id, contentHash, inputsHash }) => ({ id, contentHash, inputsHash })),
        data: { groups: entries.map((e) => e.group), tests: [...new Set(entries.flatMap((e) => e.tests))] } };
    } catch (err) { return { ok: true, warn: `the outputs were not recorded: ${err.message}` }; }
  } };
}

/** Every stage is a need of the last one: what any of them refused has no entry. */
export const withOutputs = (domain, stages, pathsOf) => [...stages, outputsStage(domain, { needs: stages.map((s) => s.id), pathsOf })];

// ---------- the groups, held to at the lane check ----------

const edgesOf = (project, laneOfAsm) => {
  const graph = projectOf().modules.graph(project.nodes);
  return project.nodes.filter((n) => !n.test && laneOfAsm(n)).flatMap((n) => n.refs
    .map((r) => projectOf().modules.resolve(r, graph.byName, graph.byGuid))
    .filter((t) => t && laneOfAsm(t) && laneOfAsm(t) !== laneOfAsm(n))
    .map((t) => ({ asm: n.name, uses: t.name, from: laneOfAsm(n), to: laneOfAsm(t) })));
};

/** Everything a group may use, by the file the studio keeps: itself, its dependsOn and theirs. */
function declaredUse(lanes, id, seen = new Set()) {
  if (seen.has(id)) return seen;
  seen.add(id);
  for (const d of lanes.find((l) => l.laneId === id)?.dependsOn || []) declaredUse(lanes, d, seen);
  return seen;
}

/**
 * What a lane did to the groups: { problems, warnings }. A problem: a file in a new folder that no group owns, or a new use
 * of another group's code that studio/system-lanes.json does not name. A folder or a use that was there before the lane is a
 * warning, and so is all of it in a studio that keeps no group map. lane: { root, repo, base, head, paths }.
 */
export function groupRules({ root, repo, base, head, paths }) {
  const view = groupsAt({ root, repo, ref: head });
  if (!view.ok) return { problems: [], warnings: [`the groups cannot be read: ${view.why}`] };
  const was = new Set((filesAt(repo, base) || []).map(([p]) => path.posix.dirname(p)));
  const now = new Set((filesAt(repo, head) || []).map(([p]) => p));
  const homeless = paths.map(slash).filter((p) => now.has(p) && !p.endsWith('.meta'))
    .map((p) => ({ p, why: groupOf(view, p).why })).filter((x) => x.why);
  const problems = [];
  const warnings = [];
  const fix = `put it in a folder a group owns, or a Producer adds its folder to a lane's assetFolders in ${LANES_REL}`;
  for (const x of homeless) {
    const older = was.has(path.posix.dirname(x.p)) || view.inferred;
    (older ? warnings : problems).push(`UNASSIGNED_FILE: ${x.p}: ${x.why}. ${fix}`);
  }
  if (view.inferred) return { problems, warnings: [...warnings, `no ${LANES_REL}: the groups are inferred and hold nothing back`] };
  const { lanes } = view.declared;
  const laneOf = (n) => view.index.laneOfAsm.get(n.name);
  const old = projectAt({ repo, ref: base });
  const before = new Set((old.ok ? edgesOf(old, laneOf) : []).map((e) => `${e.asm}>${e.to}`));
  for (const e of edgesOf(view.project, laneOf)) {
    if (!lanes.some((l) => l.laneId === e.from) || declaredUse(lanes, e.from).has(e.to)) continue;
    const line = `UNDECLARED_DEPENDENCY: ${e.asm} (group ${e.from}) uses ${e.uses} (group ${e.to}), which is not in its dependsOn. `
      + `Take the reference out, or a Producer adds "${e.to}" to the dependsOn of "${e.from}" in ${LANES_REL} first`;
    (before.has(`${e.asm}>${e.to}`) ? warnings : problems).push(line);
  }
  return { problems, warnings };
}

/** groupRules as a stage of the lane check, which also says when the target already holds the lane's work. */
export function groupsStage() {
  return { id: 'groups', run: (c) => {
    if (!c.base || !c.paths) return { ok: true, warn: 'the lane\'s changed files are not known: its groups are not checked' };
    const { problems, warnings } = groupRules(c);
    const on = carrierOf(c.repo, { target: c.target, base: c.base, head: c.head });
    const said = on ? [`all it changed is on ${c.target} already, by ${short8(on.commit)}: its task can be closed with that commit`] : [];
    const warn = [...said, ...warnings].slice(0, 12);
    return { ok: !problems.length, why: problems.slice(0, 12).join('\n  '), ...(warn.length ? { warn } : {}),
      data: { problems: problems.length, ...(on ? { carrier: on.commit } : {}) } };
  } };
}

/**
 * The commit that brought a lane's work to the target under other hashes: { commit, files }, or null when a file the lane
 * changed is not on the target with the same bytes (or gone there, if the lane removed it). target: a branch or a commit.
 */
export function carrierOf(repo, { target, base, head }) {
  const r = git(repo, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '-z', base, head);
  const files = r.status === 0 ? r.stdout.split('\0').filter(Boolean) : [];
  const [mine, theirs] = [head, target].map((c) => new Map(filesAt(repo, c) || []));
  if (!files.length || !mine.size || files.some((f) => mine.get(f) !== theirs.get(f))) return null;
  const log = git(repo, 'log', '-1', '--format=%H', `${base}..${target}`, '--', ...files.slice(0, 500));
  const commit = log.status === 0 ? log.stdout.trim() : '';
  return commit ? { commit, files: files.length } : null;
}
