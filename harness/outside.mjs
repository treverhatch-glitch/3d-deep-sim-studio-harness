/**
 * harness/outside.mjs — 3.10 (p): work done outside the harness, queued, tracked, checked and plugged in.
 * `task add "<title>" --kind outside --runner <name>` puts an item on the board (role `outside`): listed like any task, but
 * no session is started for it and it never rides a train (task-hold.mjs holdReason). The overseer claims it and says which
 * runner does it (a 3D tool, a cloud agent, a person); the harness starts nothing, calls no model and spends nothing.
 * State: .studio/outside/<ID>.json. A delivery is copied (never run) into .studio/inbox/<ID>/files/ with manifest.json
 * (sizes, sha256); the studio's checks (studio/game.json outside.kinds.<kind>.checks) run on it. The owner or the
 * owner's stand-in approves; then the kind's `integrate` template files the integration task(s). Docs: docs/OUTSIDE-WORK.md.
 *   npm run task -- outside list | show <ID> | claim <ID> --by <you> --runner <name> | beat <ID> [--note] |
 *     deliver <ID> --from <dir> [--uses T-a,T-b] [--notes <file>] | approve <ID> --by <name> [--despite "…"] | reject <ID> --by <name> --why "…"
 *     | integrate --kind <kind> [--max N] --by <you> | report [--kind <kind>]
 * 3.20 (a): a kind with `stage: true` stages an approved delivery (.studio/outside/staged/<kind>.jsonl); integrate files one
 * task for what waits, after the kind's previous one; that task's close marks its files in game (task.mjs afterClose).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { boardRoot, emitEvent, actor } from './event.mjs';
import { readJson, writeAtomic, withFileLock } from './fsafe.mjs';

export const OUTSIDE_ROLE = 'outside';
export const OUTSIDE_HOLD = 'it is outside work: the harness starts no session for it and no train takes it; its runner delivers it (npm run task -- outside list)';
const MIN = 60000;
const STATES = ['checks red', 'waiting approval', 'delivered', 'rejected', 'claimed', 'queued', 'approved', 'plugged in', 'staged'];
const DONE = ['approved', 'plugged in', 'staged'];
const NOTES = ['notes.md', 'NOTES.md', 'README.md'];
const stateDir = (root) => path.join(root, '.studio', 'outside');
const itemFile = (root, id) => path.join(stateDir(root), `${id}.json`);
const inboxOf = (root, id) => path.join(root, '.studio', 'inbox', id);
const fwd = (p) => String(p).split(path.sep).join('/');
const cut = (s, n = 90) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ago = (ms) => { const m = Math.max(0, Math.round(ms / MIN)); return m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };
const ev = (type, item, msg, extra = {}) => { try { emitEvent({ type: `outside.${type}`, agent: extra.agent || actor(), task: item.id, msg: msg.slice(0, 600), ...(extra.to ? { to: extra.to } : {}), status: extra.status || 'ok', meta: { runner: item.runner || null, kind: item.kind, ...(extra.meta || {}) } }); } catch { /* the item's own record stands */ } };

/** The studio's settings: { staleMin, kinds }. Nothing set: staleMin 60, no kinds. */
function outsideConfig(root = boardRoot()) {
  const o = readJson(path.join(root, 'studio', 'game.json'), {})?.outside || {};
  return { staleMin: Number(o.staleMin) > 0 ? Number(o.staleMin) : 60, kinds: o.kinds && typeof o.kinds === 'object' ? o.kinds : {} };
}

