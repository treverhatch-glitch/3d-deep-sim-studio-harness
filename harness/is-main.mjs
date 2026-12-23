/**
 * harness/is-main.mjs — is this module the program that was started? `if (isMain(import.meta.url)) …`. Both names are followed to the
 * real file: started through a link (a linked checkout, npm link, /tmp on a Mac) argv[1] and import.meta.url differ, and a command that
 * compares them as text does nothing and exits 0, which reads as a pass. Node built-ins only.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isMain(url) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(url)); } catch { return false; }
}
