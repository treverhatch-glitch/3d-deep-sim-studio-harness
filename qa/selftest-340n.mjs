/**
 * qa/selftest-340n.mjs — 3.40 (n): two measurements, each behind its own switch (default off).
 *   K1 STUDIO_SESSION_SCHEMA: agent.session.end carries meta.firstCall (the first model call's tokens); a session end
 *      whose cost or cache fields are broken is still written unchanged and raises one agent.session.invalid a day;
 *      the digest gains the dollars per finished task and the median start-up tokens by role.
 *   K2 STUDIO_INTERVENTIONS: interventions() counts the overseer's and a person's steps from the events alone; the
 *      digest gains one line. Neither switch changes what any gate, train or outcome does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf, fileUrlIn as u, guardCap3000Of, writeIn } from './kit.mjs';

export async function selftest340N({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const S = path.join(tmpRoot, `340n-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  fs.rmSync(path.join(S, '.studio'), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio', 'agents'), { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|AIDER|GEMINI|STUDIO_|AGENT_|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  let n = 0;
  const probe = (code, env, evFile) => {
    const f = path.join(S, `.probe-340n-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, encoding: 'utf8', timeout: 120000, env: { ...process.env, ...clean, STUDIO_WATCHDOG: 'off', STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: evFile, ...env } });
    const l = String(r.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop();
    let j = null; try { j = JSON.parse(l); } catch {}
    return { j, text: `${r.stdout || ''}${r.stderr || ''}`.slice(-800) };
  };
  const J = (x) => JSON.stringify(x).slice(0, 2500);
  const ON = { STUDIO_SESSION_SCHEMA: '1' };
  const OFF = { STUDIO_SESSION_SCHEMA: 'off', STUDIO_INTERVENTIONS: 'off' };

  // A session's log: two assistant usage lines (the first call is the big one) and the final result line.
  const usage = (i, w, r) => ({ type: 'assistant', message: { id: `m${i}`, usage: { input_tokens: i, cache_creation_input_tokens: w, cache_read_input_tokens: r, output_tokens: 5 } } });
  const result = (cost) => ({ type: 'result', subtype: 'success', total_cost_usd: cost, num_turns: 2, usage: { input_tokens: 4, cache_creation_input_tokens: 60100, cache_read_input_tokens: 74000, output_tokens: 14 } });
  const logOf = (...o) => o.map((x) => JSON.stringify(x)).join('\n');
  const GOOD = logOf(usage(3, 60000, 7000), usage(1, 100, 67000), result(0.5));
  // Ends a session of `agent` on task T-1 started a minute ago; returns the events and the outcome.
  const end = (agent, log, env, evFile, tool = 'claude') => {
    fs.writeFileSync(evFile, '');
    const r = probe(`import { cleanUp } from ${u(S, 'harness/agent.mjs')};
import fs from 'node:fs';
fs.mkdirSync('.studio/agents', { recursive: true });
let i = 0;
for (const a of ${JSON.stringify(Array.isArray(agent) ? agent : [agent])}) {
  fs.writeFileSync('.studio/agents/' + a + '.json', JSON.stringify({ agent: a, task: 'T-1', role: 'builder', startedAt: new Date(Date.now() - 60000 - 1000 * (i++)).toISOString() }));
  cleanUp(a, { code: 0, log: ${JSON.stringify(log)}, role: 'builder', tool: ${JSON.stringify(tool)}, model: 'm-1' });
}
console.log(JSON.stringify({ done: true }));`, env, evFile);
    return { ...r, ev: eventsOf(evFile)() };
  };
  const ends = (ev) => ev.filter((e) => e.type === 'agent.session.end');
  const evF = (name) => path.join(S, '.studio', `events-340n-${name}.jsonl`);

  const probeDigest = (env, ev, name) => probe(`import { buildDigest } from ${u(S, 'harness/digest.mjs')};
const d = await buildDigest({ now: ${Date.parse('2026-12-08T12:00:00Z')}, root: process.cwd(), events: ${JSON.stringify(ev)} });
console.log(JSON.stringify({ text: d.text }));`, env, evF(name));
  const dayEv = (d, type, agent, extra = {}) => ({ type, agent, ts: new Date(Date.parse('2026-12-08T12:00:00Z') - d * 86400000).toISOString(), ...extra });
  const k1Events = [dayEv(1, 'agent.session.end', 'x', { meta: { role: 'builder', costUsd: 2, firstCall: { input: 1, cacheWrite: 1, cacheRead: 59998, total: 60000 } } }), dayEv(1, 'task.done', 'x', { task: 'T-1' }),
    dayEv(7.5, 'task.start', 'x', { task: 'T-9' }), dayEv(0.5, 'task.hold', 'sam', { task: 'T-1' })];

  // ---- K1 ----
  await guard('3.40 (n1) with STUDIO_SESSION_SCHEMA on, agent.session.end meta.firstCall is the usage of the FIRST assistant line (input 3, cacheWrite 60000, cacheRead 7000, total 67003); a log with no usage line has no firstCall key, never a zero (fails before: no firstCall)', async () => {
    const a = end('n1-a', GOOD, ON, evF('n1a'));
    const b = end('n1-b', logOf(result(0.5)), ON, evF('n1b'));
    const fc = ends(a.ev)[0]?.meta?.firstCall;
    const m = ends(b.ev)[0]?.meta || {};
    return [fc && fc.input === 3 && fc.cacheWrite === 60000 && fc.cacheRead === 7000 && fc.total === 67003 && ends(b.ev).length === 1 && !('firstCall' in m), J({ fc, bKeys: Object.keys(m), a: a.text })];
  });

  await guard('3.40 (n2) sessionMetaProblems names a missing costUsd, missing cache fields and a firstCall total that is not the sum; a session end with a broken cost is written unchanged and raises ONE agent.session.invalid (warn, to the producer, naming the agent and the fields), the second the same day raises none (fails before: no function, no event)', async () => {
    const m = await import(u(S, 'harness/prompt-layout.mjs').slice(1, -1));
    const fn = m.sessionMetaProblems;
    const okMeta = { costUsd: 0.5, cacheRead: 1, cacheWrite: 2, firstCall: { input: 1, cacheWrite: 2, cacheRead: 3, total: 6 } };
    const p1 = fn({ cacheRead: 1, cacheWrite: 2 }, { reportsCost: true });
    const p2 = fn({ ...okMeta, costUsd: 'abc' }, { reportsCost: true });
    const p3 = fn({ costUsd: 0.5 }, { reportsCost: true, reportsUsage: true });
    const p4 = fn({ ...okMeta, firstCall: { input: 1, cacheWrite: 2, cacheRead: 3, total: 7 } }, { reportsCost: true });
    const clean = fn(okMeta, { reportsCost: true });
    const none = fn({ cacheRead: 1, cacheWrite: 2, costUsd: null }, { reportsCost: false });
    const BAD = logOf(usage(3, 60000, 7000), { ...result(0), total_cost_usd: 'abc' });
    const r = end(['n2-a', 'n2-a'], BAD, ON, evF('n2'));
    const inv = r.ev.filter((e) => e.type === 'agent.session.invalid');
    const e0 = inv[0] || {};
    return [Array.isArray(p1) && p1.some((x) => /costUsd/.test(x)) && p2.some((x) => /costUsd/.test(x)) && p3.some((x) => /cacheRead/.test(x)) && p3.some((x) => /cacheWrite/.test(x)) && p4.some((x) => /firstCall/.test(x)) && clean.length === 0 && none.length === 0
      && ends(r.ev).length === 2 && inv.length === 1 && e0.status === 'warn' && e0.to === 'producer' && e0.agent === 'n2-a' && /costUsd/.test(e0.msg), J({ p1, p2, p3, p4, clean, none, inv: inv.length, e0: { s: e0.status, to: e0.to, a: e0.agent, m: e0.msg }, t: r.text })];
  });

  await guard('3.40 (n4) the cache fields are required only when the tool\'s log reports usage: sessionMetaProblems with no usage and no cost in the log lists nothing for missing cache fields, a session end of a tool whose log has neither raises no agent.session.invalid, and a claude-style log with a usage line but a non-numeric cacheWrite still does (the function half fails before)', async () => {
    const { sessionMetaProblems: fn } = await import(u(S, 'harness/prompt-layout.mjs').slice(1, -1));
    const quiet = fn({ costUsd: null }, { reportsCost: false, reportsUsage: false });
    const loud = fn({ costUsd: null }, { reportsCost: false, reportsUsage: true });
    const a = end('n4-a', 'agent finished; nothing else was printed', ON, evF('n4a'), 'agy');
    const b = end('n4-b', logOf({ type: 'assistant', message: { id: 'q', usage: { input_tokens: 1 } } }, { type: 'result', subtype: 'success', total_cost_usd: 0.1, usage: { input_tokens: 4, cache_creation_input_tokens: 'x', cache_read_input_tokens: 5 } }), ON, evF('n4b'));
    const inv = b.ev.filter((e) => e.type === 'agent.session.invalid');
    return [quiet.length === 0 && loud.some((x) => /cacheRead/.test(x)) && ends(a.ev).length === 1 && !a.ev.some((e) => e.type === 'agent.session.invalid') && inv.length === 1 && /cacheWrite/.test(inv[0].msg), J({ quiet, loud, a: a.ev.map((e) => e.type), inv: inv.map((e) => e.msg), t: b.text })];
  });

  await guard('3.40 (n3) the digest lines: "$ per finished task, 7 days" and "start-up tokens (first call), median by role" from fixture events, and none without data (fails before: no function)', async () => {
    const { sessionCostLines } = await import(u(S, 'harness/digest.mjs').slice(1, -1));
    const now = Date.parse('2026-12-08T12:00:00Z');
    const at = (d) => new Date(now - d * 86400000).toISOString();
    const se = (d, role, cost, total) => ({ type: 'agent.session.end', ts: at(d), agent: 'x', meta: { role, costUsd: cost, ...(total ? { firstCall: { input: 1, cacheWrite: 1, cacheRead: total - 2, total } } : {}) } });
    const ev = [se(1, 'builder', 1, 60000), se(2, 'builder', 2, 70000), se(3, 'director', 3, 40000), se(20, 'builder', 100, 999999),
      { type: 'task.done', ts: at(1), task: 'T-1', agent: 'x' }, { type: 'task.done', ts: at(2), task: 'T-2', agent: 'x' }, { type: 'task.done', ts: at(2), task: 'T-2', agent: 'x' }];
    const lines = sessionCostLines(ev, now);
    const none = sessionCostLines([{ type: 'task.start', ts: at(1), task: 'T-1' }], now);
    const dg = probeDigest(ON, k1Events, 'n3d');
    const t = dg.j?.text || '';
    return [/per finished task, 7 days: \$2\.00/.test(t) && /start-up tokens \(first call\), median by role: builder 60000/.test(t) && lines.length === 2 && /^\$ per finished task, 7 days: \$3\.00\b/.test(lines[0]) && /^start-up tokens \(first call\), median by role: /.test(lines[1]) && /builder 65000/.test(lines[1]) && /director 40000/.test(lines[1]) && none.length === 0, J({ lines, none, dg: t.slice(-400), e: dg.text })];
  });

  await guard('3.40 (n-off) with both switches off the session end has exactly today\'s meta keys (no firstCall), no agent.session.invalid is written even for a broken cost, and the digest has neither new line (holds before and after)', async () => {
    const a = end('noff-a', logOf(usage(3, 60000, 7000), { ...result(0), total_cost_usd: 'abc' }), OFF, evF('noff'));
    const keys = Object.keys(ends(a.ev)[0]?.meta || {});
    const d = probeDigest(OFF, k1Events, 'noff-d');
    const text = d.j?.text || '';
    return [ends(a.ev).length === 1 && !keys.includes('firstCall') && !a.ev.some((e) => e.type === 'agent.session.invalid') && keys.includes('costUsd') && keys.includes('cacheRead') && text.length > 0 && !/per finished task|start-up tokens|Overseer interventions/.test(text), J({ keys, text: text.slice(0, 300), t: d.text })];
  });

  await guard('3.40 (n-i1) ADVERSARIAL: with the switch on, a session end with a broken usage block is still in events.jsonl with the same meta.outcome as with the switch off, and the task\'s no-work count is the same', async () => {
    const BAD = logOf({ type: 'assistant', message: { id: 'b1', usage: { input_tokens: 'x', cache_creation_input_tokens: null, cache_read_input_tokens: { a: 1 } } } }, { type: 'result', subtype: 'success', total_cost_usd: 'abc', usage: { input_tokens: 'many' } });
    const off = end('ni1-a', BAD, OFF, evF('ni1off'));
    const on = end('ni1-a', BAD, ON, evF('ni1on'));
    const { noWorkInARow } = await import(u(S, 'harness/session-outcome.mjs').slice(1, -1));
    const strip = (o) => { const { ms, ...rest } = o || {}; return rest; };
    const oOff = ends(off.ev)[0]?.meta?.outcome; const oOn = ends(on.ev)[0]?.meta?.outcome;
    const cOff = noWorkInARow('T-1', off.ev).n; const cOn = noWorkInARow('T-1', on.ev).n;
    return [ends(on.ev).length === 1 && ends(off.ev).length === 1 && oOn && JSON.stringify(strip(oOn)) === JSON.stringify(strip(oOff)) && cOn === cOff && cOn === 1, J({ oOff, oOn, cOff, cOn, t: on.text })];
  });

  // ---- K2 ----
  const { interventions, interventionsLine } = await import(u(S, 'harness/autonomy.mjs').slice(1, -1));
  const T0 = Date.parse('2026-12-07T03:00:00Z');
  const ev = (s, type, agent, extra = {}) => ({ type, agent, ts: new Date(T0 + s * 1000).toISOString(), ...extra });
  const isPerson = (x) => ['sam', 'line-producer', 'unity-train', 'budget', 'breaker'].includes(x); // the harness's job names pass for people by shape
  const win = { from: T0 - 1000, to: T0 + 86400000, overseers: ['pat'], isPersonName: isPerson };

  await guard('3.40 (k1) interventions(): the counted kinds by a person or the overseer are counted; the same actor and kind within 120 s is ONE; lane and track assignments are counted apart as hand routings; other kinds, other actors and events outside the range are not (fails before: no function)', async () => {
    const list = [
      ev(0, 'task.train.hold', 'sam', { task: 'T-1' }), ev(30, 'task.train.hold', 'sam', { task: 'T-2' }), ev(200, 'task.train.hold', 'sam', { task: 'T-3' }),
      ev(10, 'task.dropped', 'pat', { task: 'T-4' }), ev(20, 'decision', 'pat', { meta: { action: 'train decide' } }), ev(25, 'decision', 'pat', { meta: { action: 'task-lane' } }),
      ev(40, 'task.lane', 'pat'), ev(50, 'task.lane', 'pat'), ev(400, 'task.track', 'pat'),
      ev(60, 'task.note', 'sam'), ev(70, 'task.dropped', 'opus-1'), ev(80, 'task.dropped', 'builder-1'), ev(-5000, 'task.dropped', 'pat'),
    ];
    const r = interventions(list, win);
    return [r && r.count === 4 && r.routings === 2, J(r)];
  });

  await guard('3.40 (k2) the harness\'s own jobs are not counted, even under a person\'s shell name: the janitor and the lanes refresh (kinds outside the list), an event a harness process wrote in an agent\'s name (meta.onBehalf), and the system actors and the jobs that write under their own names: line producer, a train, the budget and the breaker (fails before: no function)', async () => {
    const list = [
      ev(0, 'janitor.run', 'sam', { meta: { auto: true } }), ev(5, 'lanes.refresh.ok', 'sam'), ev(6, 'lanes.pruned', 'sam'),
      ev(10, 'task.train.hold', 'sam', { task: 'T-1', meta: { onBehalf: 'train' } }), ev(20, 'task.train.hold_lifted', 'train'), ev(30, 'task.dropped', 'supervisor'), ev(40, 'task.hold', 'watchdog'), ev(41, 'task.lane', 'line-producer'), ev(42, 'task.train.hold', 'unity-train'), ev(43, 'task.hold', 'budget'), ev(44, 'task.hold', 'breaker'),
      ev(500, 'task.hold', 'sam', { task: 'T-5' }),
    ];
    const r = interventions(list, win);
    return [r && r.count === 1 && r.routings === 0, J(r)];
  });

  await guard('3.40 (k3) the digest line reads "Overseer interventions: N yesterday (7-day mean M); hand routings: K" from fixture events, is left out when the log does not reach back to the start of yesterday, and appears in the digest only with STUDIO_INTERVENTIONS on (fails before: no function)', async () => {
    const now = Date.parse('2026-12-08T12:00:00Z');
    const d = (days, h) => new Date(Date.parse('2026-12-08T00:00:00Z') - days * 86400000 + h * 3600000).toISOString();
    const list = [
      { type: 'task.start', agent: 'x', ts: d(7, 0.5) },
      { type: 'task.dropped', agent: 'sam', ts: d(1, 1) }, { type: 'task.train.release', agent: 'sam', ts: d(1, 3) }, { type: 'task.dropped', agent: 'pat', ts: d(1, 5) },
      { type: 'task.lane', agent: 'pat', ts: d(1, 6) }, { type: 'task.lane', agent: 'pat', ts: d(1, 9) }, { type: 'task.hold', agent: 'sam', ts: d(5, 2) },
      { type: 'task.dropped', agent: 'sam', ts: d(0, 1) },
    ];
    const line = interventionsLine(list, { now, zone: 'UTC', overseers: ['pat'], isPersonName: isPerson });
    const short = interventionsLine(list.filter((e) => e.ts >= d(1, 0)), { now, zone: 'UTC', overseers: ['pat'], isPersonName: isPerson });
    const dg = probeDigest({ STUDIO_INTERVENTIONS: '1', STUDIO_TZ: 'UTC' }, list.map((e) => (e.agent === 'sam' || e.agent === 'pat' ? { ...e, agent: 'sam' } : e)), 'k3');
    return [line === 'Overseer interventions: 3 yesterday (7-day mean 0.6); hand routings: 2' && short === '' && /Overseer interventions: \d+ yesterday/.test(dg.j?.text || ''), J({ line, short, dg: dg.j?.text?.slice(-300), t: dg.text })];
  });

  await guard('3.40 (k-off) with STUDIO_INTERVENTIONS off the digest has no interventions line and nothing in the harness reads the switch outside the digest (the no-line half holds before and after; the switch-read half fails before)', async () => {
    const d = probeDigest({ STUDIO_INTERVENTIONS: 'off' }, [dayEv(1, 'task.dropped', 'sam'), dayEv(7.5, 'task.start', 'x')], 'koff');
    const hits = [];
    const walk = (p) => { for (const f of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, f.name); if (f.isDirectory()) walk(q); else if (/\.mjs$/.test(f.name) && /STUDIO_INTERVENTIONS/.test(fs.readFileSync(q, 'utf8'))) hits.push(path.relative(S, q).split(path.sep).join('/')); } };
    walk(path.join(S, 'harness'));
    return [!/Overseer interventions/.test(d.j?.text || 'x') && d.j?.text && hits.length === 1 && hits[0] === 'harness/digest.mjs', J({ hits, t: d.text })];
  });

  await guard('3.40 (k-i1) ADVERSARIAL: the count reads events only; a train hold then release gives the same results, state and events with STUDIO_INTERVENTIONS on and off, and no decision path consults interventions()', async () => {
    const run = (env, name) => {
      writeIn(S, '.studio/train/queue.json', JSON.stringify([{ task: 'T-1', head: 'abc', branch: 'b' }]));
      fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true });
      const r = probe(`import { holdLane, releaseLane, hasHold } from ${u(S, 'harness/train-hold.mjs')};
const h = await holdLane(process.cwd(), { task: 'T-1', why: 'proof', by: 'sam', env: process.env });
const held = hasHold(process.cwd(), 'T-1');
const rel = await releaseLane(process.cwd(), { task: 'T-1', by: 'sam', env: process.env });
console.log(JSON.stringify({ h, held, rel, after: hasHold(process.cwd(), 'T-1') }));`, env, evF(name));
      return { ...r, types: eventsOf(evF(name))().map((e) => e.type) };
    };
    const off = run(OFF, 'ki1off');
    const on = run({ STUDIO_INTERVENTIONS: '1' }, 'ki1on');
    const users = [];
    const walk = (p) => { for (const f of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, f.name); if (f.isDirectory()) walk(q); else if (/\.mjs$/.test(f.name) && /\binterventions(Line)?\(/.test(fs.readFileSync(q, 'utf8'))) users.push(path.relative(S, q).split(path.sep).join('/')); } };
    walk(path.join(S, 'harness'));
    const same = off.j && JSON.stringify(off.j) === JSON.stringify(on.j) && off.types.join() === on.types.join();
    return [same && off.j.held === true && off.j.after === false && off.j.h.ok && off.j.rel.ok && users.every((x) => ['harness/autonomy.mjs', 'harness/digest.mjs'].includes(x)) && users.length === 2, J({ off: off.j, on: on.j, offT: off.types, onT: on.types, users, t: off.text })];
  });

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
