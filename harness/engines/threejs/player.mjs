/** harness/engines/threejs/player.mjs — a built Three.js game: the smoke run and the pictures, for harness/engines/player.mjs. */
import path from 'node:path';
import { capture, INFO, smoke } from './play.mjs';

export const player = Object.freeze({
  smoke: { run: smoke, infoFile: INFO },
  capture: {
    run: capture,
    shots: () => ({ ok: true, shots: [] }),
    reportPath: (root) => path.join(root, '.studio', 'gates', 'threejs-visual-capture.json'),
  },
  fast: null,
});
