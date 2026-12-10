#!/usr/bin/env node
/**
 * harness/world.mjs — the world's checks (docs/WORLD.md).
 *   npm run world -- walk [--nav <file>] [--level <name>] [--before <file>] [--radius <m>] [--no-task]
 *     can an agent still walk from every spawn to every goal? With no --nav, every level of studio/world.json that
 *     names a nav file (or its nav.file); no studio/world.json and no --nav: nothing to walk.
 *   npm run world -- presets check | list | show <name>
 *     mood and camera presets kept as data (studio/world/moods, studio/world/cameras).
 * --json prints one JSON line. Exit 0 pass or warnings, 1 a failure, 2 a usage error or a file that cannot be read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './event.mjs';
import { flagValueOf, positionalOf } from './helpers.mjs';
import { worldConfig, walkOnce, walkLines, loadTaskModule, WORLD_REL } from './world-walk.mjs';
import { checkPresets, readPresets } from './world-presets.mjs';

const stem = (f) => path.basename(String(f)).replace(/(\.nav)?\.json$/i, '');

/** `walk`: { code, lines, json }. */
export async function walkCmd(argv, root = REPO_ROOT) {
  const flag = flagValueOf(argv);
  const cfg = worldConfig(root);
  const noTask = argv.includes('--no-task');
  if (!noTask) await loadTaskModule();
  const one = (navFile, level) => walkOnce({ navFile, level, beforeFile: flag('before'), radius: flag('radius'), root, fileTask: !noTask });
  if (flag('nav')) {
    const nav = path.resolve(flag('nav'));
    const level = flag('level') || cfg.levels.find((l) => l.nav && path.resolve(root, l.nav) === nav)?.name || stem(nav);
    const r = one(nav, level);
    return { code: r.code, lines: walkLines(r), json: r };
  }
  const levels = cfg.levels.filter((l) => (l.nav || cfg.nav.file) && (!flag('level') || l.name === flag('level')));
  if (!levels.length) {
    const why = cfg.exists ? `no level of ${WORLD_REL} names a nav file` : `no ${WORLD_REL} and no --nav`;
    return { code: 0, lines: [`Nothing to walk: ${why}.`], json: { code: 0, status: 'skipped', why } };
  }
  const runs = levels.map((l) => one(path.resolve(root, l.nav || cfg.nav.file), l.name));
  const code = Math.max(...runs.map((r) => r.code));
  return { code, lines: runs.flatMap(walkLines), json: { code, runs } };
}

/** `presets check | list | show <name>`: { code, lines, json }. */
export function presetsCmd(argv, root = REPO_ROOT) {
  const [, sub, name] = positionalOf(argv);
  if (sub === 'check') {
    const r = checkPresets(root);
    const lines = [`presets: ${r.moods.length} moods, ${r.cameras.length} cameras: ${r.code ? 'FAIL' : 'ok'}`,
      ...r.errors.map((e) => `FAIL: ${e}`), ...r.warnings.map((w) => `WARNING: ${w}`)];
    return { code: r.code, lines, json: r };
  }
  const all = readPresets(root);
  if (sub === 'list') {
    const json = { code: 0, moods: Object.keys(all.moods), cameras: Object.keys(all.cameras) };
    return { code: 0, lines: [`moods: ${json.moods.join(', ') || 'none'}`, `cameras: ${json.cameras.join(', ') || 'none'}`], json };
  }
  if (sub === 'show' && name) {
    const kind = name in all.moods ? 'mood' : name in all.cameras ? 'camera' : null;
    if (!kind) return { code: 1, lines: [`No preset ${name}.`], json: { code: 1, error: `no preset ${name}` } };
    const preset = all[`${kind}s`][name];
    return { code: 0, lines: [`${kind} ${name}:`, JSON.stringify(preset, null, 2)], json: { code: 0, kind, name, preset } };
  }
  return { code: 2, lines: ['presets check | list | show <name>'], json: { code: 2 } };
}

export async function cli(argv) {
  const [cmd] = positionalOf(argv);
  if (cmd === 'walk') return walkCmd(argv);
  if (cmd === 'presets') return presetsCmd(argv);
  const head = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(3, 9).map((l) => l.replace(/^ \*\s?/, ''));
  return { code: 2, lines: head, json: { code: 2 } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const r = await cli(process.argv.slice(2));
  if (process.argv.includes('--json')) console.log(JSON.stringify(r.json));
  else for (const l of r.lines) (r.code ? console.error : console.log)(l);
  process.exit(r.code);
}
