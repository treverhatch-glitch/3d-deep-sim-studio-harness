#!/usr/bin/env node
/**
 * harness/voice-pipeline.mjs — the voice lines of a game by hand (the stage is harness/pipelines/audio/voice/; task done
 * runs its check through harness/pipelines/audio/core.mjs).
 *   make [<lineId> …] [--force] [--by <you>] [--json]    speaks the lines that have no voice or an old one
 *   check [--json]                                       every line of the script, as task done checks a touched one
 * Exit 0 all good, 1 something is wrong, 3 the provider can't speak here (nothing was made).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './event.mjs';
import { flagValueOf, positionalOf } from './helpers.mjs';
import { recordVoice } from './pipelines/audio/voice/manifest-row.mjs';
import { makeVoice } from './pipelines/audio/voice/make.mjs';
import { voicePlaces } from './pipelines/audio/voice/script.mjs';
import { checkVoice, voiceText } from './pipelines/audio/voice/stage.mjs';

const EXIT = { pass: 0, none: 0, fail: 1, skip: 3 };

async function make(argv, only) {
  const by = flagValueOf(argv)('by') || 'voice-stage';
  const record = (rel, entry) => recordVoice(rel, entry, by);
  const r = await makeVoice({ root: REPO_ROOT, only, force: argv.includes('--force'), record });
  const said = [`[voice] made ${r.made.length}, up to date ${r.kept.length}, removed ${r.removed.length}`,
    ...(r.ok ? [] : [`[voice] ${r.skipped ? 'SKIP nothing was made' : 'FAIL'}: ${r.why}`])];
  return { result: r, text: said.join('\n'), code: r.ok ? 0 : r.skipped ? 3 : 1 };
}

function check() {
  const { scriptRel, bankRel } = voicePlaces(REPO_ROOT);
  const r = checkVoice(REPO_ROOT, { files: [scriptRel, bankRel] });
  return { result: r, text: voiceText(r).join('\n') || `[voice] nothing to check: ${r.why}`, code: EXIT[r.status] };
}

async function main() {
  const argv = process.argv.slice(2);
  const [cmd, ...only] = positionalOf(argv);
  if (!['make', 'check'].includes(cmd)) {
    console.error('usage: node harness/voice-pipeline.mjs make [<lineId> …] [--force] [--by <you>] [--json] | check [--json]');
    process.exitCode = 2;
    return;
  }
  const { result, text, code } = cmd === 'make' ? await make(argv, only) : check();
  console.log(argv.includes('--json') ? JSON.stringify(result) : text);
  process.exitCode = code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
