#!/usr/bin/env node
/**
 * harness/dialogue.mjs — `npm run dialogue -- check [files] [--all] [--json] | stats <file> | dot <file>` (3.8.0, part b).
 *
 * Reads the harness's own *.dialogue.json and Yarn Spinner *.yarn files into one graph and checks it with no model
 * (harness/dialogue-check.mjs). With no dialogue file in the repo it does nothing and says nothing. Task done runs it
 * for the dialogue files the task added or changed (harness/dialogue-done.mjs), as the asset gate does for assets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { checkDialogue, isDialogueFile } from './dialogue-check.mjs';
import { loadGraphs } from './dialogue-read.mjs';
import { dialogueDot, dialogueStats } from './dialogue-stats.mjs';

const slash = (p) => String(p).split(path.sep).join('/');

/** The dialogue files a change added or changed: `files` when given, else STUDIO_GATE_CHANGED, else git since `base`. */
export function changedDialogueFiles(root, { files = null, base = null } = {}) {
  let list = files;
  const env = String(process.env.STUDIO_GATE_CHANGED || '').split(',').filter(Boolean);
  if (!list && env.length) list = env;
  if (!list && base) {
    const o = { cwd: root, encoding: 'utf8' };
    const d = spawnSync('git', ['diff', '--name-only', '--diff-filter=AMR', base, 'HEAD'], { ...o, windowsHide: true });
    const u = spawnSync('git', ['ls-files', '--others', '--exclude-standard'], { ...o, windowsHide: true });
    list = [...(d.status === 0 ? d.stdout.split('\n') : []), ...(u.status === 0 ? u.stdout.split('\n') : [])];
  }
  const names = [...new Set((list || []).map((f) => slash(f).trim()).filter(Boolean))];
  return names.filter((f) => isDialogueFile(f) && fs.existsSync(path.join(root, f)));
}

/** One finding as a line a person reads. */
export function findingText(f) {
  const tag = f.level === 'NOTE' ? 'note' : f.level;
  const where = `${f.file}${f.line ? `:${f.line}` : ''}`;
  return `[dialogue] ${tag}${f.level === 'NOTE' ? '' : ` ${f.check}`} ${where}${f.node ? ` node ${f.node}` : ''}: ${f.msg}`;
}

/** The text of a result: every finding, then one summary line. Empty when no file was checked. */
export function resultText(r) {
  if (!r.files.length) return '';
  const fails = r.findings.filter((f) => f.level === 'FAIL').length;
  const warns = r.findings.filter((f) => f.level === 'WARN').length;
  const sum = `[dialogue] ${fails ? 'FAIL' : 'ok'}: ${r.files.length} file(s), ${fails} failure(s), ${warns} warning(s)`;
  return [...r.findings.map(findingText), sum].join('\n');
}

function main(argv) {
  const root = process.cwd();
  const [cmd, ...rest] = argv;
  const flags = rest.filter((a) => a.startsWith('--'));
  const args = rest.filter((a) => !a.startsWith('--'));
  if (cmd === 'check' || !cmd) {
    const r = args.length ? checkDialogue(root, { files: args.map(slash) }) : checkDialogue(root, { all: true });
    const failed = r.findings.some((f) => f.level === 'FAIL');
    if (flags.includes('--json')) console.log(JSON.stringify({ ok: !failed, files: r.files, findings: r.findings }));
    else { const t = resultText(r); if (t) console.log(t); }
    return failed ? 1 : 0;
  }
  if ((cmd === 'stats' || cmd === 'dot') && args[0]) {
    const { graphs, findings } = loadGraphs(root, [slash(args[0])]);
    const bad = findings.find((f) => f.level === 'FAIL');
    if (!graphs.length || bad) { console.error(`[dialogue] ${bad ? findingText(bad) : `${args[0]}: no story found`}`); return 1; }
    for (const g of graphs) console.log(cmd === 'dot' ? dialogueDot(g) : JSON.stringify(dialogueStats(g), null, 2));
    return 0;
  }
  console.log(['Usage: npm run dialogue -- check [files] [--all] [--json]', '       npm run dialogue -- stats <file>',
    '       npm run dialogue -- dot <file>'].join('\n'));
  return cmd === 'help' || cmd === '--help' ? 0 : 2;
}

const self = path.resolve(fileURLToPath(import.meta.url));
if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
