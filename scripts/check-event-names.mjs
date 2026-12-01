#!/usr/bin/env node
/**
 * scripts/check-event-names.mjs — the event types scripts/baseline.py reads are still emitted by harness/.
 *
 * baseline.py is frozen, so a later run on newer logs reads the same names: a rename would make its numbers
 * silently zero. Each name below is read by that script; the check fails for a name found nowhere in harness/ as a
 * string literal, as a `task.train.${engine}.x` template, or as the train's own ev('x') call.
 *
 * (baseline.py also reads playtest.result and qa.bug; no harness code emits them, so they are not listed.)
 *
 * Usage: node scripts/check-event-names.mjs [--root <dir>]     Exit 0 clean, 1 when a name is gone.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASELINE_EVENTS = ['agent.session.end', 'approval.force', 'approval.proposal', 'approval.protected', 'beta.use', 'comm.posted', 'delegation.used', 'engine.afterland.done', 'engine.afterland.failed', 'engine.land', 'engine.playtest', 'line.blocker_paged', 'task.added', 'task.done', 'task.start', 'task.train.cancelled', 'task.train.died', 'task.train.dropped', 'task.train.hold', 'task.train.landed', 'task.train.queued', 'task.train.red_main', 'task.train.start', 'task.train.unity.cancelled', 'task.train.unity.deferred', 'task.train.unity.done', 'task.train.unity.dropped', 'task.train.unity.error', 'task.train.unity.held', 'task.train.unity.known_red', 'task.train.unity.landed', 'task.train.unity.queued', 'task.train.unity.start', 'task.train.unity.target_red_task', 'task.train.unity.waiting_target', 'upgrade.merged', 'visual.fail', 'visual.pass', 'watch.alert'];

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : /\.(mjs|js)$/.test(d.name) ? [path.join(dir, d.name)] : []));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The names of BASELINE_EVENTS that no file under <root>/harness emits. */
export function missingEventNames(root) {
  const text = files(path.join(root, 'harness')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  return BASELINE_EVENTS.filter((n) => {
    const short = n.replace(/^task\.train\.(unity\.)?/, '');
    const forms = [`['"\`]${esc(n)}['"\`]`];
    if (n.startsWith('task.train.')) forms.push(`task\\.train\\.\\$\\{[^}]*\\}\\.${esc(short)}\\b`, `\\bev(Top)?\\([^\\n]*['"]${esc(short)}['"]`);
    if (n.startsWith('engine.afterland.')) forms.push(`\\bev\\(engine, ['"]${esc(n.slice(17))}['"]`);
    return !new RegExp(forms.join('|')).test(text);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const i = process.argv.indexOf('--root');
  const gone = missingEventNames(i > 0 ? path.resolve(process.argv[i + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  for (const n of gone) console.error(`[event-names] ${n} is read by scripts/baseline.py and no longer emitted in harness/`);
  console.log(gone.length ? `[event-names] FAIL: ${gone.length} name(s) gone` : `[event-names] PASS: ${BASELINE_EVENTS.length} names still emitted`);
  process.exit(gone.length ? 1 : 0);
}