const readItem = (root, id) => (/^[A-Z]+-\d+$/.test(String(id || '')) ? readJson(itemFile(root, id), null) : null);
function updateItem(root, id, fn) {
  return withFileLock(`outside-${id}`, () => {
    const it = readItem(root, id);
    if (!it) return null;
    const next = fn(it) || it;
    writeAtomic(itemFile(root, id), `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }, { dir: path.join(root, '.studio', 'locks') });
}
/** Every outside item on file, oldest first. */
function listItems(root = boardRoot()) {
  let names = [];
  try { names = fs.readdirSync(stateDir(root)).filter((n) => /^[A-Z]+-\d+\.json$/.test(n)); } catch { return []; }
  return names.map((n) => readItem(root, n.slice(0, -5))).filter(Boolean).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** Who may route outside work (add, claim, beat, deliver): anyone but a launched worker session or a worker's name. */
async function routeRefusal(by, env = process.env) {
  const { DECIDER_ROLES, WORKER_NAME } = await import('./permission.mjs');
  if (!String(by || '').trim()) return 'Say who you are: --by <name>.';
  const role = String(env.STUDIO_ROLE || '').trim();
  if (role && !DECIDER_ROLES.test(role)) return `Refused: a launched ${role} session does not route outside work; the overseer, a Producer or Director session or a person does.`;
  const w = [env.STUDIO_LOCK_OWNER, by].map((x) => String(x || '').trim()).find((n) => n && WORKER_NAME.test(n));
  return w ? `Refused: ${w} is a worker agent; workers do not route outside work.` : '';
}

/** `task add "<title>" --kind outside --runner <name> [--out <dir>] [--manifest <kind>] [--for <task or feature>]`. */
export async function addOutsideCli(flags, title, { addTask }) {
  const root = boardRoot();
  const runner = typeof flags.runner === 'string' ? flags.runner.trim() : '';
  if (!title || !runner) { console.error('Usage: npm run task -- add "<title>" --kind outside --runner <name> [--out <dir>] [--manifest <kind>] [--for <task or feature>] [--priority P1]'); return 1; }
  const by = typeof flags.agent === 'string' ? flags.agent : typeof flags.by === 'string' ? flags.by : actor();
  const no = await routeRefusal(by);
  if (no) { console.error(`Not queued. ${no}`); return 1; }
  const item = { kind: typeof flags.manifest === 'string' && flags.manifest.trim() ? flags.manifest.trim() : 'files', runner, out: typeof flags.out === 'string' ? path.resolve(flags.out) : null, for: typeof flags.for === 'string' ? flags.for.trim() : null };
  const r = addTask({ title, role: OUTSIDE_ROLE, priority: flags.priority || 'P1', agent: by, meta: { infra: true, outside: item } });
  if (r.error) { console.error(`Not queued. ${r.message}`); return 1; }
  if (r.proposed) { console.log(`Proposed ${r.id} (not on the live queue yet): ${r.message}`); return 0; }
  if (!r.duplicate) {
    const rec = { id: r.id, title: r.title, priority: r.priority, ...item, by, at: new Date().toISOString(), state: 'queued', claim: null, beat: null, silent: null, deliveries: [], approvals: [], plugged: [] };
    fs.mkdirSync(stateDir(root), { recursive: true });
    writeAtomic(itemFile(root, r.id), `${JSON.stringify(rec, null, 2)}\n`);
    ev('added', rec, `${r.id} is outside work for ${runner}: ${r.title}. Nothing is started; claim it: npm run task -- outside claim ${r.id} --by <you> --runner ${runner}`, { agent: by });
  }
  console.log(`${r.duplicate ? 'Already queued' : 'Queued'} ${r.id} as outside work (runner ${runner}${item.out ? `, output ${item.out}` : ''}): no session is started for it. Next: npm run task -- outside claim ${r.id} --by <you> --runner ${runner}`);
  return 0;
}

/** The newest change time in a folder, two levels deep (an --out folder's change counts as a beat). 0 when unreadable. */
function newestIn(dir, depth = 2) {
  let t = 0;
  try { t = fs.statSync(dir).mtimeMs; } catch { return 0; }
  if (depth <= 0) return t;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 500); } catch { return t; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) t = Math.max(t, newestIn(p, depth - 1));
    else { try { t = Math.max(t, fs.lstatSync(p).mtimeMs); } catch { /* gone meanwhile */ } }
  }
  return t;
}

/**
 * The supervisor's timed pass: a claimed item whose last beat (or --out folder change) is older than outside.staleMin
 * gets one notice to its claimer and one line in the ledger; nothing is handed back or cancelled. A new beat clears it.
 */
export function outsidePass({ root = boardRoot(), now = Date.now(), notice = null, tm = null } = {}) {
  const cfg = outsideConfig(root);
  const actions = tm ? autoIntegrate(root, tm, now).map((f) => `filed ${f.id} (integrate.auto): ${f.title}`) : [];
  for (const it of listItems(root).filter((x) => x.state === 'claimed' && x.claim)) {
    const out = it.out ? newestIn(it.out) : 0;
    const last = Math.max(Date.parse(it.beat?.at) || 0, Date.parse(it.claim.at) || 0);
    if (out > last) { updateItem(root, it.id, (x) => ({ ...x, beat: { at: new Date(out).toISOString(), via: 'out folder', note: '' }, silent: null })); continue; }
    if (it.silent || now - last <= cfg.staleMin * MIN) continue;
    const text = `${it.id} (${it.runner}) has been silent ${ago(now - last)}: no beat${it.out ? ' and no change in its output folder' : ''} since ${new Date(last).toISOString().slice(11, 16)} UTC. Nothing was cancelled. Check the runner; then npm run task -- outside beat ${it.id} --note "…"`;
    updateItem(root, it.id, (x) => ({ ...x, silent: { since: new Date(last).toISOString(), at: new Date(now).toISOString() } }));
    ev('silent', it, text, { agent: 'outside', to: it.claim.by, status: 'warn', meta: { minutes: Math.round((now - last) / MIN) } });
    try { (notice || (() => {}))({ key: `outside.silent:${it.id}:${last}`, kind: 'outside', text, root }); } catch { /* the event stays */ }
    actions.push(text);
  }
  return { actions };
}

/** sha256 of a file, read in pieces (a model file may be large). */
function hashFile(f) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(f, 'r');
  try { const buf = Buffer.alloc(1 << 20); let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}
/** The files under dir: [{ rel, abs }] and the links skipped (a delivery's links are never followed). */
function walk(dir, rel = '', acc = { files: [], skipped: [] }) {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) acc.skipped.push(r);
    else if (e.isDirectory()) walk(dir, r, acc);
    else if (e.isFile()) acc.files.push({ rel: r, abs: path.join(dir, ...r.split('/')) });
  }
  return acc;
}
const inside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** The kind's checks, run on the inbox: [{ name, ok, code, ms, timedOut, log, tail }]. Nothing configured: []. */
async function runChecks(root, id, kind, cfg) {
  const list = Array.isArray(cfg.kinds[kind]?.checks) ? cfg.kinds[kind].checks.filter((c) => c && typeof c.run === 'string' && c.run.trim()) : [];
  if (!list.length) return [];
  const { runLimitedSync } = await import('./run-limited.mjs');
  const box = inboxOf(root, id);
  const env = { ...process.env };
  for (const k of ['STUDIO_REPORT_WEBHOOK', 'STUDIO_COMM_WEBHOOK']) delete env[k];
  const res = [];
  for (const [i, c] of list.entries()) {
    const name = String(c.name || `check-${i + 1}`).replace(/[^\w.-]/g, '_').slice(0, 60);
    const log = path.join(box, 'checks', `${name}.log`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const cmd = c.run.replaceAll('{inbox}', `"${path.join(box, 'files')}"`).replaceAll('{manifest}', `"${path.join(box, 'manifest.json')}"`);
    const t0 = Date.now();
    const fd = fs.openSync(log, 'w');
    let r;
    try { r = runLimitedSync(cmd, { timeoutMs: Math.round((Number(c.timeoutMin) > 0 ? Number(c.timeoutMin) : 10) * MIN), cwd: root, env, stdio: ['ignore', fd, fd] }); } finally { fs.closeSync(fd); }
    const timedOut = r.error?.code === 'ETIMEDOUT';
    let tail = '';
    try { tail = fs.readFileSync(log, 'utf8').trim().split('\n').slice(-8).join('\n'); } catch { /* no output */ }
    res.push({ name, ok: !timedOut && r.status === 0, code: r.status, ms: Date.now() - t0, timedOut, log: fwd(path.relative(root, log)), tail: tail.slice(-1500) });
  }
  return res;
}

/** What changed between two manifests, by file hash: one line. */
function changedWords(old, now) {
  const a = new Map((old?.files || []).map((f) => [f.path, f.sha256]));
  const b = new Map((now.files || []).map((f) => [f.path, f.sha256]));
  const ch = [...b].filter(([p, h]) => a.has(p) && a.get(p) !== h).map(([p, h]) => `${p} (${a.get(p).slice(0, 7)} → ${h.slice(0, 7)})`);
  const add = [...b.keys()].filter((p) => !a.has(p));
  const gone = [...a.keys()].filter((p) => !b.has(p));
  const parts = [ch.length && `changed ${ch.slice(0, 6).join(', ')}${ch.length > 6 ? ` and ${ch.length - 6} more` : ''}`, add.length && `added ${add.slice(0, 6).join(', ')}${add.length > 6 ? ` and ${add.length - 6} more` : ''}`, gone.length && `removed ${gone.slice(0, 6).join(', ')}`].filter(Boolean);
  return parts.length ? parts.join('; ') : 'no file changed';
}

/** `outside deliver <ID> --from <dir>`: copy, hash, write the manifest, run the kind's checks, tell who waits. */
async function deliver(root, it, flags, by, tm) {
  const from = typeof flags.from === 'string' ? path.resolve(flags.from) : '';
  let st = null;
  try { st = from ? fs.statSync(from) : null; } catch { st = null; }
  if (!st?.isDirectory()) { console.error(`Usage: npm run task -- outside deliver ${it.id} --from <folder> [--uses T-a,T-b] [--notes <file in it>]: ${from ? `${from} is not a folder` : 'no --from'}.`); return 1; }
  const box = inboxOf(root, it.id);
  if (inside(from, path.join(root, '.studio')) || inside(box, from)) { console.error(`Refused: --from must not be inside .studio/ or contain the inbox (${from}).`); return 1; }
  const found = walk(from);
  if (!found.files.length) { console.error(`Nothing to deliver: ${from} has no files${found.skipped.length ? ` (links are not followed: ${found.skipped.slice(0, 3).join(', ')})` : ''}.`); return 1; }
  const cfg = outsideConfig(root);
  const old = readJson(path.join(box, 'manifest.json'), null);
  const n = (it.deliveries || []).length + 1;
  if (old) {
    const k = old.n || n - 1;
    fs.renameSync(path.join(box, 'manifest.json'), path.join(box, `manifest.${k}.json`));
    try { fs.renameSync(path.join(box, 'checks.json'), path.join(box, `checks.${k}.json`)); } catch { /* no checks then */ }
  }
  fs.rmSync(path.join(box, 'files'), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
  fs.rmSync(path.join(box, 'checks'), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
  const files = [];
  for (const f of found.files) {
    const dest = path.join(box, 'files', ...f.rel.split('/'));
    if (!inside(dest, path.join(box, 'files'))) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(f.abs, dest);
    files.push({ path: f.rel, bytes: fs.statSync(dest).size, sha256: hashFile(dest) });
  }
  const notesRel = typeof flags.notes === 'string' ? fwd(flags.notes).replace(/^\.\//, '') : NOTES.find((x) => files.some((f) => f.path === x)) || null;
  const board = tm.parseNextQueue();
  const open = new Set([...board.inProgress, ...board.backlog].map((t) => t.id));
  const named = [...(typeof flags.uses === 'string' ? flags.uses.split(/[,\s]+/) : []), ...(/^[A-Z]+-\d+$/.test(it.for || '') ? [it.for] : [])].filter((x) => /^[A-Z]+-\d+$/.test(x));
  const uses = [...new Set(named)].filter((x) => open.has(x) && x !== it.id);
  const manifest = { item: it.id, kind: it.kind, runner: it.runner, n, deliveredBy: by, at: new Date().toISOString(), from, files, notes: notesRel && files.some((f) => f.path === notesRel) ? notesRel : null, uses, ...(found.skipped.length ? { skippedLinks: found.skipped } : {}) };
  writeAtomic(path.join(box, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const bytes = files.reduce((s, f) => s + f.bytes, 0);
  const prior = it.state;
  updateItem(root, it.id, (x) => ({ ...x, state: 'delivered', beat: { at: manifest.at, via: 'delivery', note: '' }, silent: null, deliveries: [...(x.deliveries || []), { n, by, at: manifest.at, from, files: files.length, bytes }] }));
  ev('delivered', it, `${it.id} delivered by ${by}: ${files.length} file(s), ${Math.round(bytes / 1024)} KB into .studio/inbox/${it.id}/files${old ? ` (re-delivery ${n}: ${changedWords(old, manifest)})` : ''}`, { agent: by, meta: { n, files: files.length, bytes } });
  console.log(`${it.id}: delivery ${n} copied into .studio/inbox/${it.id}/files (${files.length} file(s), hashed; manifest.json beside it)${found.skipped.length ? `; links not followed: ${found.skipped.slice(0, 5).join(', ')}` : ''}.`);
  const checks = await runChecks(root, it.id, it.kind, cfg);
  const red = checks.filter((c) => !c.ok);
  writeAtomic(path.join(box, 'checks.json'), `${JSON.stringify({ n, at: new Date().toISOString(), kind: it.kind, configured: checks.length > 0, checks }, null, 2)}\n`);
  const done = ['approved', 'plugged in'].includes(prior);
  const state = red.length ? 'checks red' : done ? prior : 'waiting approval';
  updateItem(root, it.id, (x) => ({ ...x, state }));
  if (!checks.length) console.log(`No checks: studio/game.json sets no outside.kinds.${it.kind}.checks.`);
  for (const c of checks) console.log(`  check ${c.name}: ${c.ok ? 'green' : c.timedOut ? 'timed out' : `red (exit ${c.code})`}${c.ok ? '' : `; log ${c.log}${c.tail ? `\n    ${c.tail.split('\n').slice(-3).join('\n    ')}` : ''}`}`);
  if (checks.length) ev('checked', it, `${it.id} delivery ${n}: ${checks.length - red.length} of ${checks.length} check(s) green${red.length ? `; red: ${red.map((c) => c.name).join(', ')}` : ''}`, { agent: 'outside', status: red.length ? 'warn' : 'ok', ...(red.length && it.claim?.by ? { to: it.claim.by } : {}), meta: { n, red: red.map((c) => c.name) } });
  if (red.length && it.claim?.by) { try { (await import('./comm-notice.mjs')).queueNotice({ key: `outside.checked:${it.id}:${n}`, kind: 'outside', text: `${it.id} (${it.runner}): delivery ${n} has red checks (${red.map((c) => c.name).join(', ')}). Fix and deliver again, or the owner approves with --despite.`, root }); } catch { /* the event stays */ } }
  if (old) {
    const words = `re-delivered (delivery ${n} of outside item ${it.id}): ${changedWords(old, manifest)}. Files: .studio/inbox/${it.id}/files`;
    const { addConductorNote } = await import('./conductor.mjs');
    for (const t of [...new Set([...uses, ...(it.plugged || [])])].filter((x) => open.has(x))) {
      const r = addConductorNote(t, words, { by, root });
      console.log(r.ok ? `  noted on ${t}: ${words}` : `  not noted on ${t}: ${r.why}`);
    }
  }
  console.log(red.length ? `State: checks red. ${it.claim?.by || 'The claimer'} is told; approval now needs --despite "<why>".` : done ? `State: ${prior} (kept).` : `State: waiting approval: npm run task -- outside approve ${it.id} --by <owner>`);
  return 0;
}

/** Fill a template's {id} {title} {runner} {kind} {for} {inbox}. */
const fill = (s, it) => String(s ?? '').replace(/\{(id|title|runner|kind|for|inbox)\}/g, (_, k) => (k === 'inbox' ? `.studio/inbox/${it.id}/files` : String(it[k] ?? '')));

/** On approval: file the kind's integration task(s), each with the notes and the inbox in its hand-off file. */
async function plugIn(root, it, by, cfg, tm) {
  const tpl = cfg.kinds[it.kind]?.integrate;
  const list = (Array.isArray(tpl) ? tpl : tpl ? [tpl] : []).filter((t) => t && typeof t === 'object');
  if (!list.length) return { filed: [], none: `nothing filed: studio/game.json sets no outside.kinds.${it.kind}.integrate. Add one (title, role, track, lane, after), or file the task by hand and point it at .studio/inbox/${it.id}/files` };
  const box = inboxOf(root, it.id);
  const man = readJson(path.join(box, 'manifest.json'), {}) || {};
  let notes = '';
  try { notes = man.notes ? fs.readFileSync(path.join(box, 'files', ...man.notes.split('/')), 'utf8').slice(0, 6000) : ''; } catch { notes = ''; }
  const filed = [];
  const failed = [];
  for (const t of list) {
    const after = (Array.isArray(t.after) ? t.after : t.after ? [t.after] : []).map((a) => fill(a, it)).filter((a) => /^[A-Z]+-\d+$/.test(a));
    const r = tm.addTask({ title: fill(t.title || 'Plug in {title} ({id})', it), role: t.role || 'builder', priority: t.priority || it.priority || 'P1', agent: by,
      meta: { promoted: true, outsideOf: it.id, ...(t.lane ? { lane: String(t.lane) } : {}), ...(t.track ? { track: String(t.track) } : {}), ...(after.length ? { after } : {}), ...(t.phase ? { phase: Number(t.phase) } : {}), ...(t.serves ? { serves: String(t.serves) } : {}), ...(t.type ? { type: String(t.type) } : {}) } });
    if (!r?.id || r.error || r.proposed) { failed.push(r?.message || 'not filed'); continue; }
    const hand = [`# Plugs in outside item ${it.id}`, '', `${it.title} (kind ${it.kind}, runner ${it.runner}), delivery ${man.n || '?'} by ${man.deliveredBy || '?'}, approved by ${by}.`,
      `The files: .studio/inbox/${it.id}/files (${path.join(box, 'files')}); the manifest with sizes and hashes: .studio/inbox/${it.id}/manifest.json.`,
      ...(man.files || []).slice(0, 30).map((f) => `- ${f.path} (${f.bytes} bytes, ${f.sha256.slice(0, 12)})`), ...((man.files || []).length > 30 ? [`- and ${man.files.length - 30} more`] : []),
      '', notes ? `## Notes from the delivery (${man.notes})\n\n${notes.trim()}` : 'The delivery had no notes file.', ''].join('\n');
    if (!r.duplicate) { fs.mkdirSync(tm.HANDOFF_DIR, { recursive: true }); fs.appendFileSync(path.join(tm.HANDOFF_DIR, `${r.id}.md`), `${hand}\n`); }
    filed.push({ id: r.id, title: r.title, lane: t.lane || null, track: t.track || null, after });
  }
  return { filed, failed };
}

/** Who approves: the owner (a person, or under the owner's delegation or direct permission) or the owner's stand-in. */
async function judgeCli(root, it, flags, verdict, tm) {
  const by = typeof flags.by === 'string' ? flags.by.trim() : '';
  const dm = await import('./decider.mjs');
  const v = await dm.deciderCheck({ by, permission: typeof flags.permission === 'string' ? flags.permission : '', action: 'outside', standIn: 'outside', what: `${verdict} outside work` });
  if (!v.ok) { console.error(v.why); return 3; }
  const standIn = v.via === 'beta agent' || v.via === 'signer';
  const me = [v.by, v.recordedBy, process.env.STUDIO_LOCK_OWNER].map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
  const routed = [it.claim?.by, ...(it.deliveries || []).map((d) => d.by)].map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
  const self = me.find((x) => routed.includes(x));
  if (verdict === 'approve' && self && !standIn && v.via !== 'person') { console.error(`Refused: ${self} claimed or delivered ${it.id}; the owner or the owner's stand-in approves it, not the session that routed it.`); return 3; }
  if (!(it.deliveries || []).length) { console.error(`${it.id} has no delivery yet: npm run task -- outside deliver ${it.id} --from <folder>.`); return 1; }
  const n = it.deliveries.length;
  if (verdict === 'reject') {
    const why = typeof flags.why === 'string' ? flags.why.trim() : '';
    if (why.length < 5) { console.error(`Say why: npm run task -- outside reject ${it.id} --by <name> --why "<what is wrong>".`); return 1; }
    updateItem(root, it.id, (x) => ({ ...x, state: 'rejected', approvals: [...(x.approvals || []), { verdict: 'rejected', by: v.by, via: v.via, recordedBy: v.recordedBy || null, at: new Date().toISOString(), why, delivery: n }] }));
    ev('rejected', it, `${it.id} delivery ${n} rejected by ${v.by}: ${why}. The runner delivers again.`, { agent: v.by, status: 'warn', ...(it.claim?.by ? { to: it.claim.by } : {}), meta: { by: v.by, via: v.via, n } });
    console.log(`${it.id}: delivery ${n} rejected (${why}). ${it.claim?.by || 'The claimer'} is told; a new delivery brings it back for review.`);
    return 0;
  }
  if (DONE.includes(it.state)) { console.log(`${it.id} is already ${it.state}${it.plugged?.length ? ` (${it.plugged.join(', ')})` : ''}.`); return 0; }
  if (!['waiting approval', 'checks red', 'delivered'].includes(it.state)) { console.error(`${it.id} is ${it.state}: nothing to approve.`); return 1; }
  const despite = typeof flags.despite === 'string' ? flags.despite.trim() : '';
  if (it.state === 'checks red' && despite.length < 10) { console.error(`${it.id}'s checks are red (.studio/inbox/${it.id}/checks.json). Approve anyway only with --despite "<why it is fine>" (10+ characters).`); return 1; }
  const at = new Date().toISOString();
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  updateItem(root, it.id, (x) => ({ ...x, state: 'approved', approvals: [...(x.approvals || []), { verdict: 'approved', by: v.by, via: v.via, recordedBy: v.recordedBy || null, at, delivery: n, ...(note ? { note } : {}), ...(despite ? { despite } : {}) }] }));
  if (standIn && v.standIn) { try { (await import('./beta-mode.mjs')).recordStandInUse(v.standIn, { kind: 'outside', task: it.id, msg: `${v.by} approved outside item ${it.id} in beta mode`, why: despite || note }); } catch { /* the item's record stands */ } }
  ev('approved', it, `${it.id} delivery ${n} approved by ${v.by} (${v.via})${despite ? ` despite red checks: ${despite}` : ''}`, { agent: v.by, meta: { by: v.by, via: v.via, n, ...(despite ? { despite } : {}) } });
  const cfg = outsideConfig(root);
  if (cfg.kinds[it.kind]?.stage === true) {
    const st = stageDelivery(root, it, cfg);
    updateItem(root, it.id, (x) => ({ ...x, state: 'staged' }));
    tm.closeOutsideTask(it.id, `approved by ${v.by}; ${st.length} file(s) staged`, v.by);
    console.log(`${it.id}: approved by ${v.by} (${v.via}); ${st.length} file(s) staged for ${it.kind} (${st[0]?.path ? path.posix.dirname(st[0].path) : 'none'}). One task integrates what waits: npm run task -- outside integrate --kind ${it.kind} --by <you> (outside report shows it).`);
    for (const f of autoIntegrate(root, tm)) console.log(`  filed ${f.id} on its own (integrate.auto): ${f.title}`);
    return 0;
  }
  const p = await plugIn(root, it, v.by, cfg, tm);
  if (p.filed.length) {
    updateItem(root, it.id, (x) => ({ ...x, state: 'plugged in', plugged: p.filed.map((f) => f.id) }));
    ev('plugged', it, `${it.id} plugged in: ${p.filed.map((f) => `${f.id} ${f.title}`).join('; ')}`, { agent: v.by, meta: { tasks: p.filed.map((f) => f.id) } });
  }
  tm.closeOutsideTask(it.id, p.filed.length ? `approved by ${v.by}; plugged in by ${p.filed.map((f) => f.id).join(', ')}` : `approved by ${v.by}`, v.by);
  console.log(`${it.id}: approved by ${v.by} (${v.via}).`);
  for (const f of p.filed) console.log(`  filed ${f.id}: ${f.title}${f.track ? `, track ${f.track}` : ''}${f.lane ? `, lane ${f.lane}` : ''}${f.after.length ? `, after ${f.after.join(', ')}` : ''}; its hand-off has the notes and the inbox path.`);
  for (const w of p.failed || []) console.error(`  not filed: ${w}`);
  if (p.none) console.log(`  ${p.none}.`);
  return 0;
}

// ---- 3.20 (a): staged deliveries and their integration tasks ----
const KIND_RE = /^[A-Za-z0-9][\w.-]{0,40}$/;
const stageFile = (root, kind) => path.join(stateDir(root), 'staged', `${kind}.jsonl`);
const addLines = (root, kind, recs) => { fs.mkdirSync(path.dirname(stageFile(root, kind)), { recursive: true }); fs.appendFileSync(stageFile(root, kind), recs.map((r) => `${JSON.stringify(r)}\n`).join('')); };
/** The kinds with staging: set `stage: true`, or with a staged file on record. */
function stageKinds(root) {
  let rec = [];
  try { rec = fs.readdirSync(path.join(stateDir(root), 'staged')).filter((n) => n.endsWith('.jsonl')).map((n) => n.slice(0, -6)); } catch { /* none */ }
  return [...new Set([...Object.keys(outsideConfig(root).kinds).filter((k) => outsideConfig(root).kinds[k]?.stage === true), ...rec])].filter((k) => KIND_RE.test(k)).sort();
}
/** A kind's staged files (a later staging of the same path replaces it) and its integration batches, from its log. */
function stageState(root, kind) {
  const files = new Map();
  const batches = [];
  let text = '';
  try { text = fs.readFileSync(stageFile(root, kind), 'utf8'); } catch { /* nothing staged */ }
  for (const l of text.split('\n')) {
    let r; try { r = l.trim() ? JSON.parse(l) : null; } catch { r = null; }
    if (r?.op === 'staged') files.set(r.path, { ...r, task: null, inGame: null });
    else if (r?.op === 'integrate') { batches.push({ task: r.task, at: r.at, files: r.files, inGame: null }); for (const p of r.files || []) if (files.has(p) && !files.get(p).task) files.get(p).task = r.task; }
    else if (r?.op === 'in-game') { for (const b of batches.filter((x) => x.task === r.task)) b.inGame = r.at; for (const f of files.values()) if (f.task === r.task) f.inGame = r.at; }
  }
  return { files: [...files.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))), batches };
}

