/**
 * harness/engines/unity/warm-tests.mjs — the project's tests in an editor that stays open in the land's folder (editor-service.mjs,
 * instance
 * "land"): no start, no import, so a green land is a matter of seconds. An answer counts only when the results file was written for this
 * request and holds tests. harness/land-warm.mjs says when the open editor may be asked, and checks it against a cold one every day.
 *   warmEditor.open({ dir, root }) -> { ok, why }      .tests({ dir, platform, root, filter }) -> { ran, ok, results, problems, why
 * }      .close({ root })
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cut } from '../../helpers.mjs';
import { notWhole, parseNUnit } from '../../nunit.mjs';

const SERVICE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'editor-service.mjs');
const OPEN_MIN = 20;
const ASK_MIN = 30;

function service(args, { root, env = process.env, min }) {
  const r = spawnSync(process.execPath, [SERVICE, ...args, '--instance', 'land'], {
    cwd: root,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: (min + 1) * 60000,
  });
  return {
    ok: r.status === 0,
    text: `${r.stdout || ''}`.trim(),
    why: cut(`${r.stdout || ''} ${r.stderr || ''} ${r.error?.message || ''}`.trim(), 400),
  };
}

export const warmEditor = Object.freeze({
  open({ dir, root, env }) {
    const r = service(['start', '--project', dir], { root, env, min: OPEN_MIN });
    if (!r.ok) return { ok: false, why: r.why };
    // What the merge changed is imported and compiled before the first question.
    const seen = service(['request', 'refresh', '--timeout-min', String(OPEN_MIN)], { root, env, min: OPEN_MIN });
    return { ok: seen.ok, why: seen.why };
  },
  close({ root, env }) {
    return service(['stop'], { root, env, min: 5 }).ok;
  },
  tests({ dir, platform, root, filter = '', env }) {
    const file = path.join(dir, `TestResults-warm-${platform}-${crypto.randomBytes(4).toString('hex')}.xml`);
    try {
      const r = service(
        [
          'request',
          'test',
          '--mode',
          platform,
          '--results',
          file,
          ...(filter ? ['--filter', filter] : []),
          '--timeout-min',
          String(ASK_MIN),
        ],
        { root, env, min: ASK_MIN },
      );
      if (!fs.existsSync(file)) return { ran: false, why: r.why || 'it wrote no results' };
      const results = parseNUnit(fs.readFileSync(file, 'utf8'));
      if (!results?.total) return { ran: false, why: 'its results hold no test' };
      const broken = notWhole(results);
      if (broken.length) return { ran: false, why: broken.map((x) => x[1]).join('; ') };
      const failed = (results.failures || []).map((f) => f.name);
      return {
        ran: true,
        ok: results.failed === 0,
        results,
        problems: failed.length ? [`${results.failed} of ${results.total} tests failed: ${failed.slice(0, 5).join(', ')}`] : [],
      };
    } finally {
      fs.rmSync(file, { force: true });
    }
  },
});
