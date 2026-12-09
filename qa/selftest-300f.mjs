/**
 * qa/selftest-300f.mjs — 3.00 (f): the studio notices when a named agent (the overseer) goes dark, and catches it up.
 * heartbeat.mjs: nothing set = nothing runs; stale = one post and one event; back = one post; a beat file counts;
 * catch-up is one screen; no webhook = events only. A local HTTP server stands in for the chat webhook.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { guardCap3000Of, out } from './kit.mjs';

export async function selftest300F({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const load = async (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const hb = await load('heartbeat.mjs');
  const comm = await load('communicator.mjs');
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const R = path.join(tmpRoot, `s300f-${process.pid}`);
  const write = (rel, text) => { const f = path.join(R, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const say = 'Open a new overseer session, then run npm run heartbeat -- catch-up --as overseer.';
  const conf = (list) => write('studio/game.json', JSON.stringify(list ? { watch: { heartbeats: list } } : {}));
  const watch = [{ name: 'overseer', staleMin: 20, say }];
  const now = Date.now();
  const M = 60000;
  const hhmm = (ms) => new Date(ms).toTimeString().slice(0, 5);
  const ev = (type, minAgo, rest = {}) => ({ id: `e${Math.random()}`, ts: new Date(now - minAgo * M).toISOString(), type, agent: 'builder', msg: '', meta: {}, ...rest });
  const mk = () => { const emitted = []; const notes = []; return { emitted, notes, deps: (events) => ({ events, emit: (e) => emitted.push(e), notice: (n) => notes.push(n) }) }; };
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(R, '.studio', 'heartbeat', 'state.json'), 'utf8')); } catch { return null; } };
  const sockets = new Set();
  const hits = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { hits.push(b); res.writeHead(204); res.end(); }); });
  srv.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const hook = `http://127.0.0.1:${srv.address().port}/api/hooks/9911/tok${'Q7x2'.repeat(8)}`;
  const post = (env) => comm.communicatorPass({ root: R, env: { ...env, STUDIO_COMM_STATUS_MIN: '100000' }, now: Date.now() });
  const heard = (re) => hits.filter((b) => re.test(b)).length;
  try {
    fs.mkdirSync(path.join(R, '.studio'), { recursive: true });

    // a) nothing set: the pass reads nothing and writes nothing
    conf(null);
    let touched = false;
    // 3.50 (c): STUDIO_OPS_BASICS off around this check: with it on, the pass also looks for a landing gap (unit 340u2 covers that).
    const wasOps = process.env.STUDIO_OPS_BASICS; process.env.STUDIO_OPS_BASICS = 'off';
    let a;
    try { a = hb.heartbeatPass({ now, root: R, deps: { get events() { touched = true; return []; } } }); } finally { if (wasOps === undefined) delete process.env.STUDIO_OPS_BASICS; else process.env.STUDIO_OPS_BASICS = wasOps; }
    await guard('3.00 (f1) with no watch.heartbeats the pass does nothing: it does not read the event log and writes no state (fails before this fix: there was no heartbeat pass)', () => [
      a.ran === false && !touched && state() === null, JSON.stringify({ a, touched })]);

    // b) a recent event: no alert
    conf(watch);
    let t = mk();
    hb.heartbeatPass({ now, root: R, deps: t.deps([ev('task.start', 5, { agent: 'Overseer' })]) });
    await guard('3.00 (f2) a watched name with an event 5 min old raises nothing (fails before this fix: nothing was watched)', () => [
      !t.emitted.length && !t.notes.length, JSON.stringify(t)]);

    // e) never seen
    t = mk();
    hb.heartbeatPass({ now, root: R, deps: t.deps([ev('task.start', 90, { agent: 'someone' })]) });
    await guard('3.00 (f3) a name never seen (no event, no beat) raises nothing, however long ago (fails before this fix: a silent name was not told apart from a new one)', () => [
      !t.emitted.length && !t.notes.length && !state()?.overseer?.open, JSON.stringify({ t, s: state() })]);

    // c) stale: one post, one event, no second post
    fs.rmSync(path.join(R, '.studio', 'heartbeat'), { recursive: true, force: true });
    const old = [ev('task.done', 30, { agent: 'x', meta: { by: 'overseer' } })];
    t = mk();
    hb.heartbeatPass({ now, root: R, deps: t.deps(old) });
    hb.heartbeatPass({ now: now + M, root: R, deps: t.deps(old) });
    const sinceText = new RegExp(`overseer has been silent since ${hhmm(now - 30 * M)} \\(30 min\\)\\. ${say.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    await guard('3.00 (f4) 30 min of silence past staleMin 20 gives one event and one notice with the say text; a second pass adds nothing (fails before this fix: nobody was told the overseer was dark)', () => [
      t.emitted.length === 1 && t.emitted[0].type === 'studio.heartbeat.stale' && sinceText.test(t.emitted[0].msg) && t.notes.length === 1 && sinceText.test(t.notes[0].text), JSON.stringify(t)]);

    // the notice reaches the webhook once
    fs.rmSync(path.join(R, '.studio', 'heartbeat'), { recursive: true, force: true });
    fs.rmSync(path.join(R, '.studio', 'comm'), { recursive: true, force: true });
    const real = { events: old, emit: () => {} };
    hb.heartbeatPass({ now, root: R, deps: real });
    const env = { STUDIO_COMM_WEBHOOK: hook, STUDIO_REPORT_WEBHOOK: '' };
    await post(env);
    hb.heartbeatPass({ now: now + M, root: R, deps: real });
    await post(env);
    await guard('3.00 (f5) the stale notice goes out once through the Communicator to the chat webhook, not again on the next passes (fails before this fix: no post)', () => [
      heard(/has been silent since/) === 1, JSON.stringify(hits).slice(0, 600)]);

    // d) back
    const fresh = [...old, ev('task.start', 1, { agent: 'overseer' })];
    t = mk();
    const both = (events) => ({ events, emit: (e) => t.emitted.push(e), notice: (n) => { t.notes.push(n); comm.queueNotice(n); } });
    hb.heartbeatPass({ now: now + 2 * M, root: R, deps: both(fresh) });
    hb.heartbeatPass({ now: now + 3 * M, root: R, deps: both(fresh) });
    await post(env);
    await guard('3.00 (f6) a beat after the outage gives one "is back after 29 min" event and notice, once; the outage is closed (fails before this fix: no word that it was back)', () => [
      t.emitted.length === 1 && t.emitted[0].type === 'studio.heartbeat.back' && /^overseer is back after 29 min$/.test(t.emitted[0].msg) && t.notes.length === 1 && state().overseer.open === null && heard(/overseer is back after 29 min/) === 1, JSON.stringify({ t, s: state(), n: hits.length })]);

    // f) an explicit beat counts and wins when newer
    const beatEvents = [ev('task.start', 25, { agent: 'overseer' })];
    const b1 = hb.lastBeat('overseer', { events: beatEvents, root: R });
    hb.beat('overseer', { note: 'still here', now, root: R, events: beatEvents });
    const b2 = hb.lastBeat('overseer', { events: beatEvents, root: R });
    const b3 = hb.lastBeat('overseer', { events: [ev('task.start', -1, { agent: 'overseer' })], root: R });
    await guard('3.00 (f7) `beat --as` writes .studio/heartbeat/<name>.json; it wins when newer than the newest event, and loses to a newer event (fails before this fix: no explicit beat)', () => [
      b1.via === 'event' && b2.via === 'beat' && b2.at >= now - 1000 && b2.note === 'still here' && b3.via === 'event', JSON.stringify({ b1, b2, b3 })]);

    // g) catch-up
    write('studio/NEXT.md', '# Next\n\n## IN_PROGRESS\n\n## BACKLOG\n\n## DONE\n');
    write('studio/DONE.md', '# Done\n\n## DONE\n- [x] **T-1** [P0] (`builder`) — Fees rounding\n');
    write('.studio/train/unity-queue.json', JSON.stringify([{ task: 'T-3', branch: 'feat/c' }]));
    const seeded = [ev('task.train.unity.landed', 20, { agent: 'train', meta: { train: 'tr9', lanes: ['T-1'] } }), ev('task.paused', 15, { agent: 'builder-a', task: 'T-2', msg: 'Handed back T-2: tests were red' }), ev('task.train.red', 10, { msg: 'train tr9: 2 failures' })];
    const text = hb.catchUp({ since: now - 40 * M, now, root: R, events: seeded });
    const flood = hb.catchUp({ since: now - 40 * M, now, root: R, events: [...seeded, ...Array.from({ length: 300 }, (_, i) => ev('task.paused', 5, { task: `T-${100 + i}`, msg: `Handed back T-${100 + i}: x`, agent: `b${i}` })), ...Array.from({ length: 300 }, (_, i) => ev('task.train.red', 4, { msg: `r${i}` }))] });
    await guard('3.00 (f8) catch-up lists the landing (id, title, train), the hand-back with its reason, the red and the queue, in at most 40 lines even for a flood of events (fails before this fix: no catch-up)', () => [
      /Landed:\n- train tr9: T-1 Fees rounding/.test(text) && /T-2 by builder-a: tests were red/.test(text) && /train tr9: 2 failures/.test(text) && /Queued for a train now: T-3/.test(text) && text.split('\n').length <= 40 && flood.split('\n').length <= 40 && flood.split('\n').length > 10, text + '\n---\n' + flood.split('\n').length]);

    // h) beat after an outage prints the catch-up, through the command
    write('.studio/events.jsonl', [ev('task.start', 50, { agent: 'overseer' }), ...seeded.map((e) => ({ ...e }))].map((e) => JSON.stringify(e)).join('\n') + '\n');
    fs.rmSync(path.join(R, '.studio', 'heartbeat'), { recursive: true, force: true });
    const cli = (...args) => spawnSync(process.execPath, [path.join(dir, 'harness', 'heartbeat.mjs'), ...args, '--root', R], { windowsHide: true, encoding: 'utf8', timeout: 60000, env: { ...clean, ...process.env, AGENT_EVENTS_FILE: path.join(R, '.studio', 'events.jsonl') } });
    const away = cli('beat', '--as', 'overseer');
    const again = cli('beat', '--as', 'overseer');
    await guard('3.00 (f9) `beat` after an outage says "You were away N min" and prints the catch-up; the next beat prints no catch-up (fails before this fix: no beat command)', () => [
      away.status === 0 && /You were away \d+ min:/.test(away.stdout) && /T-1 Fees rounding/.test(away.stdout) && again.status === 0 && !/You were away/.test(again.stdout), out(away) + '\n--\n' + out(again)]);

    // i) no webhook: events only, exit 0; status exits 0
    hits.length = 0;
    fs.rmSync(path.join(R, '.studio', 'comm'), { recursive: true, force: true });
    fs.rmSync(path.join(R, '.studio', 'heartbeat'), { recursive: true, force: true });
    t = mk();
    const r = hb.heartbeatPass({ now, root: R, deps: { events: old, emit: (e) => t.emitted.push(e) } });
    const p = await comm.communicatorPass({ root: R, env: { STUDIO_COMM_WEBHOOK: '', STUDIO_REPORT_WEBHOOK: '' }, now: Date.now() });
    const st = cli('status');
    await guard('3.00 (f10) with no chat webhook the pass still writes the stale event, never throws and posts nothing; `status` shows each name and exits 0 (fails before this fix: no status command)', () => [
      r.ran && t.emitted.length === 1 && p.posted === false && !hits.length && st.status === 0 && /overseer: last beat/.test(st.stdout), JSON.stringify({ r, p, st: out(st) })]);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((r) => srv.close(r));
    try { fs.rmSync(R, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