/** Stage an approved delivery: each file copied into stageDir (stageMode "inplace": left in the inbox), one line each. */
function stageDelivery(root, it, cfg) {
  const k = cfg.kinds[it.kind];
  const box = inboxOf(root, it.id);
  const man = readJson(path.join(box, 'manifest.json'), {}) || {};
  const dir = path.resolve(root, typeof k.stageDir === 'string' && k.stageDir.trim() ? k.stageDir : path.join('.studio', 'staged', it.kind));
  const at = new Date().toISOString();
  const recs = [];
  for (const f of man.files || []) {
    const src = path.join(box, 'files', ...f.path.split('/'));
    const dest = k.stageMode === 'inplace' ? src : path.join(dir, ...f.path.split('/'));
    if (dest !== src) { if (!inside(dest, dir)) continue; fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(src, dest); }
    recs.push({ op: 'staged', file: f.path, path: fwd(path.relative(root, dest)), sha256: f.sha256, bytes: f.bytes, item: it.id, delivery: man.n || null, at });
  }
  if (recs.length) addLines(root, it.kind, recs);
  ev('staged', it, `${it.id}: ${recs.length} file(s) of delivery ${man.n || '?'} staged for ${it.kind}`, { meta: { files: recs.length } });
  return recs;
}

/**
 * File ONE integration task for what `kind` has staged and not yet given a task (the oldest first, at most `max`): the
 * kind's integrate title, role, track, lane, after ({for} of each item), and after the kind's previous integration task
 * while that one is open (integrate.chain false: not). { filed: { id, title, files } } or { none: why }.
 */
