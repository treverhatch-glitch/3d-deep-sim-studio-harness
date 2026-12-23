/**
 * harness/steam-preflight.mjs — what still stands between a packed store release and a Steam review: this studio's checklist.
 *   steamPreflight({ root, project, packageDir, now }) -> { ok, rows: [{ id, status, what, fix }], disclosure }
 *   storeCheck({ root, project, stage, deps })         -> problems; writes steam/PREFLIGHT.md and steam/AI-DISCLOSURE.md
 * status: ok; todo (work only a person can do: it never fails a package); fail. ok: no row is fail.
 * A fail row refuses the package once release.steam says something about the store page (cloud, achievements,
 * gameplayCapture or liveAi). With appId and depotId alone only the AI disclosure can refuse it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { aiDisclosure, codeOf, shippedCode } from './ai-disclosure.mjs';
import { idProblem } from './config-schemas/release.mjs';
import { liveCs } from './cs-strip.mjs';
import { readJson } from './fsafe.mjs';
import { sha256Hex } from './helpers.mjs';
import { parseImageSize } from './image-size.mjs';
import { decodePng } from './png.mjs';
import { projectDirOf } from './pipelines/lane-hardware/lifecycle.mjs';
import { projectFiles } from './pipelines/unity-validation/adapters/unity-docs.mjs';
import { loadShotList } from './unity-capture.mjs';

const STORE_KEYS = ['cloud', 'achievements', 'gameplayCapture', 'liveAi'];
const MIN_SHOTS = 5;
const CAPTURE_DAYS = 90;
const row = (id, status, what, fix = '') => ({ id, status, what, fix });
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The C# a build takes along, without what can never run. */
const runningCode = (project) => shippedCode(project).map((c) => ({ file: c.file, code: liveCs(c.code) }));

// ---------- cloud save ----------

/** The arguments of each call that starts at `from`, split at its own commas. */
function argsAt(code, from) {
  const out = [''];
  let depth = 0;
  for (const t of code.slice(from).match(/\$?"(?:[^"\\\n]|\\.)*"|[\s\S]/g) || []) {
    if (t === '(' || t === '[') depth += 1;
    if (t === ')' || t === ']') { if (!depth) break; depth -= 1; }
    if (t === ',' && !depth) out.push('');
    else out[out.length - 1] += t;
  }
  return out.map((a) => a.trim());
}

/** One argument of Path.Combine as a name or a pattern with *, or null when the text does not say. */
function segment(arg, consts) {
  if (consts.has(arg)) return consts.get(arg);
  const whole = /^"([^"\\]*)"$/.exec(arg);
  if (whole) return whole[1];
  const filled = /^\$"([^"\\]*)"$/.exec(arg);
  if (filled) return filled[1].replace(/\{[^}]*\}/g, '*');
  const tail = /\+\s*(?:"([^"\\]*)"|([\w.]+))$/.exec(arg);
  const end = tail && (tail[1] ?? consts.get(tail[2]));
  return end ? `*${end}` : null;
}

const SLOTS_OF = new RegExp(String.raw`\bnew\s+StudioSaveSlots\s*\(\s*`
  + String.raw`(Path\.Combine\s*\(\s*(?=(?:UnityEngine\.)?Application\.persistentDataPath\b))?`, 'g');
/**
 * The files the game's saves are, under Application.persistentDataPath, from the code that hands StudioSaveFile or StudioSaveSlots one:
 * { files: ["folder/*.ext"], unread: [file] }. The backup's ending is the one StudioSaveFile itself adds.
 */
