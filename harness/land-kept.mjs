/**
 * harness/land-kept.mjs — what a lane may not take away from the target branch it lands on. The land's judges are files of the
 * game's own repository (its recorded games, the program that plays them, its tests), so a lane could pass a check by deleting
 * it. Every question here is asked of two commits: the target before the land, and the merged commit.
 *   takenAway(at)      the judges the target has and the merged commit does not, and tests it ignores that the target runs
 *   goldenEdits(at)    what a lane changed in the recorded games: never red by itself, always shown to a person
 *   skipsMore(at, …)   did more tests skip than on the target? By the counts the target's own land wrote down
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

// ---- "the rules are green": for one tree and no other ----

const greenFile = (root, engine) => path.join(root, '.studio', 'land', `${engine}-rules-green.json`);

/** The train says for which tree its rules check was green. STUDIO_RULES_GREEN=1 alone is not enough for harness/land.mjs. */
export function tellRulesGreen(root, engine, repo, commitOf) {
  let tree = '';
  try {
    const commit = commitOf();
    if (commit) tree = gitOut(repo, 'rev-parse', '--verify', '--quiet', `${commit}^{tree}`);
  } catch { /* no tree: the land runs its rules */ }
  writeJson(greenFile(root, engine), { tree, at: new Date().toISOString() });
}

/** '' when the rules may be skipped on this commit; else why they run. told: the hint, "1" or the tree's own hash. */
export function rulesNotGreen(at, told) {
  const tree = gitOut(at.dir, 'rev-parse', 'HEAD^{tree}');
  if (!/^[0-9a-f]{40,64}$/.test(tree)) return 'this tree has no name';
  const green = told === '1' ? readJson(greenFile(at.root, at.engine))?.tree : told;
  return green === tree ? '' : `the hint is for tree ${String(green || '(none)').slice(0, 12)}, and this one is ${tree.slice(0, 12)}`;
}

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
  if (!now?.skipped || !at.base || at.base === at.head) return '';
  const was = readJson(countsFile(at), {})?.[at.base]?.[name] || baseline();
  if (!was || now.skipped <= was.skipped) return '';
  return `${now.skipped} of ${now.total} test(s) were skipped, and ${was.skipped} on ${at.target}: a lane cannot leave tests out`;
}