function integrateStaged(root, kind, { max = 0, by, tm, auto = false }) {
  const k = outsideConfig(root).kinds[kind];
  if (!KIND_RE.test(String(kind || '')) || k?.stage !== true) return { none: `outside.kinds.${kind}.stage is not true in studio/game.json: nothing is staged for it` };
  const st = stageState(root, kind);
  const waiting = st.files.filter((f) => !f.task);
  if (!waiting.length) return { none: `nothing staged for ${kind} waits for a task (${st.files.length} staged, ${st.files.filter((f) => f.inGame).length} in game)` };
  const take = max > 0 ? waiting.slice(0, max) : waiting;
  const tpl = (Array.isArray(k.integrate) ? k.integrate[0] : k.integrate) || {};
  const board = tm.parseNextQueue();
  const open = new Set([...board.inProgress, ...board.backlog].map((t) => t.id));
  const prev = tpl.chain === false ? null : st.batches.filter((b) => !b.inGame && open.has(b.task)).at(-1);
  const items = [...new Set(take.map((f) => f.item))].map((id) => readItem(root, id) || { id });
  const after = [...new Set([...items.flatMap((it) => (Array.isArray(tpl.after) ? tpl.after : tpl.after ? [tpl.after] : []).map((a) => fill(a, it))), ...(prev ? [prev.task] : [])])].filter((a) => /^[A-Z]+-\d+$/.test(a));
  const title = String(tpl.title && !/\{(id|title|runner|for|inbox)\}/.test(tpl.title) ? tpl.title : 'Integrate {n} staged {kind} file(s)').replace(/\{n\}/g, String(take.length)).replace(/\{kind\}/g, kind);
  const r = tm.addTask({ title, role: tpl.role || 'builder', priority: tpl.priority || 'P1', agent: by,
    meta: { promoted: true, outsideStage: kind, ...(tpl.lane ? { lane: String(tpl.lane) } : {}), ...(tpl.track ? { track: String(tpl.track) } : {}), ...(after.length ? { after } : {}), ...(tpl.phase ? { phase: Number(tpl.phase) } : {}), ...(tpl.serves ? { serves: String(tpl.serves) } : {}), ...(tpl.type ? { type: String(tpl.type) } : {}) } });
  if (!r?.id || r.error || r.proposed) return { none: `not filed: ${r?.message || 'the board refused it'}` };
  const hand = [`# Integrates ${take.length} staged ${kind} file(s)`, '', `From outside item(s) ${items.map((it) => it.id).join(', ')}; staged by approval, filed by ${by}${auto ? ' (integrate.auto)' : ''}.${prev ? ` Waits for ${prev.task}, the previous ${kind} batch.` : ''}`, 'When this task lands, these files count as in game (npm run task -- outside report).', '',
    ...take.slice(0, 200).map((f) => `- ${f.path} (${f.sha256 ? f.sha256.slice(0, 12) : '?'}, ${f.item} delivery ${f.delivery ?? '?'})`), ...(take.length > 200 ? [`- and ${take.length - 200} more`] : []), ''].join('\n');
  if (!r.duplicate) { fs.mkdirSync(tm.HANDOFF_DIR, { recursive: true }); fs.appendFileSync(path.join(tm.HANDOFF_DIR, `${r.id}.md`), `${hand}\n`); }
  addLines(root, kind, [{ op: 'integrate', task: r.id, files: take.map((f) => f.path), at: new Date().toISOString(), by, ...(auto ? { auto: true } : {}) }]);
  ev('integrate', { id: r.id, kind }, `${r.id} integrates ${take.length} staged ${kind} file(s)${after.length ? `, after ${after.join(', ')}` : ''}`, { agent: by, meta: { files: take.length, after } });
  return { filed: { id: r.id, title: r.title || title, files: take.length, after } };
}

