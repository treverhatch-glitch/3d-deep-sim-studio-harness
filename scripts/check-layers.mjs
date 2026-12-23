#!/usr/bin/env node
/**
 * scripts/check-layers.mjs — the harness's layers hold: Studio (4) > Work (3) > Engine (2) > Kernel (1), and an import only goes down.
 *   always red    a file outside harness/engines/ that imports the inside of an engine (harness/engines/<name>/…) instead of a door
 *                 beside contract.mjs; a Kernel module that imports anything but the Kernel
 *   only fewer    an Engine or Work module that imports a layer above it: harness/layers.json "exceptions" holds how many are left
 * Static and dynamic imports count alike. harness/layers.json says which module is in which layer.
 *   node scripts/check-layers.mjs [--list] [--root <dir>]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = args.includes('--root') ? path.resolve(args[args.indexOf('--root') + 1]) : own;
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'harness', 'layers.json'), 'utf8'));
const DIRS = ['harness', 'scripts', '.claude', 'tools'];
const INSIDE = /^harness\/engines\/([^/]+)\//;
/** Old command names that only start the moved program (one release). */
const FORWARD = /process\.argv\[1\] = fileURLToPath\(at\);\nimport\(at\.href\);/;
const IMPORT = /(?:from\s*|import\s*\(\s*|^\s*import\s*)(['"])(\.\.?\/[^'"\n$]+?\.mjs)\1/gm;

const glob = (p) => new RegExp(`^harness/${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}\\.mjs$`);
const kernel = new Set(cfg.kernel.map((m) => `harness/${m}.mjs`));
const engine = new Set(cfg.engine.map((m) => `harness/${m}.mjs`));
const studio = cfg.studio.map(glob);
const engineScripts = new Set(cfg.engineScripts);

/** 1 Kernel, 2 Engine, 3 Work, 4 Studio; null for a script (it may call any layer's front). */
function layerOf(file) {
  if (file.startsWith('harness/engines/') || engineScripts.has(file) || engine.has(file)) return 2;
  if (!file.startsWith('harness/')) return null;
  if (kernel.has(file)) return 1;
  return studio.some((re) => re.test(file)) ? 4 : 3;
}

const list = execFileSync('git', ['ls-files', '-c', '-o', '--exclude-standard', ...DIRS],
  { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const files = list.split('\n').filter((f) => f.endsWith('.mjs') && fs.existsSync(path.join(root, f)));
const NAMES = ['', 'Kernel', 'Engine', 'Work', 'Studio'];
const wrong = [];
const up = { 'engine-up': [], 'work-up': [] };
for (const file of files) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  if (FORWARD.test(text)) continue;
  const from = layerOf(file);
  for (const m of text.matchAll(IMPORT)) {
    const to = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[2]));
    const inside = INSIDE.exec(to);
    const door = inside && /^harness\/engines\/[^/]+\.mjs$/.test(file) && to.split('/').length === 4;
    if (inside && !door && INSIDE.exec(file)?.[1] !== inside[1] && !engineScripts.has(file)) {
      wrong.push(`${file} imports ${to}: ask for the engine through a door, `
        + 'harness/engines/{project,editor,player,pipelines}.mjs (harness/engines/contract.mjs)');
      continue;
    }
    const at = layerOf(to);
    if (from === null || at === null || at <= from) continue;
    const line = `${file} (${NAMES[from]}) imports ${to} (${NAMES[at]})`;
    if (from === 1) wrong.push(`${line}: the Kernel stands alone`);
    else up[from === 2 ? 'engine-up' : 'work-up'].push(line);
  }
}
for (const [kind, lines] of Object.entries(up)) {
  const allowed = Number(cfg.exceptions?.[kind]) || 0;
  if (args.includes('--list')) for (const l of lines) console.log(`  ${kind}: ${l}`);
  if (lines.length > allowed) {
    const at = kind === 'engine-up' ? 'the Engine layer' : 'Work';
    wrong.push(`${lines.length} imports go up from ${at}, ${allowed} are allowed (node scripts/check-layers.mjs --list)`);
  } else if (lines.length < allowed) console.log(`[layers] ${kind}: ${lines.length} left of ${allowed}: lower it in harness/layers.json`);
}
for (const w of wrong) console.error(`[layers] FAIL ${w}`);
const left = Object.entries(up).map(([k, l]) => `${k} ${l.length}`).join(', ');
if (!wrong.length) console.log(`[layers] PASS ${files.length} files; still going up: ${left}`);
process.exit(wrong.length ? 1 : 0);
