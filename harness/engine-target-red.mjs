/**
 * harness/engine-target-red.mjs — when the target is red by itself, one task to fix it, once per distinct red.
 *   targetRedTask   the rules check, the daily full land run or the owed full rules run is red on the target alone:
 *                   adds one engine-porter task (unless one for this red is still open) and one warn event
 *   targetRedSeen   a run's evidence: an entry goes when a green run ran all its tests, stays (new redAt) when a run was red
 *                   on one, and goes by age when no run was red on it for engines.<x>.knownRedDays (default 7) and 5 land runs
 *   targetRedLine   the `train status` line for an open task: its age and source; the last train's target check
 *   targetCheckSay  3.20: what a train says when its check of the target alone was red (the page, with the quarantine command)
 * Record: .studio/engine/<engine>-target-red.json, { reds: [{ key, task, at, source, tests, redAt?, runs? }] }. Two lists of
 * test names are the same red when half or more of the shorter list is in the other. STUDIO_ENGINE_TARGET_RED_TASK=off turns it off.
 * Never throws: a task that cannot be filed is one warn event and the train goes on.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { emitEvent } from './event.mjs';
import { isOff } from './helpers.mjs';
import { readJson, writeJson } from './fsafe.mjs';

const fileOf = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-target-red.json`);
const load = (root, engine) => { const j = readJson(fileOf(root, engine), {}); return Array.isArray(j.reds) ? j.reds : []; };
const save = (root, engine, reds) => writeJson(fileOf(root, engine), { reds });
export const taskOpen = (root, id) => { try { return new RegExp(`^[-*]\\s+\\[[^xX]\\]\\s+\\*\\*${id}\\*\\*`, 'm').test(fs.readFileSync(path.join(root, 'studio', 'NEXT.md'), 'utf8').replace(/\r\n/g, '\n')); } catch { return true; } };
const same = (a, b) => { if (!a.tests.length || !b.tests.length) return a.key === b.key; const s = new Set(b.tests); return a.tests.filter((t) => s.has(t)).length * 2 >= Math.min(a.tests.length, b.tests.length); };

/** 3.41 (e) STUDIO_FULL_RED_LANES: the lanes landed since the last green full run (`landed`, unity-train fullRedLanes), newest first, and per failing class the ones tied to it. */
const landedSay = (l) => `${l.lanes.length ? `Lanes landed since the last green full run, newest first (who to ask, not a verdict):\n${l.lanes.map((x) => `- ${x.task} (${x.agent || 'agent not recorded'}, landed as ${String(x.head).slice(0, 8)} at ${String(x.at).slice(0, 16)})`).join('\n')}\nBy failing class:\n${Object.entries(l.byClass).map(([c, t]) => `- ${c}: ${t.length ? `changed by ${t.join(', ')}` : `nothing narrows it (any of the ${l.lanes.length})`}`).join('\n')}` : 'No lane landed since the last green full run.'}\n`;
export function targetRedTask(root, { engine = 'unity', target = 'the target', source, tests = [], why = '', train = '', landed = null } = {}) {
  try {
    if (isOff(process.env.STUDIO_ENGINE_TARGET_RED_TASK)) return null;
    const names = [...new Set((tests || []).map(String))].sort().slice(0, 40);
    const first = String(why || '').split('\n')[0].slice(0, 160);
    const now = { key: names.length ? names.join('\n') : `${source} ${first}`, tests: names };
    const reds = load(root, engine).filter((r) => taskOpen(root, r.task));
    const hit = reds.find((r) => same(now, { key: r.key, tests: r.tests || [] }));
    if (hit) { if (names.length) { hit.tests = names; hit.key = now.key; } hit.redAt = new Date().toISOString(); hit.runs = 0; save(root, engine, reds); return { task: hit.task, already: true }; }
    const title = (names.length ? `Fix: ${target} is red by itself on ${names.length} rule test(s): ${names[0]}` : `Fix: ${target} is red by itself: the rules check fails to build`).slice(0, 200);
    const task = path.join(path.dirname(fileURLToPath(import.meta.url)), 'task.mjs');
    const r = spawnSync(process.execPath, [task, 'add', title, '--role', 'engine-porter', '--priority', 'P1', '--track', `engine:${engine}`, '--agent', process.env.STUDIO_PRODUCER_NAME || 'producer'], { windowsHide: true, cwd: root, encoding: 'utf8', timeout: 60000 });
    const id = /"id":\s*"([A-Z]+-\d+)"/.exec(String(r.stdout || ''))?.[1];
    if (!id) throw new Error(String(r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0].slice(0, 200));
    const note = `${target} is red by itself (${source}, ${train || 'no train id'}). No branch is blamed${landed ? ' by this run' : ''}. ${names.length} failing test(s):\n${names.map((n) => `- ${n}`).join('\n')}\n${first}\n${landed ? landedSay(landed) : ''}`;
    try { fs.mkdirSync(path.join(root, 'studio', 'handoffs'), { recursive: true }); fs.appendFileSync(path.join(root, 'studio', 'handoffs', `${id}.md`), `\n## ${new Date().toISOString()} (target red)\n${note}`); } catch { /* the event has it */ }
    save(root, engine, [...reds, { ...now, task: id, at: new Date().toISOString(), source }]);
    emitEvent({ type: `task.train.${engine}.target_red_task`, agent: 'engine-train', to: 'producer', status: 'warn', task: id, track: `engine:${engine}`, msg: `${id} filed: ${target} is red by itself (${source}${train ? `, ${train}` : ''}) on ${names.length} test(s). ${note.slice(0, 300)}`.slice(0, 600), meta: { task: id, source, train, tests: names, ...(landed ? { landed } : {}) } });
    return { task: id };
  } catch (e) {
    try { emitEvent({ type: `task.train.${engine}.target_red_task`, agent: 'engine-train', to: 'producer', status: 'warn', msg: `${target} is red by itself (${source}) but no fix task was filed: ${String(e?.message || e).slice(0, 200)}. Add one by hand.`, meta: { source, train, tests: (tests || []).slice(0, 40), failed: true } }); } catch { /* the train goes on */ }
    return null;
  }
}

