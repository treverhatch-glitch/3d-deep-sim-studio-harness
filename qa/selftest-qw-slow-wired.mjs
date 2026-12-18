/**
 * qa/selftest-qw-slow-wired.mjs: H-1218f through the real rules gate (unit qw-slow-wired). In a studio copy with its
 * own events file and a stand-in engine repo, the parts run in parallel by the real parts runner:
 *   a part that runs past the limit once is run again alone and the gate is green (it judged no lane before);
 *   a part that never ends leaves no verdict, and that is an alert the Communicator routes to the orchestrator;
 *   a limit the studio did not set is scaled by the machine's load, and says so.
 * Stand-in programs are node files. Needs git.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

const J = (x) => JSON.stringify(x);

export async function selftest({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const T = path.join(tmpRoot, `slow-wired-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const st = studio({ dir, T, g, ident });
  const repo = engineRepo({ T, g });
  await once({ st, repo, guard });
  await stuck({ st, repo, guard });
  await loaded({ st, repo, guard });
}

/** The studio copy: harness, its own git, an events file, probes run as node files in it. */
function studio({ dir, T, g, ident }) {
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(T, 'studio');
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) {
    fs.rmSync(path.join(S, x), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(S, '.studio', 'locks'), { recursive: true });
  const setGame = (j) => write(S, 'studio/game.json', `${JSON.stringify(j, null, 2)}\n`);
  setGame({ engines: {} });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-slow.jsonl');
  const env = {
    ...clean, ...ident, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_WATCHDOG: 'off',
    STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_OWNER_KEY: path.join(T, 'no-key.pem'),
    CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const u = fileUrlOf(S);
  let n = 0;
  const probe = (code, extra = {}, timeout = 300000) => {
    const f = path.join(S, `.probe-slow-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...env, ...extra }, encoding: 'utf8', timeout });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _err: String(r.stderr || '').slice(-1500) }; } catch (e) { return { _raw: `${e.message}: ${out(r).slice(-2500)}` }; }
  };
  const events = () => { try { return fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };
  const sig = (name) => events().filter((e) => e.type === `signal.${name}`);
  return { S, env, u, probe, events, sig, setGame };
}

/** A stand-in engine repo: three systems, one test part each; a lane makes its system slow once, or stuck. */
function engineRepo({ T, g }) {
  const stub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const filter = process.argv[2] || 'ALL';
const here = path.dirname(fileURLToPath(import.meta.url));
const systems = fs.readdirSync(path.join(process.cwd(), 'Sim'));
const pick = filter === 'ALL' ? systems : systems.filter((s) => filter.split('|').some((f) => f.trim() === 'Category=' + s));
let wait = false;
for (const s of pick) {
  const src = fs.readFileSync(path.join(process.cwd(), 'Sim', s, s + '.cs'), 'utf8');
  console.log('  Passed ' + s + 'Tests.Charge [1 ms]');
  if (src.includes('STUCK')) wait = true;
  const mark = path.join(here, 'once-' + s + '.mark');
  if (src.includes('SLOWONCE') && !fs.existsSync(mark)) { fs.writeFileSync(mark, 'ran'); wait = true; }
}
if (wait) setTimeout(() => process.exit(0), 120000); else process.exit(0);
`);
  const R = path.join(T, 'repo');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main');
  for (const s of ['Bank', 'Fees', 'Move']) write(R, `Sim/${s}/${s}.cs`, `class ${s} { }\n`);
  g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  const heads = {};
  const lanes = [['feat/once', 'Bank', 'SLOWONCE'], ['feat/stuck', 'Move', 'STUCK'], ['feat/fees', 'Fees', 'int a;'], ['feat/move', 'Move', 'int b;'], ['feat/bank', 'Bank', 'int c;']];
  for (const [br, sys, body] of lanes) {
    const f = `Sim/${sys}/${sys}.cs`; const t = `class ${sys} { ${body} }\n`;
    g(R, 'checkout', '-q', '-B', br, 'port/main'); write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br);
    heads[br] = g(R, 'rev-parse', br).stdout.trim();
  }
  g(R, 'checkout', '-q', 'port/main');
  const node = fwd(process.execPath);
  const rules = (extra = {}) => ({ test: `"${node}" "${fwd(stub)}" ALL`, focus: { test: `"${node}" "${fwd(stub)}" "{filter}"`,
    map: [{ match: '^Sim/(\\w+)/', filter: 'Category=$1' }], split: true, splitMax: 3, splitGb: 0.01, fullEveryHours: 24 }, ...extra });
  const lane = (b) => ({ task: b.slice(5), branch: b, head: heads[b] });
  return { R, rules, lane, tip: g(R, 'rev-parse', 'port/main').stdout.trim(), mark: path.join(T, 'once-Bank.mark') };
}

const gateCode = ({ u, R, tip }, lanes, id) => `import { rulesConfig, rulesGate } from ${u('harness/engine-rules.mjs')};
import { chainOnTarget } from ${u('harness/unity-train.mjs')};
const cfg = rulesConfig('unity', { root: process.cwd() }); const repo = ${J(R)}; const logs = [];
const r = rulesGate({ engine: 'unity', repo, tip: ${J(tip)}, lanes: ${J(lanes)}, cfg, from: [repo], root: process.cwd(), id: ${J(id)}, owe: true,
  log: (m) => logs.push(String(m)), chain: (t, ls) => chainOnTarget(repo, t, ls, ${J(id.replace(/\W/g, ''))}, 'unity') });
console.log(JSON.stringify({ kept: r.kept.map((l) => l.task), dropped: r.dropped.map((d) => d.lane.task), skipped: Boolean(r.skipped), ran: r.ran, green: Boolean(r.green), timedOut: Boolean(r.timedOut), why: r.why, logs }));`;
const engineOf = (repo, rules) => ({ engines: { unity: { land: 'node -e "process.exit(0)"', target: 'port/main', cwd: fwd(repo.R), timeoutMin: 5, batchMax: 3, rules } } });

/** A + B: the part runs past the limit once; alone it is quick. The gate is green and the land run is told so. */
async function once({ st, repo, guard }) {
  st.setGame(engineOf(repo, repo.rules({ timeoutMin: 0.2 })));
  const r = st.probe(gateCode({ u: st.u, ...repo }, [repo.lane('feat/once'), repo.lane('feat/fees'), repo.lane('feat/move')], '20261218-011822-1'));
  const fr = st.sig('rules_finish_run');
  await guard('H-1218f A+B (the real gate): one part of three runs past the limit; the two green parts are kept, it runs once more alone and passes, and the gate is green for the lane, so the land run is told the rules are green (fails before: "the rules check timed out on the batch ... so it judges no lane", no green)', () => [
    r.green === true && r.ran === true && !r.skipped && !r.timedOut && (r.kept || []).includes('once') && !/judges no lane/.test(String(r.why || '')) && fs.existsSync(repo.mark)
      && (r.logs || []).some((l) => /1 of 3 part\(s\) ran out of time: Category=Bank/.test(l) && /The 2 green part\(s\) are kept/.test(l))
      && (r.logs || []).some((l) => /the second run is green/.test(l)) && fr.length === 1 && fr[0].meta.result === 'pass' && fr[0].meta.parts[0] === 'Category=Bank'
      && fr[0].meta.train === '20261218-011822-1' && fr[0].meta.kept === 2 && !st.sig('rules_timeout').length,
    J({ r: { ...r, logs: (r.logs || []).slice(-14), _err: undefined }, raw: r._raw, err: String(r._err || '').slice(-600), fr: fr.map((e) => e.meta) })]);
  const notices = (() => { try { return fs.readFileSync(path.join(st.S, '.studio', 'comm', 'notices.jsonl'), 'utf8'); } catch (e) { return e.code; } })();
  await guard('H-1218f A (the real gate): the Communicator has one notice of the settled check: the part, the limit it passed, and that the land run does not repeat the rules tests', () => [
    /rules-finish:unity:20261218-011822-1/.test(notices) && /Category=Bank ran past the 0\.2 min limit/.test(notices) && /does not repeat the rules tests/.test(notices), notices]);
}

/** C: the part never ends: no verdict, and an alert that reaches the orchestrator. */
async function stuck({ st, repo, guard }) {
  st.setGame(engineOf(repo, repo.rules({ timeoutMin: 0.15 })));
  const id = '20261218-051938-2';
  const r = st.probe(gateCode({ u: st.u, ...repo }, [repo.lane('feat/stuck'), repo.lane('feat/fees'), repo.lane('feat/bank')], id));
  const al = st.sig('rules_timeout');
  await guard('H-1218f C (the real gate): a part that times out alone too leaves the check without a verdict; the reason says it ran again and timed out again, and one rules_timeout signal names the train, the part and the 2 of 3 green parts (fails before: a log line only)', () => [
    r.skipped === true && r.timedOut === true && !r.green && /timed out on the batch/.test(String(r.why)) && /run again by itself for up to 0\.15 min, timed out again/.test(String(r.why))
      && al.length === 1 && al[0].meta.train === id && al[0].meta.parts[0] === 'Category=Move' && al[0].meta.kept === 2 && al[0].meta.total === 3 && al[0].meta.again === true
      && /Rules check of train 20261218-051938-2 \(unity\) timed out after 0\.15 min on Category=Move, and again when run alone/.test(al[0].msg) && /the land run runs every rules test itself/.test(al[0].msg),
    J({ r: { ...r, logs: (r.logs || []).slice(-10), _err: undefined }, raw: r._raw, err: String(r._err || '').slice(-600), al })]);
  const a = st.probe(`import { alertsNow, routeAlert } from ${st.u('harness/communicator.mjs')};
const now = Date.now();
const ev = ${J(al[0] || { type: 'none' })};
const f = { now, events: [{ ...ev, ts: new Date(now - 1000).toISOString() }], workers: [], stopFiles: [], blockers: [], crewPaused: [], queue: [], held: [], needs: [], asks: [], sup: {}, line: null };
const a = alertsNow(f).filter((x) => /^rules-timeout:/.test(x.key));
console.log(JSON.stringify({ a, route: a[0] ? routeAlert(a[0]) : null }));`);
  await guard('H-1218f C: the Communicator turns the signal into an alert for the orchestrator, keyed by the train, so it is posted at once and not once per pass (fails before: no alert of a rules-check timeout)', () => [
    a.a?.length === 1 && a.a[0].key === `rules-timeout:${id}` && J(a.route) === '["orchestrator"]' && /timed out after 0\.15 min on Category=Move/.test(a.a[0].text), J({ a, raw: a._raw })]);
}

/** D: no limit set by the studio: a busy machine scales it, and the run says so. */
async function loaded({ st, repo, guard }) {
  st.setGame(engineOf(repo, repo.rules()));
  const busy = st.probe(gateCode({ u: st.u, ...repo }, [repo.lane('feat/fees'), repo.lane('feat/move')], '20261218-060000-3'), { STUDIO_TEST_CPU_BUSY: '0.95' });
  const sl = st.sig('rules_limit');
  await guard('H-1218f D (the real gate): with no rules.timeoutMin set and a CPU 95% busy, the check\'s limit is the default 30 min x the load factor 2.8 = 84 min, said in the log and in rules_limit; the check itself is green (fails before: 30 min under any load)', () => [
    busy.green === true && (busy.logs || []).some((l) => /time limit 84 min, not 30: the default 30 min, x 2\.8 for the machine's load now \(CPU 95% busy/.test(l))
      && sl.length >= 1 && sl[0].meta.min === 84 && sl[0].meta.baseMin === 30 && sl[0].meta.load === 2.8 && sl[0].meta.train === '20261218-060000-3',
    J({ busy: { ...busy, logs: (busy.logs || []).slice(-8), _err: undefined }, raw: busy._raw, sl: sl.map((e) => e.meta) })]);
  st.setGame(engineOf(repo, repo.rules({ limits: false })));
  const n0 = st.sig('rules_limit').length;
  const off = st.probe(gateCode({ u: st.u, ...repo }, [repo.lane('feat/fees'), repo.lane('feat/bank')], '20261218-070000-4'), { STUDIO_TEST_CPU_BUSY: '0.95' });
  await guard('H-1218f D: rules.limits false turns the sizing off: the same busy machine leaves the limit alone and nothing is said', () => [
    off.green === true && st.sig('rules_limit').length === n0 && !(off.logs || []).some((l) => /time limit/.test(l)), J({ off: { ...off, logs: (off.logs || []).slice(-8), _err: undefined }, raw: off._raw })]);
  st.setGame({ engines: {} });
}
