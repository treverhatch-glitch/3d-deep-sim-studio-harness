/**
 * harness/asset-pipeline.mjs — what runs right before the asset gate's own checks (0 LLM, in this order): the
 * studio's sanitizer commands (asset-sanitize.mjs), then the content-hash duplicate check (asset-dedup.mjs).
 * assets.sanitizer: false and assets.dedup: false in studio/game.json turn each step off. A sanitizer failure is
 * a note only (the gate judges the unchanged file); a duplicate is a problem line the gate adds to its failures.
 */
import path from 'node:path';
import { sanitizeAssets } from './asset-sanitize.mjs';
import { checkAssetDedup } from './asset-dedup.mjs';
import { spool } from './stats/spool.mjs';

/** { ok, problems: [{ check, file, why, fix }], sanitized, dups }. Never throws. */
export async function assetPipeline({ root, files = [], cfg = {}, log = () => {} } = {}) {
  const out = { ok: true, problems: [], sanitized: { ok: true, results: [], errors: [] }, dups: [] };
  try {
    if (cfg.sanitizer && cfg.sanitizer.rules?.length) {
      out.sanitized = sanitizeAssets({ files, rules: cfg.sanitizer.rules, root, note: log,
        logStats: (kind, rec) => spool(root, kind, rec) });
      for (const e of out.sanitized.errors) log(`[asset-sanitize] ${e.file}: ${e.error}`);
    }
  } catch (e) { log(`[asset-sanitize] skipped: ${e.message}`); }
  try {
    if (cfg.dedup) {
      const r = checkAssetDedup({ addedFiles: files, root, indexPath: path.join(root, '.studio', 'asset-hashes.json'),
        allowlist: cfg.dedup.allowlist, note: log });
      out.dups = r.dups;
      const { assetFix } = await import('./gate-fix.mjs');
      for (const d of r.dups) {
        out.problems.push({ check: 'duplicate', file: d.file, fix: assetFix('duplicate', d.file),
          why: `the same bytes already exist at ${d.duplicateOf} (sha256 ${d.sha256.slice(0, 12)}): use that file, do not copy it` });
      }
    }
  } catch (e) { log(`[asset-dedup] skipped: ${e.message}`); }
  out.ok = out.problems.length === 0;
  return out;
}
