/**
 * harness/land-kept.mjs — what a lane may not take away from the target branch it lands on. The land's judges are files of the
 * game's own repository (its recorded games, the program that plays them, its tests), so a lane could pass a check by deleting
 * it. Every question here is asked of two commits: the target before the land, and the merged commit.
 *   takenAway(at)      the judges the target has and the merged commit does not, and tests it ignores that the target runs
 *   rebuilt(at)        judges it has changed; only a lane the owner released may (STUDIO_LAND_RELEASED, set by the train)
 *   goldenEdits(at)    what a lane changed in the recorded games: never red by itself, always shown to a person
 *   skipsMore(at, …)   did more tests skip, or fewer run, than on the target? By the counts the target's own land wrote down
 */
import path from 'node:path';
import { projectOf } from './engines/project.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { git, gitOut } from './helpers.mjs';

export const GOLDEN = 'golden.json';
const KEEP = 40;

const inRepo = (at, rel) => (at.project ? `${at.project}/${rel}` : rel);
const has = (at, commit, rel) => git(at.dir, 'cat-file', '-e', `${commit}:${inRepo(at, rel)}`).status === 0;
const textAt = (at, commit, file) => { const r = git(at.dir, 'show', `${commit}:${file}`); return r.status === 0 ? r.stdout : ''; };

const judgesOf = (at) => projectOf(at.engine).judges;

/** How many tests of the commit are left out, by the text of its tests. */
function leftOut(at, commit) {
  const { maybe, sources, isTest, leftOut: count } = judgesOf(at);
  const r = git(at.dir, 'grep', '-l', '-I', '-E', maybe, commit, '--', sources);
  const files = r.status === 0 ? r.stdout.split('\n').filter(Boolean).map((l) => l.slice(commit.length + 1)) : [];
  return files.filter(isTest).map((f) => ({ file: f, n: count(textAt(at, commit, f)) })).filter((x) => x.n);
}

export function takenAway(at) {
  if (!at.base || at.base === at.head) return [];
  const gone = judgesOf(at).files.filter((f) => has(at, at.base, f) && !has(at, at.head, f))
    .map((f) => `${f} is gone: ${at.target} is judged with it, and a lane cannot take it away`);
  const before = leftOut(at, at.base); const now = leftOut(at, at.head);
  const sum = (l) => l.reduce((n, x) => n + x.n, 0);
  if (sum(now) > sum(before)) {
    const was = new Map(before.map((x) => [x.file, x.n]));
    const more = now.filter((x) => x.n > (was.get(x.file) || 0)).map((x) => x.file);
    gone.push(`${sum(now) - sum(before)} more test(s) left out than on ${at.target} (${more.slice(0, 3).join(', ')}): `
      + 'a lane cannot leave tests out; make them pass, or let the owner change them on the target');
  }
  return gone;
}

/** Does a change of this file change what the checks of a game are, or how they are built? `had`: the target has it already. */
export const rebuildsJudge = (file, had, engine = undefined) => projectOf(engine).judges.changes(file, had);

const changedIn = (at, ...how) =>
  gitOut(at.dir, '-c', 'core.quotePath=false', 'diff', '--name-only', ...how, at.base, at.head).split('\n').filter(Boolean);
const released = (at) => at.env?.STUDIO_LAND_RELEASED === '1';

export function rebuilt(at) {
  if (!at.base || at.base === at.head || released(at)) return [];
  const names = changedIn(at, '--no-renames');
  return names.filter((f) => rebuildsJudge(f, git(at.dir, 'cat-file', '-e', `${at.base}:${f}`).status === 0, at.engine))
    .map((f) => `${f} is changed: it judges this game, so the lane waits for the owner (npm run task -- train release <ID> --by <name>)`);
}

/** Changed files a person should see, though nothing is wrong with them. */
export function seenEdits(at) {
  if (!at.base || at.base === at.head) return [];
  return changedIn(at).map((f) => [f, judgesOf(at).seen(f)]).filter(([, why]) => why).map(([f, why]) => `${f} is changed: ${why}`);
}

export function goldenEdits(at) {
  if (!at.base || at.base === at.head) return [];
  const read = (commit) => { try { return JSON.parse(textAt(at, commit, inRepo(at, GOLDEN))).games || []; } catch { return []; } };
  const was = read(at.base); const now = read(at.head);
  const said = (g) => (g ? `${g.outcome || 'open'}@${g.tick} ${String(g.hash).slice(0, 8)}` : 'not recorded');
  const seeds = [...new Set([...was, ...now].map((g) => g.seed))];
  const of = (games, seed) => said(games.find((g) => g.seed === seed));
  return seeds.map((seed) => [seed, of(was, seed), of(now, seed)]).filter(([, a, b]) => a !== b)
    .map(([seed, a, b]) => `${GOLDEN} seed ${seed}: ${a} -> ${b}`);
}

const touchesTests = (at) => changedIn(at).some((f) => /(^|\/)[^/]*Tests?(\/|$)/i.test(f) || judgesOf(at).isTest(f));

const countsFile = (at) => path.join(at.root, '.studio', 'land', `${at.engine}-tests.json`);

/** Writes down how many tests ran and skipped on the commit that landed, for the next land to compare with. */
export function recordCounts(at, counts) {
  if (!Object.keys(counts).length) return;
  const all = Object.entries(readJson(countsFile(at), {}) || {}).slice(-KEEP);
  writeJson(countsFile(at), { ...Object.fromEntries(all), [at.head]: counts });
}

/**
 * '' or why the stage is red. now: { total, skipped, passed }. baseline(): the same numbers of the target when no land wrote them
 * down, or null when nobody can tell (then the text of the tests, above, is the only comparison).
 */
export function skipsMore(at, name, now, baseline = () => null) {
  if (!now || !at.base || at.base === at.head) return '';
  const known = readJson(countsFile(at), {})?.[at.base]?.[name];
  const was = known || (now.skipped || touchesTests(at) ? baseline() : null);
  if (!was) return '';
  if (now.total < was.total && !released(at))
    return `${now.total} test(s) ran, and ${was.total} on ${at.target}: tests are gone, so the lane waits for the owner`;
  if (now.skipped <= was.skipped) return '';
  return `${now.skipped} of ${now.total} test(s) were skipped, and ${was.skipped} on ${at.target}: a lane cannot leave tests out`;
}
