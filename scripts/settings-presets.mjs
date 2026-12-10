/**
 * scripts/settings-presets.mjs — named bundles of panel settings (3.80 e):
 * `npm run settings -- preset [<name>] [--apply --by <who>]`.
 * The data is scripts/settings-presets.json: { "<preset>": { about, set: { "<NAME>": { value, why } } } }. A preset names only plain
 * panel settings, never one at its default, never a key, a path or a model. Names are written to the .env like `settings set` shows them;
 * an apply makes one backup, changes only those lines, emits one `settings.preset` event with names (never values) and says to reload.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readTiers, panelRows } from './settings-tiers.mjs';
import { emitEvent } from '../harness/event.mjs';

const TIERS = 'scripts/settings-tiers.json';
export const PRESETS_FILE = 'scripts/settings-presets.json';
const SECRETISH = /KEY|TOKEN|SECRET|PASSWORD|WEBHOOK|MODEL|_DIR$|_CMD$|PATH|BUDGET|CAP$|^STUDIO_UNITY$/;
const OFF_WORD = /^(off|0|false|no|shadow|loose)$/;
// Switches with levels, each [the usual level, the one stricter level the code accepts]. Only these may carry a preset value when they
// are not plain panel rows; for all of them a higher level is stricter, so moving down one of these needs --yes.
// Predicates: agent-env.mjs agentClean, queue-compile.mjs proveMode, helpers.mjs modeOf (reachability.mjs, godot-version.mjs),
// anchors.mjs anchorCheckRows, test-weakening.mjs goldenReasonProblem.
const LEVELS = {
  STUDIO_AGENT_CLEAN: ['on', 'strict'], STUDIO_PROVE_TEST: ['report', 'block'], STUDIO_REACHABILITY: ['warn', 'fail'],
  STUDIO_GODOT_PIN: ['warn', 'fail'], STUDIO_ANCHORS: ['warn', 'fail'], STUDIO_GOLDEN_REASON: ['auto', 'strict'],
};
const levelOf = (name, v) => {
  const w = String(v ?? '').trim().toLowerCase();
  return OFF_WORD.test(w) ? 0 : w === LEVELS[name][1] ? 2 : 1;
};

/** The presets file's presets (a path in `file` for a test), or {} when it is missing or broken. */
export function readPresets(root, file) {
  try {
    const j = JSON.parse(fs.readFileSync(file || path.join(root, PRESETS_FILE), 'utf8'));
    const out = {};
    for (const [n, p] of Object.entries(j || {})) {
      out[n] = { about: String(p?.about || ''), set: p?.set && typeof p.set === 'object' ? p.set : {} };
    }
    return out;
  } catch { return {}; }
}

/** The lines the settings check prints for a bad presets file (empty when it is fine). */
export function presetProblems(root, file) {
  const tiers = readTiers(root);
  const presets = readPresets(root, file);
  const rows = new Map();
  for (const g of tiers?.panel || []) for (const [n, v] of Object.entries(g.rows || {})) rows.set(n, v);
  const out = [];
  const fail = (m) => out.push(`[settings] FAIL ${m}`);
  if (!Object.keys(presets).length) fail(`${PRESETS_FILE}: no presets (missing, broken or empty).`);
  for (const [p, def] of Object.entries(presets)) {
    if (!Object.keys(def.set).length) fail(`preset ${p} sets nothing: a bundle that does nothing is not shipped.`);
    if (!def.about) fail(`preset ${p}: no "about" line in ${PRESETS_FILE}.`);
    for (const [n, s] of Object.entries(def.set)) {
      const row = rows.get(n);
      const value = String(s?.value ?? '');
      const hatch = n in (tiers?.hatch || {});
      const lv = LEVELS[n];
      if (!row && !(hatch && lv)) fail(`preset ${p} names ${n}: not on the panel (${TIERS}), nor a hatch switch with a stricter level.`);
      else if (n.includes('<') || n.endsWith('_')) fail(`preset ${p} names ${n}: a preset names one plain setting, not a family.`);
      else if (SECRETISH.test(n)) fail(`preset ${p} names ${n}: a preset never sets a key, a path, a money cap or a model.`);
      else if (hatch && OFF_WORD.test(value.toLowerCase())) fail(`preset ${p} sets ${n} to ${value}: a preset never turns a switch off.`);
      else if (value === String(row?.[0]) || (lv && value === lv[0])) fail(`preset ${p} sets ${n} to its default (${value}): leave out.`);
      else if (!/^[A-Za-z0-9._:-]{1,40}$/.test(value)) fail(`preset ${p}: the value of ${n} is not a plain word or number.`);
      else if (lv && value !== lv[1]) fail(`preset ${p}: ${n} is ${value}, not the stricter level its code accepts (${lv[1]}).`);
      else if (Array.isArray(row?.[2]) && !row[2].map(String).includes(value)) {
        fail(`preset ${p}: ${n} is not one of ${row[2].join(', ')} (the values ${TIERS} lists for it).`);
      }
      if (!s?.why) fail(`preset ${p}: ${n} has no "why".`);
    }
  }
  return out;
}

