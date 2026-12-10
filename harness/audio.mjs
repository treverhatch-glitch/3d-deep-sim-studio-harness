#!/usr/bin/env node
/**
 * harness/audio.mjs — `npm run audio -- check | fix | make | sheet | list` (docs/AUDIO-AND-NARRATIVE.md "The audio gate").
 *   check [<file>…] [--all] [--task T-1 | --base <commit>] [--json]   numbers, then FAIL / WARN; exit 1 on a FAIL
 *   fix <file> [--in-place] [--loop] [--json]          trim, fade, DC, gain to the category's target under its ceiling
 *   make <recipe> [--out <file>] [--by <you>] [--vault] [--json]       a sound from studio/audio/recipes/<name>.sfx.json
 *   sheet <file|folder> [--out <png>] [--json]          contact sheet + review request (a person or reviewer answers)
 *   list                                                 the recipes and every tracked sound file with its category
 * The pipeline: maker -> normaliser -> gate (code) -> second look (a person or a model) -> record (the asset ledger).
 * check with no file: the task's changed sound files (--task), else since --base, else the ones not committed yet.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from './event.mjs';
import { flagValueOf, positionalOf, relPosix, slashRel as slash } from './helpers.mjs';
import { allSoundFiles, audioConfig, audioGateText, categoryOf, changedSoundFiles, checkFiles, isLoop, isSoundFile } from './audio-gate.mjs';

const argv = process.argv.slice(2);
const flag = flagValueOf(argv);
const [cmd = 'help', ...rest] = positionalOf(argv);
const asJson = argv.includes('--json');
const say = (j, text) => console.log(asJson ? JSON.stringify(j) : text);
const relOf = (f) => slash(relPosix(REPO_ROOT, path.resolve(REPO_ROOT, f)));

async function filesToCheck() {
  if (argv.includes('--all')) return allSoundFiles(REPO_ROOT);
  if (rest.length) return rest.map(relOf);
  let base = flag('base');
  if (!base && flag('task')) base = (await import('./done-check.mjs')).taskBase(flag('task'));
  if (base) return changedSoundFiles(REPO_ROOT, { base });
  const st = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true });
  const files = String(st.stdout || '').split('\n').map((l) => l.slice(3).replace(/^.* -> /, '').replace(/^"|"$/g, ''));
  return changedSoundFiles(REPO_ROOT, { files });
}

/** A folder's sound files, or the one file. */
function soundsUnder(arg) {
  const abs = path.resolve(REPO_ROOT, arg);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    return fs.readdirSync(abs).filter((n) => isSoundFile(n)).sort().map((n) => relOf(path.join(abs, n)));
  }
  return [relOf(arg)];
}

if (cmd === 'check') {
  const res = checkFiles(REPO_ROOT, await filesToCheck());
  say(res, audioGateText(res));
  process.exit(res.ok ? 0 : 1);
} else if (cmd === 'fix') {
  const { fixFile, fixText } = await import('./audio-fix.mjs');
  const r = fixFile(rest[0], { inPlace: argv.includes('--in-place'), loop: argv.includes('--loop') });
  say(r, fixText(r));
  process.exit(r.ok ? 0 : 1);
} else if (cmd === 'make') {
  const { makeSound } = await import('./audio-make.mjs');
  const by = flag('by') || process.env.STUDIO_LOCK_OWNER || 'audio-maker';
  const r = await makeSound(rest[0], { out: flag('out'), by, vault: argv.includes('--vault') });
  const g = r.gate || {};
  say(r, r.message || [`[audio] made ${r.out} from ${r.recipe} (${r.category}): ${r.steps.join('; ')}`,
    audioGateText({ files: [{ file: r.out, category: r.category, loop: Boolean(g.numbers?.seam), ...g }] }),
    `[audio] sheet ${r.sheet}; review request ${r.review}`,
    `[audio] ledger ${r.ledger} (own work, recipe ${r.recipe})${r.vault ? `; vault ${r.vault}` : ''}`].join('\n'));
  process.exit(r.ok ? 0 : 1);
} else if (cmd === 'sheet') {
  if (!rest[0]) { console.error('Usage: npm run audio -- sheet <file|folder> [--out <png>]'); process.exit(2); }
  const { sheetFor } = await import('./audio-sheet.mjs');
  const r = sheetFor(REPO_ROOT, soundsUnder(rest[0]), { out: flag('out') });
  const answer = 'Nothing is approved by code: npm run asset -- review <name> --pass|--fail "why" --by <you>.';
  const line = `[audio] sheet ${r.sheet} (${r.files.length} file(s)); review requests: ${r.reviews.join(', ')}. ${answer}`;
  say(r, r.sheet ? line : '[audio] no readable sound file there');
  process.exit(r.sheet ? 0 : 1);
} else if (cmd === 'list') {
  const cfg = audioConfig(REPO_ROOT);
  const dir = path.join(REPO_ROOT, 'studio', 'audio', 'recipes');
  const recipes = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.sfx.json')).sort() : [];
  const files = allSoundFiles(REPO_ROOT).map((f) => ({ file: f, category: categoryOf(f, cfg).name, loop: isLoop(f, cfg) }));
  say({ recipes, files, strict: cfg.strict, config: cfg.declared ? 'studio/audio.json' : 'built-in defaults' }, [
    `Recipes (studio/audio/recipes/): ${recipes.join(', ') || 'none'}`,
    `Sound files (${cfg.declared ? 'studio/audio.json' : 'built-in defaults'}${cfg.strict ? ', strict' : ''}):`,
    ...files.map((f) => `  ${f.file}  ${f.category}${f.loop ? ', loop' : ''}`)].join('\n'));
} else {
  console.log('Usage: npm run audio -- check [<file>…] [--all] | fix <file> [--in-place] [--loop] | make <recipe> [--vault]\n'
    + '       npm run audio -- sheet <file|folder> | list');
  process.exit(cmd === 'help' || cmd === '--help' ? 0 : 2);
}