/** integrate.auto { count, hours }: file the integration task once `count` files wait or the oldest waits `hours`. */
export function autoIntegrate(root, tm, now = Date.now()) {
  const filed = [];
  for (const kind of stageKinds(root)) {
    const a = outsideConfig(root).kinds[kind]?.integrate?.auto;
    if (!a || typeof a !== 'object') continue;
    const waiting = stageState(root, kind).files.filter((f) => !f.task);
    const old = waiting.length ? now - Date.parse(waiting[0].at) : 0;
    if ((Number(a.count) > 0 && waiting.length >= Number(a.count)) || (Number(a.hours) > 0 && waiting.length && old >= Number(a.hours) * 60 * MIN)) {
      const r = integrateStaged(root, kind, { by: 'outside', tm, auto: true });
      if (r.filed) filed.push(r.filed);
    }
  }
  return filed;
}

/** A task closed (task.mjs afterClose): the staged files it integrated are in game. Never throws. */
export function stagedLanded(taskId, root = boardRoot()) {
  try {
    for (const kind of stageKinds(root)) {
      const b = stageState(root, kind).batches.find((x) => x.task === taskId);
      if (!b || b.inGame) continue;
      addLines(root, kind, [{ op: 'in-game', task: taskId, at: new Date().toISOString() }]);
      ev('in_game', { id: taskId, kind }, `${taskId} landed: ${(b.files || []).length} staged ${kind} file(s) are in game`, { agent: 'outside', meta: { files: (b.files || []).length } });
    }
  } catch { /* the report reads the log as it is */ }
}