/** Rows for one preset: [{ name, now, to, why, less }]. now: the value where `settings` shows values, else "set" or "not set". */
export function presetRows(ctx, preset, shownValue) {
  return Object.entries(preset.set).map(([name, s]) => {
    const cur = ctx.env[name];
    const shown = cur === undefined ? null : shownValue(name, cur);
    const now = cur === undefined ? 'not set' : shown === null ? 'set' : shown;
    const less = cur !== undefined && name in LEVELS && levelOf(name, cur) > levelOf(name, s.value);
    const same = cur !== undefined && String(cur).trim() === String(s.value);
    return { name, now, to: String(s.value), why: String(s.why || ''), same, less };
  });
}

/** Writes name=value lines into `file`: a name already there changes in place, a new one goes at the end; one backup first. */
export function writeEnvLines(file, changes, { now = Date.now() } = {}) {
  const had = fs.existsSync(file);
  const text = had ? fs.readFileSync(file, 'utf8') : '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let backup = null;
  if (had) { backup = `${file}.bak-${now}`; fs.copyFileSync(file, backup); }
  const lines = text.split(/(?<=\n)/).filter((l) => l !== '');
  const left = new Map(Object.entries(changes));
  const done = new Set();
  const next = lines.map((l) => {
    const m = l.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!m || !left.has(m[1])) return l;
    done.add(m[1]);
    return `${m[1]}=${left.get(m[1])}${/\r?\n$/.test(l) ? l.match(/\r?\n$/)[0] : ''}`;
  });
  if (next.length && !/\n$/.test(next[next.length - 1]) && done.size < left.size) next[next.length - 1] += eol;
  for (const [n, v] of left) if (!done.has(n)) next.push(`${n}=${v}${eol}`);
  fs.writeFileSync(file, next.join(''));
  return { backup };
}

const flag = (a, name) => { const i = a.indexOf(name); return i >= 0 ? a[i + 1] : undefined; };
const pad = (s, n) => String(s).padEnd(n);

/** `settings preset ...`: prints and returns the exit code. words = the non-flag words after "preset"; a = every argument. */
export function presetCli(ctx, words, a, shownValue) {
  const presets = readPresets(ctx.root, flag(a, '--presets'));
  const json = a.includes('--json');
  const say = (o, text) => console.log(json ? JSON.stringify(o) : text);
  const name = words[0];
  if (!name) {
    say({ presets: Object.entries(presets).map(([n, p]) => ({ name: n, about: p.about, names: Object.keys(p.set).length })) },
      ['Presets (npm run settings -- preset <name> shows what one would change; add --apply --by <who> to write it):',
        ...Object.entries(presets).map(([n, p]) => `  ${pad(n, 12)} ${p.about}`)].join('\n'));
    return 0;
  }
  const preset = presets[name];
  if (!preset) { console.error(`[settings] no preset ${name}; the presets are ${Object.keys(presets).join(', ')}`); return 1; }
  const rows = presetRows(ctx, preset, shownValue);
  const todo = rows.filter((r) => !r.same);
  if (!a.includes('--apply')) {
    const table = rows.length ? [`  ${pad('NAME', 28)} ${pad('NOW', 14)} ${pad('PRESET', 12)} WHY`,
      ...rows.map((r) => `  ${pad(r.name, 28)} ${pad(r.now, 14)} ${pad(r.to, 12)} ${r.why}`)] : ['  This preset sets nothing.'];
    say({ preset: name, about: preset.about, rows }, [`${name}: ${preset.about}`, ...table].join('\n'));
    return 0;
  }
  const by = flag(a, '--by');
  if (!by) { console.error('[settings] --apply needs --by <who>'); return 1; }
  const less = todo.filter((r) => r.less);
  if (less.length && !a.includes('--yes')) {
    console.error(`[settings] ${name} would set ${less.map((r) => r.name).join(', ')} to a less strict value than this studio has.`
      + ' Nothing was changed; add --yes to apply it anyway.');
    return 1;
  }
  if (!todo.length) { say({ preset: name, changed: [] }, `${name}: nothing to change; this studio already has these values.`); return 0; }
  writeEnvLines(ctx.file, Object.fromEntries(todo.map((r) => [r.name, r.to])));
  const names = todo.map((r) => r.name);
  emitEvent({ type: 'settings.preset', agent: by, msg: `preset ${name} applied by ${by}: ${names.join(', ')}`, status: 'ok' });
  say({ preset: name, changed: names }, `${name}: set ${names.join(', ')} in ${ctx.file} (a backup beside it).\n`
    + 'A running studio reads them after: npm run studio:reload-env');
  return 0;
}

/** The "Presets" block docs/SETTINGS.md ends with: each preset and its about line. */
export function presetsBlock(root) {
  const lines = ['', '## Presets', '', 'Named bundles of the settings above. `npm run settings -- preset <name>` shows what one would',
    'change; `-- preset <name> --apply --by <who>` writes it to the `.env`, with a backup. The data: `scripts/settings-presets.json`.', ''];
  for (const [n, p] of Object.entries(readPresets(root))) lines.push(`- \`${n}\` (sets ${Object.keys(p.set).length}): ${p.about}`);
  return `${lines.join('\n')}\n`;
}
