/**
 * scripts/new-threejs-game.mjs — what is Three.js's own in a new game (scripts/make-game.mjs makes it): the cartridge engine/_threejs
 * with one kit over it, without the modules the game does not want, and its packages.
 */
import path from 'node:path';
import { packagesReady } from '../harness/engines/threejs/deps.mjs';
import { identity, kits, makeProject } from '../harness/engines/threejs/kit.mjs';
import { MODULES } from '../harness/engines/threejs/layout.mjs';
import { readJson } from '../harness/fsafe.mjs';

const FIRST_KIT = 'blank';
const known = (root) =>
  kits(root)
    .map((k) => k.id)
    .join(', ');

function readme(name) {
  return [
    `# ${name}`,
    '',
    'A Three.js game. Its rules are the plain TypeScript in `src/sim`; `src/view` draws them; `src/kit` is ready-made (`modules.json`).',
    '',
    '| To | Run |',
    '| --- | --- |',
    '| play it while you work, in this folder | `npm install`, then `npm run dev` |',
    '| make one file that opens with a double click, in this folder | `npm run page` (dist/play.html) |',
    '| test the rules, from the studio | `npm run engine -- sim` |',
    '| test all of it, in a browser as well, from the studio | `npm run engine -- gate` |',
    `| record a rule change that was meant, from the studio | \`node harness/sim-gates.mjs golden engine/${name} --update\` |`,
    '| turn a ready-made module off, from the studio | `npm run engine -- modules physics off --why "…"` |',
    '',
  ].join('\n');
}

export const threejs = Object.freeze({
  rules: 'TypeScript',
  timeoutMin: 60,
  kitOf(id, root) {
    const k = kits(root).find((x) => x.id === id);
    if (!k) throw new Error(`there is no Three.js kit "${id}": ${known(root)}`);
    return k;
  },
  async scaffold({ root, name, kit, without = [] }) {
    const dir = path.join(root, 'engine', name);
    const k = makeProject({ root, kit: kit || FIRST_KIT, dir, without });
    const ready = packagesReady(dir, { root, log: console.log });
    const off = without.map(([m]) => m);
    const on = `${Object.keys(MODULES).length - off.length} modules on${off.length ? `, off: ${off.join(', ')}` : ''}`;
    const packages = ready.ok ? '' : `; its packages are not installed yet: ${ready.why}`;
    return `[new-game] engine/${name}/ made of the kit "${k.id}" (${on}${packages})`;
  },
  finish: (dir, name) =>
    identity(dir, {
      name,
      title: name
        .split('-')
        .map((w) => w[0].toUpperCase() + w.slice(1))
        .join(' '),
    }),
  directed: () => {},
  playSettings: null,
  readme,
  servers: { '*': { mcp: [] } },
  notChecked: 'its rules need Node 22.18 or newer',
  next: [
    '  npm run engine -- gate   its types, its tests, and the game itself in a browser',
    '  npm run dev              in its folder: play it while you change it',
  ],
  controls: (dir) => readJson(path.join(dir, 'controls.json')),
});
