/**
 * harness/clip-file.mjs — a clip as one file, <name>.clip: the frames of a few seconds of a game, one after the other, so that a
 * page asks once
 * and lays several clips side by side in step (harness/director-console/public/clip.js reads it).
 *   layout: "CLIP", frames a second, number of frames, the length of each (whole numbers of 32 bits, little-endian), then the JPEGs
 */
import fs from 'node:fs';

export function packClip(files, fps) {
  const frames = files.map((f) => fs.readFileSync(f));
  const head = Buffer.alloc(12 + frames.length * 4);
  head.write('CLIP', 0, 'latin1');
  head.writeUInt32LE(fps, 4);
  head.writeUInt32LE(frames.length, 8);
  frames.forEach((b, i) => head.writeUInt32LE(b.length, 12 + i * 4));
  return Buffer.concat([head, ...frames]);
}
