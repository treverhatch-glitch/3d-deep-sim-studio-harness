/** harness/engines/threejs/project.mjs — a Three.js game's files, for harness/engines/project.mjs. */
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { packagesReady } from './deps.mjs';
import { files, isThree } from './layout.mjs';
import { identity, kits, makeProject, partLines, turn } from './kit.mjs';
import { judges } from './judges.mjs';
import { purity, syntax } from './statics.mjs';

/** The folders of src as the units of a game: who may load whom is a matter of folders here. */
const units = (dir) =>
  [
    ...new Set(
      files(dir, ['.ts'])
        .map((f) => /^src\/(\w+)\//.exec(f)?.[1])
        .filter(Boolean),
    ),
  ].map((name) => ({ name, dir: `src/${name}` }));
const nothing = () => [];

/** The changed files alone, for the hook that asks before a session ends. */
function lint(dir, changed) {
  const mine = changed.filter((f) => /\.ts$/.test(f) && files(dir, ['.ts']).includes(f));
  const rules = mine.some((f) => f.startsWith('src/sim/')) ? purity(dir).problems : [];
  return { problems: [...syntax(dir, { files: mine }).problems.map((x) => `${x.file}:${x.line} ${x.what}`), ...rules] };
}

/** The disk, the memory, the network, no browser: nobody's work. */
const MACHINE = new RegExp(
  ['ENOSPC', 'JavaScript heap out of memory', 'npm (?:error|ERR!).*(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN)', 'no browser is here']
    .map((x) => `${x}.*`)
    .join('|'),
);

export const project = Object.freeze({
  label: 'Three.js',
  is: isThree,
  kept: ['node_modules'],
  judges,
  files,
  modules: {
    scan: units,
    at: units,
    ownerOf: (dir, f) => units(dir).find((u) => f.startsWith(`${u.dir}/`)) || null,
    resolve: nothing,
    graph: nothing,
    graphOf: nothing,
  },
  writeIds: nothing,
  syntax,
  notTheWork: (text) => MACHINE.exec(text)?.[0] || '',
  laneReady({ dir, root }) {
    const r = packagesReady(dir, { root });
    return r.ok ? '' : `The game's packages are not ready: ${r.why}`;
  },
  lint,
  shipped: {
    files,
    packages: (dir) => {
      const lock = readJson(path.join(dir, 'package-lock.json'), { packages: {} });
      const all = Object.entries(lock.packages).filter(([at, p]) => at && !p.dev && !p.optional);
      return {
        packages: all.map(([at, p]) => ({ name: at.replace(/^.*node_modules\//, ''), version: p.version, licence: p.license || '' })),
        problems: [],
      };
    },
    stripping: () => ({ problems: [] }),
  },
  quarantine: { filter: () => '', env: () => ({}) },
  parts: { list: partLines, turn },
  kits: { list: kits, make: makeProject, identity },
});