/** `outside report [--kind k]`: staged vs in game per kind, the oldest waiting, and each waiting file with its task. */
export function stageReport(root, { kind = null, now = Date.now() } = {}) {
  const kinds = kind ? [kind] : stageKinds(root);
  if (!kinds.length) return ['Nothing staged: no outside kind sets stage: true (studio/game.json outside.kinds.<kind>.stage).'];
  const lines = [];
  for (const k of kinds) {
    const f = stageState(root, k).files;
    const wait = f.filter((x) => !x.inGame);
    lines.push(`${k}: ${f.length} staged, ${f.length - wait.length} in game, ${wait.length} waiting${wait.length ? ` (oldest ${ago(now - Date.parse(wait[0].at))})` : ''}`);
    for (const x of wait) lines.push(`    ${x.path} (${x.item}), staged ${ago(now - Date.parse(x.at))} ago: ${x.task ? `integrated by ${x.task}` : `no task yet: npm run task -- outside integrate --kind ${k} --by <you>`}`);
  }
  return lines;
}

/** The ledger: everything outside, approvals waiting first, then by runner. Done items stay listed for a day. */
export function ledgerLines({ root = boardRoot(), now = Date.now(), max = 40 } = {}) {
  const recent = (it) => !DONE.includes(it.state) || now - (Date.parse((it.approvals || []).at(-1)?.at) || 0) < 24 * 60 * MIN;
  const items = listItems(root).filter(recent);
  const staged = stageKinds(root).map((k) => { const f = stageState(root, k).files; return `${k}: ${f.length - f.filter((x) => x.inGame).length} staged, ${f.filter((x) => x.inGame).length} in game (npm run task -- outside report --kind ${k})`; });
  if (!items.length) return staged.length ? [`Staged outside work: ${staged.join('; ')}`] : [];
  const row = (it) => {
    const d = (it.deliveries || []).at(-1);
    const bits = [it.claim ? `claimed by ${it.claim.by}` : 'not claimed', it.beat ? `last beat ${ago(now - Date.parse(it.beat.at))} ago${it.beat.via === 'out folder' ? ' (output folder)' : ''}` : null,
      `age ${ago(now - Date.parse(it.at))}`, d ? `delivery ${d.n} by ${d.by}` : null, it.silent ? `SILENT since ${it.silent.since.slice(11, 16)} UTC` : null, it.plugged?.length ? `tasks ${it.plugged.join(', ')}` : null].filter(Boolean);
    return `${it.id} [${it.state}] ${cut(it.title, 60)}: ${bits.join(', ')}`;
  };
  const waiting = items.filter((it) => ['waiting approval', 'checks red'].includes(it.state));
  const lines = [`${items.length} outside item(s); ${waiting.length} wait(s) for the owner's approval`];
  if (waiting.length) lines.push('Waiting for approval (npm run task -- outside approve <ID> --by <owner>):', ...waiting.map((it) => `    ${row(it)}${it.state === 'checks red' ? ' (needs --despite)' : ''}`));
  const rest = items.filter((it) => !waiting.includes(it)).sort((a, b) => a.runner.localeCompare(b.runner) || STATES.indexOf(a.state) - STATES.indexOf(b.state));
  for (const r of [...new Set(rest.map((it) => it.runner))]) lines.push(`${r}:`, ...rest.filter((it) => it.runner === r).map((it) => `    ${row(it)}`));
  if (staged.length) lines.splice(1, 0, `Staged: ${staged.join('; ')}`);
  return lines.slice(0, max);
}

