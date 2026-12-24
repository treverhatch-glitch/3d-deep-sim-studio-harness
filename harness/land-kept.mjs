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
import { stripCs } from './cs-strip.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { git, gitOut } from './helpers.mjs';

export const GOLDEN = 'golden.json';
/** The files the rules stage judges with. A game made before one of them existed never had it, and is not asked for it. */
const JUDGE_FILES = [GOLDEN, 'tools/SimCli/Play.cs', 'tools/SimCli/Program.cs', 'tools/SimCli/SimCli.csproj', 'tools/Sim/Sim.csproj',
  'tools/SimTests/SimTests.csproj'];
/** A test that is left out, or one that ends without an answer. Read after comments and strings are taken out. */
const LEFT_OUT = new RegExp([
  String.raw`\[[^\][]*\b(?:Ignore|Explicit|Platform|UnityPlatform)(?:Attribute)?\b`, String.raw`\b(?:Ignore|Explicit)Attribute\b`,
  String.raw`\bAssert\s*\.\s*(?:Ignore|Inconclusive|Pass)\s*\(`,
].join('|'), 'g');
const MAYBE = 'Ignore|Explicit|Inconclusive|Platform|Assert[[:space:]]*[.][[:space:]]*Pass';
const KEEP = 40;

const inRepo = (at, rel) => (at.project ? `${at.project}/${rel}` : rel);
const has = (at, commit, rel) => git(at.dir, 'cat-file', '-e', `${commit}:${inRepo(at, rel)}`).status === 0;
const textAt = (at, commit, file) => { const r = git(at.dir, 'show', `${commit}:${file}`); return r.status === 0 ? r.stdout : ''; };

/** How many tests of the commit are left out, by the text of its C#. */
function leftOut(at, commit) {
  const r = git(at.dir, 'grep', '-l', '-I', '-E', MAYBE, commit, '--', ':(top,glob)**/*.cs');
  const files = r.status === 0 ? r.stdout.split('\n').filter(Boolean).map((l) => l.slice(commit.length + 1)) : [];
  const mine = files.filter((f) => /(^|\/)[^/]*Tests?[^/]*(\/|\.cs$)/i.test(f));
  return mine.map((f) => ({ file: f, n: (stripCs(textAt(at, commit, f)).match(LEFT_OUT) || []).length })).filter((x) => x.n);
}

export function takenAway(at) {
  if (!at.base || at.base === at.head) return [];
  const gone = JUDGE_FILES.filter((f) => has(at, at.base, f) && !has(at, at.head, f))
    .map((f) => `${f} is gone: ${at.target} is judged with it, and a lane cannot take it away`);
  const before = leftOut(at, at.base); const now = leftOut(at, at.head);
  const sum = (l) => l.reduce((n, x) => n + x.n, 0);
  if (sum(now) > sum(before)) {
    const was = new Map(before.map((x) => [x.file, x.n]));
    const more = now.filter((x) => x.n > (was.get(x.file) || 0)).map((x) => x.file);
    gone.push(`${sum(now) - sum(before)} more ignored or explicit test(s) than on ${at.target} (${more.slice(0, 3).join(', ')}): `
      + 'a lane cannot leave tests out; make them pass, or let the owner change them on the target');
  }
  return gone;
}

const BUILD_WIDE = /(^|\/)(?:Directory\.(?:Build|Packages)\.(?:props|targets|rsp)|nuget\.config|global\.json|[^/]+\.runsettings)$/i;
/** Does a change of this file change what the checks of a game are, or how they are built? `had`: the target has it already. */
export function rebuildsJudge(file, had) {
  if (BUILD_WIDE.test(file)) return true;
  const tool = /(^|\/)tools\/(Sim|SimCli|SimTests|EditorTests)\/(.+)$/.exec(file);
  // A new test beside the ones that are there is welcome; everything else there decides what a check says.
  return Boolean(tool) && !/(^|\/)(bin|obj|TestResults)\//.test(tool[3]) && (had || !/Tests$/.test(tool[2]) || !tool[3].endsWith('.cs'));
}

const changedIn = (at, ...how) =>
  gitOut(at.dir, '-c', 'core.quotePath=false', 'diff', '--name-only', ...how, at.base, at.head).split('\n').filter(Boolean);
const released = (at) => at.env?.STUDIO_LAND_RELEASED === '1';

export function rebuilt(at) {
  if (!at.base || at.base === at.head || released(at)) return [];
  const names = changedIn(at, '--no-renames');
  return names.filter((f) => rebuildsJudge(f, git(at.dir, 'cat-file', '-e', `${at.base}:${f}`).status === 0))
    .map((f) => `${f} is changed: it judges this game, so the lane waits for the owner (npm run task -- train release <ID> --by <name>)`);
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

const touchesTests = (at) => changedIn(at).some((f) => /Tests?/.test(f));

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