export function savedFiles(project) {
  const code = runningCode(project);
  const own = code.find((c) => /\bclass\s+StudioSaveFile\b/.test(c.code));
  const backup = own && /\bBackupOf\s*\([^)]*\)\s*=>\s*\w+\s*\+\s*"([^"]+)"/.exec(own.code)?.[1];
  const consts = new Map(code.flatMap((c) => [...c.code.matchAll(/\bconst\s+string\s+(\w+)\s*=\s*"([^"\\]*)"/g)])
    .map((m) => [m[1], m[2]]));
  const files = new Set();
  const unread = [];
  // The template's slots: every file is <the folder it is given>/<slot><ending>.
  const slots = code.find((c) => /\bclass\s+StudioSaveSlots\b/.test(c.code));
  const ending = slots && /\bPath\.Combine\s*\(\s*folder\s*,\s*\w+\s*\+\s*"(\.\w+)"/.exec(slots.code)?.[1];
  for (const c of slots ? code : []) {
    for (const m of c.code.matchAll(SLOTS_OF)) {
      const parts = m[1] ? argsAt(c.code, m.index + m[0].length).slice(1).map((a) => segment(a, consts)) : [null];
      if (!ending || !parts.length || parts.includes(null)) unread.push(ending ? c.file : slots.file);
      else files.add(`${parts.join('/')}/*${ending}`);
    }
  }
  for (const c of code.filter((x) => x !== own && x !== slots && /\bStudioSaveFile\s*\./.test(x.code))) {
    const calls = [...c.code.matchAll(/\bPath\.Combine\s*\(\s*(?=(?:UnityEngine\.)?Application\.persistentDataPath\b)/g)];
    const before = files.size;
    for (const m of calls) {
      const parts = argsAt(c.code, m.index + m[0].length).slice(1).map((a) => segment(a, consts));
      if (!parts.length || parts.includes(null) || !/\.\w+$/.test(parts.at(-1))) unread.push(c.file);
      else if (!/settings/i.test(parts.at(-1))) files.add(parts.join('/')); // one PC's screen and volume stay on that PC
    }
    if (!calls.length && files.size === before) unread.push(c.file);
  }
  const all = [...files].flatMap((f) => (backup ? [f, `${f}${backup}`] : [f]));
  return { files: all.sort(), unread: [...new Set(unread)] };
}

/** Does a pattern such as saves/*.json take in a file the game writes? A * stays inside one folder or file name. */
function covers(pattern, file) {
  const re = new RegExp(`^${pattern.split('*').map(escaped).join('[^/]*')}$`, 'i');
  return re.test(file.replaceAll('*', 'slot'));
}

function cloudRow({ steam, project }) {
  const id = 'cloud-save';
  const { files, unread } = savedFiles(project);
  const how = `release.steam.cloud = { "quotaMb": 16, "paths": ${JSON.stringify(files.length ? files : ['<folder>/<pattern>'])} }`;
  if (unread.length || !files.length) {
    return row(id, 'fail', unread.length ? `the save path in ${unread.join(', ')} cannot be read from its text`
      : 'no code that hands StudioSaveFile or StudioSaveSlots a path under Application.persistentDataPath was found',
    'write it as Path.Combine(Application.persistentDataPath, "<folder>", name + ".json"), with words or const strings');
  }
  const cloud = steam?.cloud;
  if (!(cloud?.quotaMb > 0)) return row(id, 'fail', 'no cloud quota is set', how);
  const lost = files.filter((f) => !(cloud.paths || []).some((p) => covers(p, f)));
  if (lost.length) return row(id, 'fail', `the cloud paths leave out ${lost.join(', ')}, which the game writes`, how);
  return row(id, 'ok', `${cloud.quotaMb} MB covers ${files.join(', ')}. A person enters the same quota and paths in Steamworks`);
}

// ---------- the project's tests and achievements ----------

const SAVES = /\.Save\w*\s*\(|\b\w*(?:Sim|Game|State)Save\w*\.Write\s*\(/;
const LOADS = /\.Load\w*\s*\(|\b\w*(?:Sim|Game|State)Save\w*\.Read\s*\(/;

function roundTripRow({ project }) {
  const found = (project ? projectFiles(project, ['.cs']) : []).filter((f) => /(^|\/)Tests?\//.test(f)).find((f) => {
    const code = liveCs(codeOf(path.join(project, f)));
    return /\[\s*(?:Unity)?Test\b/.test(code) && SAVES.test(code) && LOADS.test(code);
  });
  return found ? row('save-round-trip', 'ok', `${found} saves and loads (read as text: run the tests to see it pass)`)
    : row('save-round-trip', 'fail', 'no test saves the game and loads it again',
      'add Assets/Tests/PlayMode/SaveRoundTripTests.cs, as the template has');
}

/** The calls that give a player an achievement: whole names, so UnlockedDoor( or TryUnlockSlot( is none. */
const GIVES = ['SetAchievement', 'UnlockAchievement', 'AwardAchievement', 'GrantAchievement', 'Achievement', 'Unlock'];
const UNLOCK = String.raw`\b(?:${GIVES.join('|')})\s*\([^;{}]*`;

function unlocked(id, code) {
  const text = `"${escaped(id)}"`;
  const names = code.flatMap((c) => [...c.code.matchAll(new RegExp(String.raw`\b(\w+)\s*=\s*${text}`, 'g'))].map((m) => m[1]));
  const any = [text, ...names.map((n) => String.raw`\b${n}\b`)].join('|');
  return code.some((c) => new RegExp(`${UNLOCK}(?:${any})`).test(c.code));
}

function achievementRow({ steam, project }) {
  const id = 'achievements';
  const ids = steam?.achievements || [];
  const fix = 'list their ids in release.steam.achievements and call Unlock("<id>") where the player earns each one';
  if (!ids.length) return row(id, 'fail', 'no achievement is listed', fix);
  const code = runningCode(project);
  const twice = [...new Set(ids.filter((x, i) => ids.indexOf(x) !== i))];
  const never = [...new Set(ids)].filter((x) => !unlocked(x, code));
  const why = [twice.length && `listed twice: ${twice.join(', ')}`, never.length && `never unlocked in Assets: ${never.join(', ')}`]
    .filter(Boolean);
  return why.length ? row(id, 'fail', why.join('; '), fix)
    : row(id, 'ok', `${ids.length} unlocked in the code. A person creates the same ids in Steamworks`);
}

// ---------- pictures, capture, art, disclosure, review ----------

/** What a picture shows: a hash of its pixels, and whether it is one colour all but a hundredth. { sha, blank } */
function pixelsOf(file) {
  const { rgba } = decodePng(fs.readFileSync(file));
  const counts = [0, 1, 2].map(() => new Uint32Array(256));
  for (let i = 0; i < rgba.length; i += 4) for (let c = 0; c < 3; c += 1) counts[c][rgba[i + c]] += 1;
  const half = rgba.length / 8;
  const median = counts.map((h) => { let v = 0; for (let n = h[0]; n < half; n += h[v]) v += 1; return v; });
  let other = 0;
  for (let i = 0; i < rgba.length; i += 4) if (median.some((m, c) => Math.abs(rgba[i + c] - m) > 8)) other += 1;
  return { sha: sha256Hex(rgba), blank: other < rgba.length / 400 };
}

function screenshotRow({ root, packageDir }) {
  const id = 'screenshots';
  const dir = path.join(packageDir, 'screenshots');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png')).sort() : [];
  const list = loadShotList(root);
  const withUi = new Set((list.ok ? list.shots : []).filter((s) => s.ui === true).map((s) => `${s.preset}.png`));
  const why = names.length < MIN_SHOTS ? [`${names.length} pictures, ${MIN_SHOTS} are wanted`] : [];
  const seen = new Map();
  for (const n of names) {
    const file = path.join(dir, n);
    const size = parseImageSize(fs.readFileSync(file));
    if (!size || size.w < 1920 || size.h < 1080 || size.w * 9 !== size.h * 16) {
      why.push(`${n} is ${size ? `${size.w}x${size.h}` : 'no picture'}, not 16:9 of 1920x1080 or more`);
    }
    if (size) {
      try {
        const { sha, blank } = pixelsOf(file);
        if (blank) why.push(`${n} is blank: nearly every pixel is one colour`);
        if (seen.has(sha)) why.push(`${n} is the same picture as ${seen.get(sha)}`);
        seen.set(sha, n);
      } catch (e) { why.push(`${n} cannot be read: ${e.message}`); }
    }
    if (withUi.has(n)) why.push(`${n} is a shot with the interface on`);
  }
  return why.length ? row(id, 'fail', why.join('; '), 'give studio/world/visual-presets.json five or more different views'
    + ' with "ui": false, keep release.shotSize at [1920, 1080] or a larger 16:9, and pack again')
    : row(id, 'ok', `${names.length} different pictures. A person looks at them: no development panel or cursor may show`);
}

function captureRow({ root, steam, now }) {
  const id = 'gameplay-capture';
  const fix = 'a person installs the build through Steam, records play with Steam\'s recorder, then sets release.steam'
    + '.gameplayCapture = { "file": "<path>" or "link": "<https address>", "date": "YYYY-MM-DD" }';
  const c = steam?.gameplayCapture;
  if (!c) return row(id, 'todo', 'no recording of play through Steam is named', fix);
  const days = Math.floor((now - Date.parse(`${c.date}T00:00:00Z`)) / 86400000);
  if (!(days >= -1)) return row(id, 'todo', `its date ${c.date} is no day up to today`, fix);
  if (days >= CAPTURE_DAYS) return row(id, 'todo', `the recording of ${c.date} is ${days} days old`, fix);
  if (c.file && !fs.existsSync(path.resolve(root, c.file))) return row(id, 'todo', `${c.file} is not there`, fix);
  return row(id, 'ok', `${c.file || c.link}, recorded ${c.date}`);
}

function disclosureRow(d) {
  const id = 'ai-disclosure';
  if (d.problems.length) {
    return row(id, 'fail', d.problems.join('; '), 'record the terms (npm run asset -- add) or set release.steam.liveAi');
  }
  return row(id, 'ok', 'written from the asset record to AI-DISCLOSURE.md. A person adds what no record holds (such as words'
    + ' an agent wrote into the code) and pastes it into the content survey');
}

export function steamPreflight({ root, project = projectDirOf(root), packageDir, now = Date.now() }) {
  const steam = readJson(path.join(root, 'studio', 'game.json'), null)?.release?.steam;
  const at = { root, project, packageDir, steam, now };
  const disclosure = aiDisclosure({ root, project });
  const rows = [cloudRow(at), roundTripRow(at), achievementRow(at), screenshotRow(at), captureRow(at),
    row('store-art', 'todo', 'capsule and library pictures are a designer\'s work: the packager makes screenshots only',
      'a person makes them in the sizes Steamworks asks for and uploads them to the store page'),
    disclosureRow(disclosure),
    row('build-review', 'todo', 'only a person can send the build to review', 'upload with the Steam command of manifest.json,'
      + ' set the build live on a branch in Steamworks, install and play it through Steam, then press the button that'
      + ' submits the build for review')];
  const ids = idProblem(steam);
  if (ids) rows.unshift(row('app-ids', 'fail', ids, 'set release.steam.appId and depotId to the numbers Steamworks shows'));
  return { ok: rows.every((r) => r.status !== 'fail'), rows, disclosure };
}

const checklist = (rows) => ['# Store preflight', '', 'This studio\'s checklist. It is not Steam\'s own list of rules.', '',
  ...rows.map((r) => `- [${r.status === 'ok' ? 'x' : ' '}] **${r.id}** (${r.status}): ${r.what}${r.fix ? `\n  - ${r.fix}` : ''}`), '']
  .join('\n');

/** For the packager, on the package before it is moved into place: the two files, and what refuses it. */
export function storeCheck({ root, project, stage, deps = {} }) {
  const r = steamPreflight({ root, project, packageDir: stage, now: deps.now ?? Date.now() });
  const steam = readJson(path.join(root, 'studio', 'game.json'), null)?.release?.steam || {};
  const declared = STORE_KEYS.some((k) => steam[k] !== undefined);
  fs.mkdirSync(path.join(stage, 'steam'), { recursive: true });
  fs.writeFileSync(path.join(stage, 'steam', 'PREFLIGHT.md'), checklist(r.rows));
  fs.writeFileSync(path.join(stage, 'steam', 'AI-DISCLOSURE.md'), `${r.disclosure.text}\n`);
  return r.rows.filter((x) => x.status === 'fail' && (declared || x.id === 'ai-disclosure' || x.id === 'app-ids'))
    .map((x) => `steam preflight: ${x.id}: ${x.what}. ${x.fix}`);
}
