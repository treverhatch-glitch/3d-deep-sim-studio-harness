/**
 * qa/selftest-370d.mjs — 3.70 (d): the unanswered-ask escalation never floods again, and the first-day check does not
 * report a process that has already ended.
 * d1 318 old unanswered asks and no state file: one summary notice, no per-ask notice, one summary event; a second pass is silent.
 * d2 a fresh ask is escalated once; its task done or parked: not; older than 24 h when first seen: not, but counted.
 * d3 10 fresh asks: 6 notices and one "and 4 more" line; the 4 are never posted one by one later.
 * d4 the state file is not capped by count (300 stay marked) and is pruned of asks that are answered.
 * d5 queued stale escalation notices leave the queue on the first pass; other kinds stay.
 * d6 the first-day check: a process that is gone (or reused by another) passes. d7: one that still runs fails.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { guardOf } from './kit.mjs';

const MIN = 60000;
const HOUR = 60 * MIN;

export async function selftest370D({ dir, report, tmpRoot }) {
  const guard = guardOf(report);
  const T = path.join(tmpRoot, `s370d-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const ae = await imp('harness/ask-escalate.mjs');
  const now = Date.parse('2026-12-10T12:00:00Z');
  const ask = (i, ageMin, task = `T-${i}`) => ({ ts: new Date(now - ageMin * MIN).toISOString(), type: 'agent.ask', agent: `b-${i}`, to: 'producer', task, msg: `q${i}` });
  /** A fresh set of stand-ins for one case: its own state file and what was said. */
  const rig = (name, extra = {}) => {
    const said = [];
    const deps = { file: path.join(T, `${name}.json`), root: path.join(T, name), emit: (e) => said.push(['event', e]),
      notice: (n) => said.push(['notice', n]), overseer: 'watcher-o', taskOver: () => false, ...extra };
    const of = (k, re) => said.filter((x) => x[0] === k && (!re || re.test(x[1].type || x[1].text || '')));
    return { said, deps, notices: () => of('notice').map((x) => x[1].text), events: (t) => said.filter((x) => x[0] === 'event' && x[1].type === t) };
  };

  await guard('3.70 (d1) 318 old unanswered asks and no state file: one summary notice, no per-ask notice, one summary event; a second pass posts nothing', () => {
    const r = rig('d1');
    const evs = Array.from({ length: 318 }, (_, i) => ask(i, 60 + (i % 140) * 60));
    ae.escalateAsks({ events: evs, now, deps: r.deps });
    const second = ae.escalateAsks({ events: evs, now: now + 2 * MIN, deps: r.deps });
    const n = r.notices();
    const ok = n.length === 1 && /318 asks had no answer/.test(n[0]) && /ask -- list --open/.test(n[0]) && !r.events('ask.escalated').length
      && r.events('ask.escalated.summary').length === 1 && !second.length;
    return [ok, JSON.stringify({ n, ev: r.said.filter((x) => x[0] === 'event').length })];
  });

  await guard('3.70 (d2) a fresh ask is escalated once; task done or parked: not; older than 24 h when first seen: not, but counted', () => {
    const r = rig('d2', { taskOver: (t) => t === 'T-done' || t === 'T-parked' });
    ae.escalateAsks({ events: [], now: now - 3 * HOUR, deps: r.deps }); // the state file exists from here on
    const evs = [ask(1, 45), ask(2, 50, 'T-done'), ask(3, 50, 'T-parked'), ask(4, 30 * 60)];
    const first = ae.escalateAsks({ events: evs, now, deps: r.deps });
    const again = ae.escalateAsks({ events: evs, now: now + 5 * MIN, deps: r.deps });
    const st = JSON.parse(fs.readFileSync(r.deps.file, 'utf8'));
    const ok = first.length === 1 && first[0].task === 'T-1' && !again.length && r.notices().length === 1 && r.events('ask.escalated').length === 1
      && st.stale === 1;
    return [ok, JSON.stringify({ first: first.map((a) => a.task), n: r.notices(), stale: st.stale })];
  });

  await guard('3.70 (d2b) a fresh ask whose task was paused after the ask is escalated once; the same ask with the task parked is not', () => {
    const r = rig('d2b', { taskOver: (t) => t === 'T-park' });
    ae.escalateAsks({ events: [], now: now - 3 * HOUR, deps: r.deps });
    const paused = (task) => ({ ts: new Date(now - 20 * MIN).toISOString(), type: 'task.paused', agent: 'b-1', task, msg: 'waiting for an answer' });
    const evs = [ask(1, 45, 'T-pause'), paused('T-pause'), ask(2, 45, 'T-park'), paused('T-park')];
    const first = ae.escalateAsks({ events: evs, now, deps: r.deps });
    const again = ae.escalateAsks({ events: evs, now: now + 5 * MIN, deps: r.deps });
    return [first.length === 1 && first[0].task === 'T-pause' && !again.length && r.events('ask.escalated').length === 1, JSON.stringify({ first: first.map((x) => x.task), again: again.length })];
  });

  await guard('3.70 (d3) 10 fresh asks: 6 notices and one "and 4 more" line; the 4 are never posted one by one', () => {
    const r = rig('d3');
    ae.escalateAsks({ events: [], now: now - 3 * HOUR, deps: r.deps });
    const evs = Array.from({ length: 10 }, (_, i) => ask(i, 40 + i));
    const first = ae.escalateAsks({ events: evs, now, deps: r.deps });
    let later = [];
    for (let m = 1; m <= 90; m += 5) later = later.concat(ae.escalateAsks({ events: evs, now: now + m * MIN, deps: r.deps }));
    const n = r.notices();
    const ok = first.length === 6 && n.length === 7 && /and 4 more unanswered asks/.test(n[6]) && !later.length && r.events('ask.escalated').length === 6;
    return [ok, JSON.stringify({ first: first.length, n: n.map((x) => x.slice(0, 50)), later: later.length })];
  });

  await guard('3.70 (d4) the state file is not capped by count (300 stay marked) and is pruned of answered asks', () => {
    const r = rig('d4');
    const evs = Array.from({ length: 300 }, (_, i) => ask(i, 60 + i));
    ae.escalateAsks({ events: evs, now, deps: r.deps });
    const count = () => Object.keys(JSON.parse(fs.readFileSync(r.deps.file, 'utf8')).seen).length;
    const before = count();
    const answered = [...evs, { ts: new Date(now - 10 * MIN).toISOString(), type: 'agent.note', agent: 'producer-1', to: 'b-0', msg: 'yes' }];
    ae.escalateAsks({ events: answered, now: now + 2 * MIN, deps: r.deps });
    const after = count();
    return [before === 300 && after === 299, JSON.stringify({ before, after })];
  });

  await guard('3.70 (d5) queued stale escalation notices leave the queue on the first pass; other kinds stay', () => {
    const r = rig('d5');
    const q = path.join(r.deps.root, '.studio', 'comm', 'notices.jsonl');
    fs.mkdirSync(path.dirname(q), { recursive: true });
    const line = (key, kind, hoursAgo) => JSON.stringify({ key, kind, text: key, at: new Date(now - hoursAgo * HOUR).toISOString() });
    const other = line('shots:1', 'notice', 30);
    fs.writeFileSync(q, [line('ask-unanswered:a', 'alert', 30), line('ask-unanswered:b', 'alert', 50), other, line('disk:low', 'alert', 1), ''].join('\n'));
    fs.writeFileSync(path.join(r.deps.root, '.studio', 'comm', 'state.json'), JSON.stringify({ notices: ['ask-unanswered:b'] }));
    ae.escalateAsks({ events: [ask(1, 60)], now, deps: r.deps });
    const keys = fs.readFileSync(q, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key);
    const ok = !keys.some((k) => k === 'ask-unanswered:a') && keys.includes('shots:1') && keys.includes('disk:low') && /removed 1 queued/.test(r.notices()[0] || '');
    return [ok, JSON.stringify({ keys, n: r.notices() })];
  });

  const sleeper = () => spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore', windowsHide: true });
  const stop = (c) => { try { c.kill('SIGKILL'); } catch { /* gone */ } };

  await guard('3.70 (d6) a process that is gone, ends a moment later, or whose number another program reuses, counts as ended', async () => {
    const { treeEnded } = await imp('harness/ended-check.mjs');
    const { spawnedIdentity } = await imp('harness/proc-identity.mjs');
    const a = sleeper();
    const rec = spawnedIdentity(a.pid, null, Date.now());
    const slow = spawn(process.execPath, ['-e', 'setTimeout(()=>{},400)'], { stdio: 'ignore', windowsHide: true });
    const slowRec = spawnedIdentity(slow.pid, null, Date.now());
    const live = sleeper();
    const other = { start: Date.now() - 3600000, ...(rec.proc ? { proc: 'not-this-one' } : {}) };
    try {
      stop(a);
      await new Promise((res) => a.once('exit', res));
      const gone = treeEnded(a.pid, rec, { ms: 2000 });
      const late = treeEnded(slow.pid, slowRec, { ms: 5000 });
      const reused = treeEnded(live.pid, other, { ms: 300 });
      return [gone && late && reused, JSON.stringify({ gone, late, reused })];
    } finally { stop(live); stop(slow); }
  });

  await guard('3.70 (d7) a process that still runs with the recorded start is not ended, after waiting', async () => {
    const { treeEnded } = await imp('harness/ended-check.mjs');
    const { spawnedIdentity } = await imp('harness/proc-identity.mjs');
    const c = sleeper();
    try {
      const rec = spawnedIdentity(c.pid, null, Date.now());
      const t0 = Date.now();
      const ended = treeEnded(c.pid, rec, { ms: 500 });
      return [ended === false && Date.now() - t0 >= 400, JSON.stringify({ ended, waited: Date.now() - t0 })];
    } finally { stop(c); }
  });
}
