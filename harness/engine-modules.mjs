#!/usr/bin/env node
/**
 * harness/engine-modules.mjs — the ready-made modules of the game (saves, physics, walking maps, …), on or off as its lead says.
 *   npm run engine -- modules                                     which there are, which are on, why one is off
 *   npm run engine -- modules physics off --why "a card game" --by producer
 * In a task's work copy the change is only written there. Anywhere else it is a branch of its own that lands at once with every check, the
 * game in a browser included: a module some code still needs cannot go. A builder asks: it is a decision about the game, not about a task.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { runLand } from './engine-land.mjs';
import { workProject } from './engine-lane.mjs';
import { engineTarget } from './engine-tracks.mjs';
import { engineAt, projectOf } from './engines/project.mjs';
import { flagOf, git, slash } from './helpers.mjs';
import { isBuilderSession } from './holdout-dir.mjs';
import { isMain } from './is-main.mjs';
import { mainRoot } from './main-root.mjs';

const WHO = ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local'];

/** One change as a commit on a branch of its own: { branch } or { error }. */
function branchOf({ dir, cfg, parts, change, by }) {
  const top = git(dir, 'rev-parse', '--show-toplevel').stdout.trim();
  const inside = path.relative(fs.realpathSync(top), fs.realpathSync(dir));
  const branch = `modules/${change.name}-${change.on ? 'on' : 'off'}-${Date.now().toString(36)}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-modules-'));
  const copy = path.join(tmp, 'w');
  try {
    const add = git(top, 'worktree', 'add', '-q', '-b', branch, copy, cfg.target);
    if (add.status !== 0) return { error: String(add.stderr).trim() };
    parts.turn(path.join(copy, inside), [change], by);
    const title = `Turn ${change.name} ${change.on ? 'on' : 'off'}`;
    const c = git(copy, ...WHO, 'commit', '-q', '-a', '--no-gpg-sign', '-m', `${title}\n\n${change.why || ''}\nBy: ${by}`);
    return c.status === 0 ? { branch } : { error: `nothing to change: ${change.name} is ${change.on ? 'on' : 'off'} already` };
  } finally {
    git(top, 'worktree', 'remove', '--force', copy);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** { ok, lines } */
export function turnModule({ name, on, why, by, root = mainRoot(), dir = workProject(null, { root }), env = process.env, land = runLand }) {
  const no = (line) => ({ ok: false, lines: [line] });
  const engine = dir && engineAt(dir);
  const parts = engine && projectOf(engine).parts;
  if (!parts) return no('this game has no ready-made modules to turn off (Three.js games have)');
  if (!name) return { ok: true, lines: parts.list(dir) };
  if (typeof on !== 'boolean') return no('say on or off: npm run engine -- modules <name> on|off --why "…" --by <you>');
  if (isBuilderSession(process.cwd(), env))
    return no('a builder does not decide this: ask the producer (npm run task -- pause <ID> --note "…")');
  if (!by) return no('say who decides: --by producer, --by overseer or your name');
  const change = { name, on, why };
  try {
    if (slash(dir).includes('/.lanes/')) {
      parts.turn(dir, [change], by);
      return { ok: true, lines: [`${name} is ${on ? 'on' : 'off'} in this work copy: commit it with the change that belongs to it`] };
    }
    const { cfg } = engineTarget(engine, { root });
    const b = branchOf({ dir, cfg, parts, change, by });
    if (b.error) return no(b.error);
    const r = land({ root, engine, branches: [b.branch], label: `modules ${name}` });
    git(dir, 'branch', '-D', b.branch);
    if (r.status !== 'pass') return no(`${name} stays as it was: ${r.why}`);
    emitEvent({ type: 'engine.modules', agent: by, to: 'producer', msg: `${name} is ${on ? 'on' : `off: ${why}`}` });
    return { ok: true, lines: [`${name} is ${on ? 'on' : 'off'}, and the game still passes every check`] };
  } catch (e) {
    return no(e.message);
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = flagOf(args);
  const [name, how] = args[0]?.startsWith('--') ? [] : args;
  const r = turnModule({ name, on: how === 'on' ? true : how === 'off' ? false : undefined, why: flag('why') || '', by: flag('by') || '' });
  for (const l of r.lines) (r.ok ? console.log : console.error)(l);
  process.exitCode = r.ok ? 0 : 1;
}