const DAY = 86400000;
const MIN_RUNS = 5;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * One run's evidence. green: the run passed. all: it ran every test (a full run). ran: names it ran (a by-name run). red: the
 * names it failed. count: false for a run that is not a land run (it adds nothing to the age road). days: knownRedDays.
 * Returns the cleared entries ({ task, tests, reason }); each leaves one event.
 */
export function targetRedSeen(root, engine, { source = 'a run', green = false, all = false, ran = [], red = [], count = true, days = 7, now = Date.now() } = {}) {
  try {
    const reds = load(root, engine);
    if (!reds.length) return [];
    const seen = new Set((ran || []).map(String)); const bad = new Set((red || []).map(String));
    const limit = (Number(days) > 0 ? Number(days) : 7) * DAY;
    const gone = [];
    const kept = reds.filter((r) => {
      const tests = r.tests || [];
      if (tests.some((t) => bad.has(t))) { r.redAt = new Date(now).toISOString(); r.runs = 0; return true; }
      if (green && (all || (tests.length && tests.every((t) => seen.has(t))))) { gone.push({ r, reason: `${all ? 'every test' : `its ${tests.length} test(s)`} ran and passed in ${source} on ${dayOf(now)}` }); return false; }
      if (count) r.runs = (Number(r.runs) || 0) + 1;
      const since = Date.parse(r.redAt || r.at) || now;
      if ((r.runs || 0) >= MIN_RUNS && now - since >= limit) { gone.push({ r, reason: `not red in ${r.runs} runs since ${dayOf(since)}` }); return false; }
      return true;
    });
    save(root, engine, kept);
    for (const { r, reason } of gone) emitEvent({ type: `task.train.${engine}.target_red_cleared`, agent: 'engine-train', to: 'producer', status: 'ok', task: r.task, track: `engine:${engine}`, msg: `The known red for ${r.task} (${r.source}, ${(r.tests || []).length} test(s)) is cleared: ${reason}. If its fix task has nothing left to fix, close it.`.slice(0, 600), meta: { task: r.task, source: r.source, tests: (r.tests || []).slice(0, 40), reason } });
    return gone.map(({ r, reason }) => ({ task: r.task, tests: r.tests || [], reason }));
  } catch { return []; /* kept until next time */ }
}

export function targetRedLine(root, engine, last = null) {
  const L = [];
  try { const r = load(root, engine).find((x) => taskOpen(root, x.task)); if (r) L.push(`Target red: ${r.task} (${(r.tests || []).length} test(s), from ${r.source}, ${Math.max(0, Math.floor((Date.now() - Date.parse(r.at)) / DAY))} day(s) old, since ${String(r.at).slice(0, 16)}${r.redAt ? `, last red ${String(r.redAt).slice(0, 10)}` : ''})`); } catch { /* none */ }
  if (last?.targetCheck?.say) L.push(`Last train's check of the target alone: ${last.targetCheck.say}`);
  return L.join('\n');
}

/** The quarantine command a person runs for these tests (harness/engine-quarantine.mjs). */
export const quarantineCommand = (engine, tests, task) => tests.map((t) => `npm run engine -- quarantine add --engine ${engine} --test "${t}" --why "red on the target alone"${task ? ` --task ${task}` : ''} --by <you>`).join('\n');

/** 3.20: the check of the target alone was red: the fix task (once per red), and the texts for the log, the event and the page. */
export function targetCheckSay(root, { engine, target, tests, others = [], lanes = [], train, past = false, landed = null }) {
  const filed = targetRedTask(root, { engine, target, source: 'blame', tests, why: `a run of the red's tests by name on ${target} alone is red`, train, landed });
  const task = filed?.task || null;
  const names = `${tests.slice(0, 3).join(', ')}${tests.length > 3 ? ', ...' : ''}`;
  const line = `${target} alone (no branch) is red on ${names}: no lane is handed back for ${tests.length === 1 ? 'it' : 'them'}${task ? ` (fix task ${task}${filed.already ? ', already open' : ''})` : ''}`;
  const next = past ? 'the batch lands again with them quarantined for this train (engines.' + engine + '.targetRed "past")' : `${lanes.join(', ')} stay queued until ${target} moves or the test(s) are quarantined (engines.${engine}.targetRed "stop")${others.length ? `; ${others.slice(0, 3).join(', ')} (red with the lanes, not on the target) ${others.length === 1 ? 'was' : 'were'} not judged` : ''}`;
  const page = `${line}. ${next}. To let lanes land past ${tests.length === 1 ? 'it' : 'them'} until the fix lands (owner-level):\n${quarantineCommand(engine, tests.slice(0, 5), task)}`;
  return { task, line: `${line}; ${next}`, page };
}
