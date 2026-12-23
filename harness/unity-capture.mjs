#!/usr/bin/env node
/** Moved to harness/engines/unity/capture.mjs. A studio that calls it by this name has one release to change it. */
import { fileURLToPath } from 'node:url';

const at = new URL('./engines/unity/capture.mjs', import.meta.url);
process.argv[1] = fileURLToPath(at);
import(at.href);
