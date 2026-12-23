#!/usr/bin/env node
/**
 * scripts/run-gates.mjs — `npm run verify`: every gate of studio/gates.json and of the game's own studio.gates.json, one line each, and what to do about a red one.
 *   npm run verify [-- --deep | --only <id,id> | --except <id,id> | --required-only | --full | --wait | --no-detach]
 * A gate's whole output goes to .studio/gates/out/<gate>.log; what is shown of a red one is its failing lines and its end, 8,000
 * characters at most, since everything printed here is read by a model again on every later turn (docs/RESEARCH.md).
 * --deep adds the harness's own suites; --full runs what a Full studio would. Exit 1 when a required gate fails or nothing ran.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { splitEolOnly } from '../harness/eol-only.mjs';
import { observeVerify, seenBefore } from '../harness/error-memory.mjs';
import { emitEvent } from '../harness/event.mjs';
import { readJson, writeJson } from '../harness/fsafe.mjs';
import { gameFolder } from '../harness/game.mjs';
import { applyGateEnv, nodeModulesDrift, porcelainZ } from '../harness/gate-env.mjs';
import { gateFix } from '../harness/gate-fix.mjs';
import { acquireHeavy } from '../harness/heavy.mjs';
import { fileSafe, gitOut, gitText } from '../harness/helpers.mjs';
import { jobDone } from '../harness/jobs.mjs';
import { listLocks } from '../harness/lock.mjs';
import { scopeOf } from '../harness/mode.mjs';
import { inLaneCopy, mainRoot } from '../harness/main-root.mjs';
import { verifyApart } from './verify-apart.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const listOf = (f) =>
  has(f)
    ? String(argv[argv.indexOf(f) + 1] || '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : null;
const owner = /^[\w.-]+$/.test(process.env.STUDIO_LOCK_OWNER || '') ? process.env.STUDIO_LOCK_OWNER : '';
const SHOWN = process.env.CI ? 200000 : 8000;

/** A gate's lines, so that none can pass for this script's own verdict. */
const fenced = (text) => text.replace(/^(?=\s*\[(?:gates|verify)\])/gm, '| ');
/** What of a red gate's output is worth reading: its failing lines first, then its end. */
export function digest(text, max = SHOWN) {
  const lines = text
    .replace(/\u001b\[[0-9;]*m/g, '')
    .trimEnd()
    .split('\n');
  if (lines.join('\n').length <= max) return lines.join('\n');
  const bad = [...new Set(lines.filter((l) => /\bFAIL(?:ED)?\b|\berror\b|Error:|not ok\b/i.test(l)).map((l) => l.slice(0, 400)))]
    .join('\n')
    .slice(0, Math.floor(max * 0.6));
  return `${bad}\n… (${lines.length} lines; the end:)\n${lines.join('\n').slice(-(max - bad.length))}`;
}

/** Run one gate; its output goes to its log. { status, text }. */
function run(gate) {
  const file = path.join(root, '.studio', 'gates', 'out', `${fileSafe(gate.id)}.log`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return new Promise((resolve) => {
    const parts = [];
    const c = spawn(gate.command, {
      cwd: root,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, STUDIO_HEAVY_HELD: '1' },
    });
    for (const s of [c.stdout, c.stderr]) s.on('data', (d) => parts.push(d));
    const end = (status, more = '') => {
      const text = Buffer.concat(parts).toString('utf8') + more;
      fs.writeFileSync(file, text);
      resolve({ status, text });
    };
    c.on('error', (e) => end(1, `${e.message}\n`));
    c.on('close', (code, signal) => end(code ?? 1, signal ? `the gate was ended (${signal})\n` : ''));
  });
}

/** What in this checkout is not in its commit: tracked changes, and files git does not hold that a check could read. */
function dirt() {
  const status = porcelainZ(
    gitText(root, '-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ':(exclude)studio'),
  );
  const untracked = status.filter((x) => x.xy === '??').map((x) => x.file);
  const hidden = gitText(root, 'ls-files', '--others', '--ignored', '--exclude-standard', '--', 'harness', 'scripts', 'qa', 'game')
    .split('\n')
    .filter((f) => /\.(?:[cm]?js|json|cs)$/.test(f) && !/(^|\/)(?:bin|obj|reports|node_modules)\//.test(f));
  return {
    tracked:
      splitEolOnly(
        root,
        status.filter((x) => x.xy !== '??').map((x) => `${x.xy} ${x.file}`),
      ).real.length > 0,
    untracked: untracked.length,
    config: hidden.length,
    names: [...untracked, ...hidden].slice(0, 5),
  };
}

async function main() {
  if (process.env.STUDIO_ROLE === 'reviewer') {
    console.error('[gates] refused: a reviewer reads the last verify (npm run review shows it) and runs none.');
    return 1;
  }
  const apart =
    !has('--no-detach') &&
    !process.env.STUDIO_VERIFY_RUN &&
    !/^(off|0)$/i.test(process.env.STUDIO_VERIFY_DETACH || '') &&
    (has('--detach') || process.env.npm_lifecycle_event === 'verify');
  if (has('--wait') || apart)
    return verifyApart(
      argv.filter((a) => !['--wait', '--detach'].includes(a)),
      { wait: has('--wait') },
    );
  const env = applyGateEnv();
  for (const x of env.preload)
    console.log(`[gates] WARN this run was started with ${x}, which loads code into it: do not trust its exit code`);

  const game = gameFolder(root);
  const own = game ? readJson(path.join(root, game, 'studio.gates.json'), {}).gates || [] : [];
  const all = [
    ...JSON.parse(fs.readFileSync(path.join(root, 'studio', 'gates.json'), 'utf8')).gates,
    ...own.map((g) => ({ ...g, id: `game:${g.id}`, lite: true })),
  ];
  const [only, except] = [listOf('--only'), listOf('--except') || []];
  const unknown = [...(only || []), ...except].filter((id) => !all.some((g) => g.id === id));
  if (unknown.length) {
    console.error(`[gates] there is no gate ${unknown.join(', ')} (${all.map((g) => g.id).join(', ')})`);
    return 1;
  }
  const deep = has('--deep');
  const lite = !deep && !has('--full') && scopeOf() === 'lite';
  const skipped = [];
  const gates = all.filter((g) => {
    if (only) return only.includes(g.id);
    if (has('--required-only') && g.required === false) return false;
    const why = except.includes(g.id)
      ? '--except'
      : g.deep && !deep
        ? '--deep runs it'
        : g.trainOnly && process.env.STUDIO_GATE_PRIORITY !== 'landing'
          ? 'the train runs it'
          : lite && !g.lite
            ? 'Lite scope; --full runs it'
            : '';
    if (why) skipped.push(`${g.id} (${why})`);
    return !why;
  });
  if (skipped.length) console.log(`[gates] not run: ${skipped.join(', ')}`);
  if (!gates.length) {
    console.error('[gates] no gate ran, so nothing was checked: this is not a pass.');
    return 1;
  }
  const stale = nodeModulesDrift(root);
  if (stale) console.log(`[gates] WARN node_modules does not match package-lock.json: ${stale}`);

  const partial = Boolean(only || except.length);
  const place = partial ? null : acquireHeavy(mainRoot(), `verify of ${path.basename(root)}`, { kind: 'verify', log: console.log });
  const [head, tree, before, t0] = [gitOut(root, 'rev-parse', 'HEAD'), gitOut(root, 'rev-parse', 'HEAD^{tree}'), dirt(), Date.now()];
  const rows = [];
  const texts = {};
  try {
    for (const gate of gates) {
      const at = Date.now();
      const { status, text } = await run(gate);
      // Exit 3 with a NOT RUN line: the machine could not do it (no editor, no memory). No pass, and no fault of the work.
      const notRun =
        status === 3 || status === 0
          ? /^\[[\w-]+\] NOT RUN\b(.*)$/m
              .exec(text)?.[1]
              ?.replace(/^[\s:]+/, '')
              .slice(0, 300) || ''
          : '';
      const row = { id: gate.id, ok: status === 0, required: gate.required !== false, ms: Date.now() - at, ...(notRun ? { notRun } : {}) };
      rows.push(row);
      texts[gate.id] = text;
      if (status !== 0 && !notRun) console.log(`${fenced(digest(text))}\n(all of it: .studio/gates/out/${fileSafe(gate.id)}.log)`);
      console.log(
        `[gates] ${notRun ? 'NOT RUN' : row.ok ? 'PASS' : row.required ? 'FAIL' : 'WARN'} ${gate.id}${notRun ? `: ${notRun}` : ` (${(row.ms / 1000).toFixed(1)} s)`}`,
      );
      if (status !== 0 && !notRun) console.log(`[gates] Fix: ${gateFix(gate, text)}`);
    }
  } finally {
    place?.release();
  }
  const after = dirt();
  if (after.tracked && !before.tracked) console.log('[gates] WARN a check changed files git holds: git diff shows them');
  if (before.names.length)
    console.log(`[gates] note: files that are not committed (${before.names.join(', ')}): this verify does not count for task done`);

  const dirtyFrom = { tracked: before.tracked || after.tracked, untracked: before.untracked, config: before.config };
  const record = {
    at: new Date().toISOString(),
    head,
    tree,
    dirty: Boolean(dirtyFrom.tracked || dirtyFrom.untracked || dirtyFrom.config),
    dirtyFrom,
    partial,
    scope: lite ? 'lite' : 'full',
    rows,
  };
  const dir = path.join(root, '.studio');
  if (!inLaneCopy()) writeJson(path.join(dir, partial ? 'gates-last.json' : 'gates-last-full.json'), record);
  if (owner) writeJson(path.join(dir, 'gates', `${owner}${partial ? '' : '-full'}.json`), record);
  const failed = rows.filter((r) => !r.ok && r.required && !r.notRun);
  const open = rows.filter((r) => !r.ok && r.required && r.notRun);
  const ms = Date.now() - t0;
  emitEvent({
    type: 'gates.run',
    agent: owner || null,
    status: failed.length ? 'fail' : 'ok',
    durationMs: ms,
    msg: `verify: ${rows.filter((r) => r.ok).length}/${rows.length} passed${failed.length ? `; red: ${failed.map((r) => r.id).join(', ')}` : ''}`,
    meta: { partial, head },
  });
  if (!partial) jobDone({ kind: 'verify', id: owner || head.slice(0, 8), code: failed.length || open.length ? 1 : 0, ms });
  const tasks = owner ? listLocks().filter((l) => l.owner === owner && /^task:T-\d+$/.test(l.key)) : [];
  if (tasks.length === 1)
    for (const f of observeVerify({ task: tasks[0].key.slice(5), rows, outputOf: (id) => texts[id], cwd: root, head }).fixed)
      console.log(`[gates] note: kept for the next time ${f.gate} is red like that: ${f.commit}`);
  for (const l of seenBefore(failed.map((r) => ({ gate: r.id, text: texts[r.id] })))) console.log(`[gates] seen before: ${l}`);
  if (failed.length || open.length) {
    console.error(
      `[gates] ${failed.length ? `${failed.length} required gate(s) failed: ${failed.map((r) => r.id).join(', ')}` : ''}${open.length ? `${failed.length ? '; ' : ''}not run: ${open.map((r) => r.id).join(', ')}` : ''}`,
    );
    return failed.length ? 1 : 3;
  }
  console.log(
    `[gates] ${rows.filter((r) => r.ok && !r.notRun).length}/${rows.length} passed in ${Math.round(ms / 1000)} s, all required gates green`,
  );
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error(e.code === 'HEAVY_BUSY' ? e.message : e.stack);
    process.exitCode = e.code === 'HEAVY_BUSY' ? 3 : 1;
  },
);
