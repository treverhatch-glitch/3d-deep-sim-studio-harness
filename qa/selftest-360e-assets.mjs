/**
 * qa/selftest-360e-assets.mjs — unit 360e's asset checks: the commands listed (e14), `art approve` on a factory-made asset moving every
 * file beside the model and replacing the pending ledger row (e15), and `asset make` writing no "not done" event on its pseudo-task (e16).
 * A node script stands in for Blender (it is never proof that Blender ran, docs/REAL-RUNS.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pinnedMachine } from './kit.mjs';

export async function assetChecks({ dir, run, report, T }) {
  const { cubeGlb, previewPng, cubeSpec } = await import(pathToFileURL(path.join(dir, 'qa', 'fixtures', 'glb-cube.mjs')).href);
  const events = path.join(dir, '.studio', 'events-360e-assets.jsonl');
  const env = { ...pinnedMachine(), STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_HELD: '', STUDIO_LOCK_OWNER: '', STUDIO_AGENT: '', STUDIO_ROLE: '', STUDIO_GAME: '',
    STUDIO_TRAIN: 'off', STUDIO_GATE_CHANGED: '', STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off', STUDIO_MAIN_ROOT: '', npm_lifecycle_event: '',
    AGENT_EVENTS_FILE: events, CLAUDECODE: '', AI_AGENT: '', CODEX_SANDBOX: '', GEMINI_CLI: '' };
  const w = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
  const rj = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8')); } catch { return null; } };
  const evs = () => { try { return fs.readFileSync(events, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  const node = (args) => run(dir, `node ${args}`, env);
  const text = (r) => `${r.stdout || ''}${r.stderr || ''}`;

  // e14: the vault command is on the help screen and the command sheet.
  const helpAll = node('harness/help.mjs --all');
  const helpDefault = node('harness/help.mjs');
  const lite = /Scope: lite/.test(helpDefault.stdout);
  const llms = fs.readFileSync(path.join(dir, 'studio', 'llms.txt'), 'utf8');
  report('3.60 (e14): `npm run vault` is on the help screen (every script, and the grouped list unless the scope is lite) and has a line in studio/llms.txt',
    /npm(\.cmd)? run vault\s/.test(helpAll.stdout) && (lite || /run vault -- find/.test(helpDefault.stdout)) && /^- `npm run vault -- /m.test(llms),
    JSON.stringify({ lite, all: /run vault/.test(helpAll.stdout), llms: /npm run vault/.test(llms) }));

  // The factory's own settings: a stand-in normaliser for Blender, an empty vault, the asset folder in the game's check settings.
  const game = rj('studio/game.json') || {};
  w('studio/game.json', JSON.stringify({ ...game, assets: { paths: ['assets'] } }, null, 2));
  w('studio/vault.json', JSON.stringify({ folder: path.join(T, 'vault'), hitLine: 0.6 }));
  const glb = path.join(T, 'crate.glb'); fs.writeFileSync(glb, cubeGlb('crate'));
  const prev = path.join(T, 'prev.png'); fs.writeFileSync(prev, previewPng());
  const modeFile = path.join(T, 'normaliser-mode.json');
  fs.writeFileSync(modeFile, JSON.stringify({ glb, prev }));
  const standIn = path.join(T, 'normaliser.mjs');
  fs.writeFileSync(standIn, [
    "import fs from 'node:fs';",
    `const m = JSON.parse(fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8'));`,
    "const a = process.argv.slice(process.argv.indexOf('--') + 1); const out = a[a.indexOf('--out') + 1]; const stem = out.replace(/\\.glb$/, '');",
    "fs.copyFileSync(m.glb, out);",
    "for (const v of ['front', '34', 'top']) fs.copyFileSync(m.prev, `${stem}.preview-${v}.png`);",
    "fs.writeFileSync(`${stem}.sanitize.json`, JSON.stringify({ standIn: true }));",
  ].join('\n'));
  w('studio/asset-review.json', JSON.stringify({ ...(rj('studio/asset-review.json') || {}), blender: `node ${standIn}`, maxRounds: 5 }));
  w('studio/art/specs/crate.asset-spec.json', JSON.stringify(cubeSpec('crate'), null, 2));
  const made = node(`harness/assets.mjs make crate --from ${glb} --licence "own work" --by art-a --json`);
  let mj = null;
  try { mj = JSON.parse(text(made).trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { /* below */ }
  const staged = (rj('studio/art/designs.json')?.designs || []).find((d) => d.id === mj?.design)?.file || '';
  const stem = staged.replace(/\.glb$/, '');
  const beside = ['.preview-front.png', '.preview-34.png', '.preview-top.png', '.asset-spec.json', '.sanitize.json'];
  const pendingBefore = (rj('studio/assets/manifest.json')?.assets || []).filter((a) => a.file === staged && a.pending);

  // e16: the factory's review request is made, but no "not done" event is written for the pseudo-task `asset-make:crate`.
  const all = evs();
  report('3.60 (e16): `asset make` files the review (an event and a task) and writes no task.not_done event on its pseudo-task',
    made.status === 0 && mj?.step === 'done' && all.some((e) => e.type === 'asset.review_requested' && e.task === 'asset-make:crate')
    && !all.some((e) => e.type === 'task.not_done' && /^asset-make:/.test(String(e.task))), JSON.stringify({ mj, made: text(made).slice(-400), types: all.map((e) => `${e.type}:${e.task}`) }));

  // e15: approving it moves the model (LODs inside), previews, spec and normaliser report, and the pending ledger row becomes the approved one.
  const ap = node(`harness/art.mjs approve ${mj?.design || 'D-001'} --by hatch`);
  const approved = staged.replace('assets/staging/', 'assets/approved/');
  const there = [approved.replace(/\.glb$/, '.glb'), ...beside.map((s) => approved.replace(/\.glb$/, s))].map((f) => fs.existsSync(path.join(dir, f)));
  const gone = [staged, ...beside.map((s) => stem + s)].map((f) => !fs.existsSync(path.join(dir, f)));
  const rows = rj('studio/assets/manifest.json')?.assets || [];
  const lods = fs.existsSync(path.join(dir, approved)) && /crate_LOD1/.test(fs.readFileSync(path.join(dir, approved)).toString('latin1'));
  const row = rows.find((a) => a.file === approved);
  report('3.60 (e15): `art approve` on a factory-made asset moves the model (LOD meshes inside), its previews, spec and normaliser report into approved/, and the approved row replaces the pending one',
    ap.status === 0 && pendingBefore.length === 1 && there.every(Boolean) && gone.every(Boolean) && lods && row && !row.pending
    && !rows.some((a) => a.file === staged) && rows.filter((a) => a.file === approved).length === 1,
    JSON.stringify({ ap: text(ap).slice(-400), staged, there, gone, lods, pendingBefore: pendingBefore.length, row: row && { id: row.id, pending: row.pending }, files: rows.map((a) => a.file) }));
}
