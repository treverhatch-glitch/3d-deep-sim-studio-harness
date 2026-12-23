/**
 * harness/type-evidence.mjs — decides a task's type from its diff, never by asking. A "bug"-titled task whose changes
 * are only tests, docs or config has no game behaviour to replay, so done-check (done-check.mjs taskChanges) judges
 * it a "change" task, says why ("type: change (evidence: only tests/config changed: …)") and records one
 * task.type.evidence event. The task stays a bug and still needs its replay when a changed file is:
 *   - in the game's sim paths: harness/tiers.mjs's "sim" rule plus the manifest's "simPaths", "pins.files",
 *     "irreversible", "shared" and "registry" globs (<game>/studio.gates.json);
 *   - a golden or snapshot, a deleted test, or the studio's own code (harness/, scripts/, qa/*.mjs);
 *   - not a test (harness/test-weakening.mjs isTestPath), a doc (*.md, docs/) or a config file (json/yaml/toml/ini,
 *     *.config.*, dotfile settings; package files are shared code).
 * An owner or permission record outranks the evidence; no commits yet: the title decides.
 */
import path from 'node:path';
import { classifyLane } from './tiers.mjs';
import { isTestPath, isGoldenPath, isTestConfig } from './test-weakening.mjs';

// Rules whose files are game logic or behaviour (a bug there keeps its replay).
const LOGIC_RULES = new Set([
  'sim',
  'golden',
  'pin-files',
  'irreversible',
  'shared',
  'registry',
  'harness',
  'test-deleted',
  'golden-deleted',
  'regression-deleted',
  'protected-code',
]);
const CONFIG_RX = /\.(json|jsonc|json5|ya?ml|toml|ini|cfg|conf|properties|env\.example)$/i;
const CONFIG_NAME_RX =
  /(^|\/)(\.[\w.-]*rc(\.[\w]+)?|\.editorconfig|\.gitignore|\.gitattributes|\.npmrc|\.nvmrc|\.node-version|\.prettierignore|\.eslintignore|[^/]+\.config\.(m?[jt]s|cjs|json)|tsconfig[^/]*\.json)$/i;
const PACKAGE_RX = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i;

/** What kind of non-logic file f is ('test' | 'docs' | 'config'), or null (code, or anything else). */
export function fileKind(f) {
  const p = String(f).replace(/\\/g, '/');
  if (isGoldenPath(p) || PACKAGE_RX.test(p)) return null;
  if (/^(harness|scripts)\//.test(p) || /^qa\/[^/]+\.mjs$/.test(p)) return null;
  if (isTestConfig(p)) return 'config';
  if (isTestPath(p)) return 'test';
  if (/\.md$/i.test(p) || /^docs\//.test(p)) return 'docs';
  if (CONFIG_RX.test(p) || CONFIG_NAME_RX.test(p)) return 'config';
  return null;
}

/**
 * Judge a task's changed files. files: repo-relative paths; settings: manifestSettings(); exists(f): is it on disk
 * (a missing file is a deletion). Returns { onlyNonLogic, kinds: { test, docs, config }, logic: [{ path, why }] }.
 */
export function judgeFiles(files = [], { settings = {}, exists = () => true } = {}) {
  const list = [...new Set(files.map((f) => String(f).replace(/\\/g, '/')).filter(Boolean))];
  const lane = classifyLane({ files: list.map((p) => ({ path: p, status: exists(p) ? 'M' : 'D' })), settings });
  const kinds = { test: [], docs: [], config: [] };
  const logic = [];
  for (const f of lane.files) {
    // A regression replay is the bug flow itself: the task stays a bug, so its replay must fail on the
    // code before the fix (a "regression" that passes before catches nothing). Never evidence for a "change".
    if (/(^|\/)qa\/regressions\//.test(f.path) || f.rules.some((r) => /regression/.test(r))) {
      logic.push({ path: f.path, why: 'a regression replay (a bug fix brings one, and it must fail before the fix)' });
      continue;
    }
    const hit = f.rules.find((r) => LOGIC_RULES.has(r));
    if (hit) {
      logic.push({ path: f.path, why: hit === 'sim' ? 'a sim path' : hit === 'harness' ? "the studio's own code" : `the ${hit} rule` });
      continue;
    }
    const k = fileKind(f.path);
    if (!k) {
      logic.push({ path: f.path, why: 'code (not a test, doc or config file)' });
      continue;
    }
    kinds[k].push(f.path);
  }
  return { onlyNonLogic: list.length > 0 && logic.length === 0, kinds, logic };
}

const list = (a, n = 4) => `${a.slice(0, n).join(', ')}${a.length > n ? ` (+${a.length - n} more)` : ''}`;
