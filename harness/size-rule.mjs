/**
 * harness/size-rule.mjs — what a game's manifest may say about the size ratchet (harness/done-check.mjs).
 * A game file over 400 lines (or 30 KB) can't grow. A game may declare in its check manifest (<game
 * root>/studio.gates.json; studio/gates.json for the whole studio):
 *   "sizeRule": { "exempt": ["src/game/modules.ts"], "importLinesFree": true, "exemptMaxLines": 800, "exemptMaxKb": 60 }
 *   exempt           files (manifest- or repo-relative; globs as in "paths") that skip no-growth but keep a hard
 *                    cap: exemptMaxLines (default twice the file limit, 800), exemptMaxKb (default twice the KB limit)
 *   importLinesFree  added lines that are only an import or re-export don't count as growth, net of imports removed
 * Only the owner decides this: the manifest counts only where studio/protected.json covers it, read as committed on the
 * studio's main branch, never from the working copy or the task's branch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from './event.mjs';
import { protectedGlobs } from './approve.mjs';
import { globRe, matchAny } from './globs.mjs';

const gitShow = (ref, rel) => {
  const r = spawnSync('git', ['show', `${ref}:${rel}`], {
    windowsHide: true,
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return r.status === 0 ? r.stdout : null;
};
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The manifests that may speak for a file: its game root's studio.gates.json, then studio/gates.json. */
export function manifestsFor(file) {
  const parts = String(file).replace(/\\/g, '/').split('/');
  const out = [];
  if (parts.length > 2 && ['game', 'web', 'engine'].includes(parts[0]))
    out.push({ rel: `${parts[0]}/${parts[1]}/studio.gates.json`, root: `${parts[0]}/${parts[1]}` });
  out.push({ rel: 'studio/gates.json', root: '' });
  return out;
}

const cleanRule = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const exempt = Array.isArray(raw.exempt)
    ? raw.exempt
        .map(String)
        .map((s) => s.trim().replace(/\\/g, '/').replace(/^\.\//, ''))
        .filter(Boolean)
    : [];
  const max = Number(raw.exemptMaxLines);
  const maxKb = Number(raw.exemptMaxKb);
  return {
    exempt,
    importLinesFree: raw.importLinesFree === true,
    exemptMaxLines: Number.isFinite(max) && max > 0 ? Math.floor(max) : null,
    exemptMaxKb: Number.isFinite(maxKb) && maxKb > 0 ? maxKb : null,
  };
};

/**
 * The size rule for one file, as `ref` has it. limits: { lines, kb } (scripts/check-function-size.mjs LIMITS()).
 * Returns { exempt, importLinesFree, cap: { lines, kb } | null, source, ignored: [why] }.
 */
export function sizeRuleFor(file, ref, limits, cache = new Map()) {
  const f = String(file).replace(/\\/g, '/');
  const res = { exempt: false, importLinesFree: false, cap: null, source: null, ignored: [] };
  for (const m of manifestsFor(f)) {
    const key = `${ref}\n${m.rel}`;
    if (!cache.has(key)) {
      const globs = ref ? cache.get(`${ref}\nglobs`) || protectedGlobs(ref) : null;
      if (ref) cache.set(`${ref}\nglobs`, globs);
      const covered = Boolean(globs) && matchAny(m.rel, globs);
      const committed = ref && covered ? cleanRule(parse(gitShow(ref, m.rel) || '')?.sizeRule) : null;
      // What the working copy says, only to tell an agent why its own edit isn't used.
      let local = null;
      try {
        local = cleanRule(parse(fs.readFileSync(path.join(REPO_ROOT, m.rel), 'utf8'))?.sizeRule);
      } catch {}
      cache.set(key, { committed, local, covered });
    }
    const { committed, local, covered } = cache.get(key);
    const inScope = (p) => (m.root ? globRe(`${m.root}/${p}`).test(f) || globRe(p).test(f) : globRe(p).test(f));
    if (local && JSON.stringify(local) !== JSON.stringify(committed) && (local.importLinesFree || local.exempt.some(inScope))) {
      res.ignored.push(
        covered
          ? `the "sizeRule" in your copy of ${m.rel} isn't used: exemptions come from ${m.rel} as committed on ${ref ? String(ref).slice(0, 40) : "the studio's main branch"} (a protected file the owner approves: npm run approve -- protected)`
          : `${m.rel} isn't a protected file (studio/protected.json), so its "sizeRule" is ignored`,
      );
    }
    if (!committed) continue;
    if (!res.source) res.source = m.rel;
    if (committed.importLinesFree) res.importLinesFree = true;
    if (!res.exempt && committed.exempt.some(inScope)) {
      res.exempt = true;
      res.source = m.rel;
      res.cap = { lines: committed.exemptMaxLines || limits.lines * 2, kb: committed.exemptMaxKb || limits.kb * 2 };
    }
  }
  return res;
}

// ---- import-only lines ----------------------------------------------------------------------------
