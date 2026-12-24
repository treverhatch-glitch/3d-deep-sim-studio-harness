/**
 * harness/engines/threejs/kit.mjs — the kinds of Three.js game a new project can start as. engine/_threejs is what every game shares (the
 * cartridge), engine/_threejs/Kits/<id>/ is one kind of game laid over it: its rules, its view, its words, its tests, its recorded games.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../../fsafe.mjs';
import { MODULES, MODULES_FILE, templateOf, TUNING } from './layout.mjs';

const SKIP = /^(node_modules|dist|captures|Kits|\.git)$/;
const kitsDir = (root) => path.join(templateOf(root), 'Kits');

export function kits(root) {
  const dir = kitsDir(root);
  return (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
    .map((id) => ({
      ...readJson(path.join(dir, id, 'kit.json'), {}),
      id,
      engine: 'threejs',
      dir: path.join(dir, id),
      picture: path.join(dir, id, 'preview.jpg'),
    }))
    .filter((k) => k.title);
}

const copy = (from, to, not = []) =>
  fs.cpSync(from, to, {
    recursive: true,
    filter: (f) => f === from || (!SKIP.test(path.basename(f)) && !not.includes(path.relative(from, f))),
  });

/** The cartridge with one kit over it, in `dir`. `without`: modules this game does not want, as [name, why]. */
export function makeProject({ root, kit, dir, without = [] }) {
  const k = kits(root).find((x) => x.id === kit);
  if (!k)
    throw new Error(
      `there is no Three.js kit "${kit}": ${kits(root)
        .map((x) => x.id)
        .join(', ')}`,
    );
  copy(templateOf(root), dir);
  copy(k.dir, dir, ['preview.jpg']);
  turn(
    dir,
    without.map(([name, why]) => ({ name, on: false, why })),
  );
  return k;
}

/** Turns modules on or off in modules.json. Throws on a name there is not. */
export function turn(dir, changes, by = '') {
  const file = path.join(dir, MODULES_FILE);
  const set = readJson(file, {});
  for (const { name, on, why } of changes) {
    if (!Object.hasOwn(MODULES, name)) throw new Error(`there is no module "${name}": ${Object.keys(MODULES).join(', ')}`);
    if (!on && !String(why || '').trim()) throw new Error(`"${name}" off needs a reason: --why "…"`);
    set[name] = on ? { on } : { on, why: String(why).trim(), ...(by ? { by } : {}) };
  }
  if (changes.length)
    fs.writeFileSync(
      file,
      `{\n${Object.entries(set)
        .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
        .join(',\n')}\n}\n`,
    );
}

/** Gives a new project its own name; a directed one its title, its seed and the numbers of its rules. What it cannot follow is said. */
export function identity(dir, { name, title, seed, tuning, style }) {
  const file = path.join(dir, 'src', 'game.json');
  if (name || title)
    writeJson(file, {
      ...readJson(file, {}),
      ...(name ? { id: name } : {}),
      ...(title ? { title } : {}),
      ...(seed === undefined ? {} : { seed }),
    });
  const pkg = path.join(dir, 'package.json');
  if (name) fs.writeFileSync(pkg, `${JSON.stringify({ ...readJson(pkg), name }, null, 2)}\n`);
  const rules = Object.entries(tuning || {})
    .filter(([k]) => k.startsWith('sim.'))
    .map(([k, v]) => [k.slice(4), v]);
  if (rules.length) writeJson(path.join(dir, TUNING), { ...readJson(path.join(dir, TUNING), {}), ...Object.fromEntries(rules) });
  return style ? ["its colours and camera are the kit's own: the look of the direction is a task for the board"] : [];
}

/** The modules of a game, one line each. */
export function partLines(dir) {
  const set = readJson(path.join(dir, MODULES_FILE), {});
  return Object.entries(MODULES).map(([name, m]) => {
    const { on, why, by } = set[name] || {};
    return `${name.padEnd(9)} ${on ? 'on ' : 'off'}  ${m.does}${on ? '' : ` — ${why || 'no reason given'}${by ? ` (${by})` : ''}`}`;
  });
}