/**
 * `npm run task -- outside <list|show|claim|beat|deliver|approve|reject> …`. Returns the exit code. tm: task.mjs's
 * board functions, passed in (task.mjs runs its CLI with a top-level await, so importing it from here would never settle).
 */
export async function outsideCli(flags, tm) {
  const root = boardRoot();
  const [, sub = 'list', id] = flags._;
  if (sub === 'list') { const l = ledgerLines({ root, max: 400 }); console.log(l.length ? l.join('\n') : 'Nothing outside: no outside item on file (npm run task -- add "<title>" --kind outside --runner <name>).'); return 0; }
  if (sub === 'report') { console.log(stageReport(root, { kind: typeof flags.kind === 'string' ? flags.kind : null }).join('\n')); return 0; }
  if (sub === 'integrate') {
    const by = typeof flags.by === 'string' ? flags.by.trim() : '';
    const no = await routeRefusal(by);
    if (no) { console.error(no); return 3; }
    const r = integrateStaged(root, typeof flags.kind === 'string' ? flags.kind : '', { max: Number(flags.max) > 0 ? Math.floor(Number(flags.max)) : 0, by, tm });
    if (r.none) { console.log(r.none); return /stage is not true|not filed/.test(r.none) ? 1 : 0; }
    console.log(`Filed ${r.filed.id}: ${r.filed.title} (${r.filed.files} file(s))${r.filed.after.length ? `, after ${r.filed.after.join(', ')}` : ''}; its hand-off lists the files. When it lands they count as in game.`);
    return 0;
  }
  const it = readItem(root, id);
  if (!it) { console.error(id ? `${id} is not an outside item (npm run task -- outside list).` : 'Usage: npm run task -- outside <list|show|claim|beat|deliver|approve|reject> <ID> … | integrate --kind <k> --by <you> | report'); return 1; }
  if (sub === 'show') { console.log(JSON.stringify({ ...it, manifest: readJson(path.join(inboxOf(root, id), 'manifest.json'), null), checks: readJson(path.join(inboxOf(root, id), 'checks.json'), null) }, null, 2)); return 0; }
  if (sub === 'approve' || sub === 'reject') return judgeCli(root, it, flags, sub, tm);
  const by = typeof flags.by === 'string' ? flags.by.trim() : String(process.env.STUDIO_LOCK_OWNER || '').trim();
  const no = await routeRefusal(by);
  if (no) { console.error(no); return 3; }
  if (sub === 'deliver') return deliver(root, it, flags, by, tm);
  if (sub === 'claim') {
    const runner = typeof flags.runner === 'string' && flags.runner.trim() ? flags.runner.trim() : it.runner;
    if (['approved', 'plugged in'].includes(it.state)) { console.error(`${id} is ${it.state}: nothing to claim.`); return 1; }
    const at = new Date().toISOString();
    updateItem(root, id, (x) => ({ ...x, runner, claim: { by, at }, beat: { at, via: 'claim', note: '' }, silent: null, state: ['queued', 'claimed'].includes(x.state) ? 'claimed' : x.state }));
    ev('claimed', { ...it, runner }, `${id} claimed by ${by} for ${runner}${it.claim && it.claim.by !== by ? ` (was ${it.claim.by})` : ''}: the harness tracks it and starts nothing`, { agent: by, meta: { by } });
    console.log(`${id} claimed by ${by}; runner ${runner}. Beat while it runs (npm run task -- outside beat ${id}${it.out ? ', or let its output folder change' : ''}); silent over ${outsideConfig(root).staleMin} min sends one notice.`);
    return 0;
  }
  if (sub === 'beat') {
    const note = typeof flags.note === 'string' ? cut(flags.note, 200) : '';
    updateItem(root, id, (x) => ({ ...x, beat: { at: new Date().toISOString(), via: 'beat', note, by }, silent: null }));
    console.log(`${id}: beat recorded${note ? ` (${note})` : ''}.`);
    return 0;
  }
  console.error(`Unknown: outside ${sub}. Use list, show, claim, beat, deliver, approve or reject.`);
  return 1;
}
