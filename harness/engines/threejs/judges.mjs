/**
 * harness/engines/threejs/judges.mjs — the files of a Three.js game that decide what its checks say, and how its tests are
 * read. The program that plays the rules and the one that opens the browser are the harness's own, so what is left
 * is how the game is built and typed.
 */
import { leftOut, testsIn } from './source.mjs';

/** How the game is typed, built and tested, and which packages it has. */
const HOW = /(^|\/)(?:tsconfig[\w.-]*\.json|vite\.config\.\w+|package(?:-lock)?\.json|\.npmrc|node\.config\.json|src\/kit\/bridge\.ts)$/;

export const judges = Object.freeze({
  files: ['golden.json', 'tsconfig.json', 'vite.config.ts', 'package.json', 'package-lock.json'],
  /** Does a change of this file change what the checks are? */
  changes: (file) => HOW.test(file),
  sources: ':(top,glob)**/*.test.ts',
  isTest: (file) => /\.test\.ts$/.test(file),
  leftOut,
  maybe: 'skip|todo|only',
  testsIn,
  /** A file a person should see changed, though nothing is wrong with it. */
  seen: (file) => (/(^|\/)modules\.json$/.test(file) ? 'which ready-made modules this game uses' : ''),
});
