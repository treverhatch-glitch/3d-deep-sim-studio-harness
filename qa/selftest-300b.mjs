/**
 * qa/selftest-300b.mjs — 3.00 (b): engine tasks get their lane from the engine's repository, a lane is checked when it is
 * set, the parts of a split take their parent's track, priority and lane, a planner sets its parts' lanes and nothing
 * else, a finished split's parent closes by itself, and a builder lane under studio/ still works in the main checkout.
 * A studio copy (no Bible, plain gates, no lane copies) and a made-up engine repository with a target branch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest300B({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(tmpRoot, `300b-studio-${process.pid}`);
  const E = path.join(tmpRoot, `300b-engine-${process.pid}`);
  const evFile = path.join(S, '.studio', 'events-300b.jsonl');
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_WORKTREES: 'off', STUDIO_DONE_NOOP: 'allow', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_LANDING_BUILD: 'off', STUDIO_TRAIN: 'off', STUDIO_GAME: 'demo',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-300b-${process.pid}.pem`), STUDIO_VERIFY_KEY_DIR: path.join(tmpRoot, `verify-keys-300b-${process.pid}`),
    CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '', AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S,
  };
  const evs = eventsOf(evFile);
  const task = (args, env = {}) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...args], { windowsHide: true, cwd: S, env: { ...base, ...env }, encoding: 'utf8', timeout: 300000 });
  const idOf = (r) => (out(r).match(/"id":\s*"(T-\d+)"/) || [])[1];
  const added = (id) => evs().filter((e) => e.type === 'task.added' && e.task === id).pop()?.meta || {};
  const holds = () => { try { return JSON.parse(fs.readFileSync(path.join(S, 'studio', 'task-holds.json'), 'utf8')).tasks || {}; } catch { return {}; } };
  const rec = (id) => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'engine', 'tasks.json'), 'utf8'))[id] || {}; } catch { return {}; } };
  const done = () => { try { return fs.readFileSync(path.join(S, 'studio', 'DONE.md'), 'utf8'); } catch { return ''; } };
  const lineOf = (id) => fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8').split('\n').find((l) => l.includes(`**${id}**`)) || '';

  try {
    // ---- the engine repository: its tree is what an engine lane is read against ----
    fs.mkdirSync(E, { recursive: true });
    g(E, 'init', '-q', '-b', 'port/main');
    for (const f of ['Assets/Scripts/Boats/BoatPanel.cs', 'Assets/Scripts/Boats/BoatPanel.cs.meta', 'Assets/Scripts/Fees/FeeTable.cs', 'Assets/Art/Hull.png']) write(E, f, `${f}\n`);
    g(E, 'add', '-A'); g(E, 'commit', '-qm', 'engine');
    // ---- the studio: a web game whose folders share names with the engine's ----
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/handoffs', 'studio/bible', 'studio/references/anchors.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
    write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', folder: E.split(path.sep).join('/') } } }, null, 2)}\n`);
    write(S, 'studio/gates.json', `${JSON.stringify({ gates: [{ id: 'secrets', command: 'node scripts/secret-scan.mjs', required: true, lite: true }] }, null, 2)}\n`);
    for (const f of ['game/demo/ui/panel.ts', 'game/demo/src/clock.ts', 'game/demo/notes/a.md', 'engine/_unity/README.md']) write(S, f, `${f}\n`);
    write(S, 'studio/NEXT.md', '# Studio Task Queue\n\n## IN_PROGRESS\n\n## BACKLOG\n\n## DONE\n');
    write(S, 'studio/DONE.md', '# Done\n');
    g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');

    // ================= a, b: an engine task's lane comes from the engine tree, or none =================
    const a = task(['add', 'Fix BoatPanel in game/demo/ui', '--role', 'builder', '--track', 'engine:unity']);
    const aId = idOf(a);
    const b = task(['add', 'Recolor the sails at dusk', '--role', 'builder', '--track', 'engine:unity']);
    const bId = idOf(b);
    await guard('3.00 (b1) an engine task (track engine:unity) whose title names the class BoatPanel and the web folder game/demo/ui gets the lane Assets/Scripts/Boats/BoatPanel.cs from the engine repository and says so (fails before this fix: it got game/demo/ui, the web game\'s folder)', () => [
      aId && added(aId).lane === 'Assets/Scripts/Boats/BoatPanel.cs' && /inferred Assets\/Scripts\/Boats\/BoatPanel\.cs .*in the unity repository/.test(out(a)),
      JSON.stringify({ a: out(a).slice(-600), meta: added(aId) })]);
    await guard('3.00 (b2) an engine task whose title names nothing in the engine tree gets no lane, and the add says "none guessed: nothing in it names a file, folder or class in the unity repository" (fails before this fix: nothing was said)', () => [
      bId && !added(bId).lane && /none guessed: nothing in it names a file, folder or class in the unity repository/.test(out(b)),
      JSON.stringify({ b: out(b).slice(-600), meta: added(bId) })]);

    // ================= c: a lane is checked when it is set =================
    const c1 = task(['lane', bId, 'engine/_unity/Assets/Scripts', '--by', 'overseer']);
    const lane1 = holds()[bId]?.lane;
    const c2 = task(['lane', bId, 'Assets/Scriptz/Boats', '--by', 'overseer']);
    const c3 = task(['lane', bId, 'Assets/Art/Sails', '--by', 'overseer']);
    const lane3 = holds()[bId]?.lane;
    const c4 = task(['add', 'Port FeeTable rounding', '--role', 'engine-porter', '--track', 'engine:unity', '--lane', 'engine/_unity/Assets/Scripts/Fees']);
    await guard('3.00 (c1) task lane with the main checkout\'s spelling (engine/_unity/Assets/Scripts) is set to Assets/Scripts, as the engine repository has it, and says so; task add --lane is corrected the same way (fails before this fix: the lane was kept as written and matched nothing in the lane copy)', () => [
      c1.status === 0 && lane1 === 'Assets/Scripts' && /main checkout's spelling; in the unity repository \(port\/main\) it is Assets\/Scripts/.test(out(c1)) && added(idOf(c4)).lane === 'Assets/Scripts/Fees',
      JSON.stringify({ c1: out(c1).slice(-500), lane1, c4: out(c4).slice(-500), meta: added(idOf(c4)) })]);
    await guard('3.00 (c2) a lane that matches nothing in the engine tree is kept with a warning naming the nearest real path ("did you mean Assets/Scripts/?"); a new folder under an existing one (Assets/Art/Sails) is accepted as new (fails before this fix: nothing was checked)', () => [
      c2.status === 0 && /no such path in the unity repository \(port\/main\): Assets\/Scriptz\/Boats; did you mean Assets\/Scripts\/\?/.test(out(c2)) && c3.status === 0 && lane3 === 'Assets/Art/Sails' && /is new in the unity repository/.test(out(c3)),
      JSON.stringify({ c2: out(c2).slice(-500), c3: out(c3).slice(-500), lane3 })]);

    // ================= d: web tasks are guessed as before =================
    const d = task(['add', 'Retune the clock in game/demo/src/clock.ts', '--role', 'builder']);
    const d2 = task(['add', 'Tidy the notes', '--role', 'builder', '--lane', 'game/demo/notes']);
    await guard('3.00 (d) a web task still gets its lane from the paths its title names in the main checkout (game/demo/src/clock.ts), and a web lane that exists is set with no note', () => [
      added(idOf(d)).lane === 'game/demo/src/clock.ts' && /inferred game\/demo\/src\/clock\.ts/.test(out(d)) && added(idOf(d2)).lane === 'game/demo/notes' && !/note: --lane/.test(out(d2)),
      JSON.stringify({ d: out(d).slice(-400), d2: out(d2).slice(-400) })]);

    // ================= e: every split road gives its parts the parent's track, priority and lane =================
    const p = task(['add', 'Port the Fees tables', '--role', 'engine-porter', '--track', 'engine:unity', '--priority', 'P0', '--lane', 'Assets/Scripts/Fees']);
    const pId = idOf(p);
    for (const item of ['FeeTable rounding', 'FeeTable refunds']) task(['checklist', pId, 'add', item]);
    const sp = task(['split', pId, '--every', '1', '--by', 'overseer']);
    const kids = holds()[pId]?.split?.children || [];
    const big = task(['add', 'Rebuild the hull shading', '--role', 'builder', '--track', 'engine:unity', '--priority', 'P0', '--lane', 'Assets/Art', '--size', '5']);
    const bigId = idOf(big);
    const plan = (out(big).match(/"split":\s*"(T-\d+)"/) || [])[1];
    const asPlanner = { STUDIO_ROLE: 'planner', STUDIO_LOCK_OWNER: 'planner-1', STUDIO_TASK_PIN: plan || '' };
    const k1 = task(['add', 'Hull shading pass 1', '--role', 'builder', '--split-of', bigId], asPlanner);
    const k2 = task(['add', 'Hull shading pass 2', '--role', 'builder', '--split-of', bigId], asPlanner);
    const [k1Id, k2Id] = [idOf(k1), idOf(k2)];
    const carries = (id, lane) => rec(id).track === 'engine:unity' && /\[P0\]/.test(lineOf(id)) && added(id).lane === lane;
    await guard('3.00 (e1) task split makes parts on the parent\'s engine track, at its priority (P0), each with the parent\'s lane (fails before this fix: the lane given at add was dropped)', () => [
      sp.status === 0 && kids.length === 2 && kids.every((k) => carries(k, 'Assets/Scripts/Fees')),
      JSON.stringify({ sp: out(sp).slice(-400), kids, recs: kids.map(rec), lines: kids.map(lineOf), metas: kids.map(added) })]);
    await guard('3.00 (e2) a size-5 engine task gets a planner split task (meta.splits), and the planner\'s own parts (task add --split-of) take the parent\'s track, priority and lane and are listed on it (fails before this fix: the parts had no track, P1 and no lane)', () => [
      plan && added(plan).splits === bigId && !added(plan).splitOf && [k1Id, k2Id].every((k) => k && carries(k, 'Assets/Art')) && (holds()[bigId]?.split?.children || []).join() === [k1Id, k2Id].join(),
      JSON.stringify({ big: out(big).slice(-300), plan: added(plan), k1: out(k1).slice(-400), recs: [rec(k1Id), rec(k2Id)], metas: [added(k1Id), added(k2Id)], h: holds()[bigId] })]);

    // ================= f: a planner sets its parts' track and lane, and nothing else =================
    const f1 = task(['lane', k1Id, 'Assets/Art/Hull.png', '--by', 'planner-1'], asPlanner);
    const f2 = task(['track', k2Id, 'engine:unity', '--by', 'planner-1'], asPlanner);
    const f3 = task(['lane', bigId, 'Assets/Art/Hull.png', '--by', 'planner-1'], asPlanner);
    const f4 = task(['lane', plan, 'Assets/Art', '--by', 'planner-1'], asPlanner);
    const f5 = task(['lane', aId, 'Assets/Art', '--by', 'planner-1'], asPlanner);
    const f6 = task(['lane', k2Id, 'all', '--by', 'planner-1'], asPlanner);
    const f7 = task(['track', aId, 'web', '--by', 'planner-1'], asPlanner);
    const refused = [f3, f4, f5, f6, f7].every((r) => r.status !== 0 && /Refused/.test(out(r)));
    await guard('3.00 (f) a planner pinned to the split task sets the lane and the track of the parts of the task it splits (fails before this fix: "a launched planner session can\'t set a task\'s lane"), and is still refused for the parent, its own task, any other task, the whole game on a part, and another task\'s track', () => [
      f1.status === 0 && holds()[k1Id]?.lane === 'Assets/Art/Hull.png' && f2.status === 0 && refused && holds()[k2Id]?.lane === undefined,
      JSON.stringify([f1, f2, f3, f4, f5, f6, f7].map((r) => `${r.status}: ${out(r).slice(-200)}`))]);

    // ================= g: the parent of a finished split closes without an owner step; one with work left stays =================
    // A forced done (no owner key here): the part's own checks are not what this judges, its close is.
    const finish = (id, who) => { task(['start', id, '--agent', who]); return task(['done', id, '--agent', who, '--force', '--reason', 'a stand-in part closes on purpose']); };
    const g1 = finish(k1Id, 'builder-g1');
    const g2 = finish(k2Id, 'builder-g2');
    const beforePlan = done().includes(`**${bigId}**`);
    const since = evs().length;
    const g3 = finish(plan, 'planner-g');
    const after = evs().slice(since).filter((e) => e.task === bigId);
    const own = task(['add', 'Port the MapNav costs', '--role', 'engine-porter', '--track', 'engine:unity', '--lane', 'Assets/Scripts']);
    const ownId = idOf(own);
    task(['checklist', ownId, 'add', 'MapNav own item']);
    const ok1 = task(['add', 'MapNav costs part', '--role', 'engine-porter', '--split-of', ownId]);
    finish(idOf(ok1), 'porter-g');
    await guard('3.00 (g) a size split\'s parent closes by itself as "split into <parts>" when its parts and its planner task are done (not before the planner\'s task), with no warning, ask or owner step for it; a parent with an open checklist item of its own stays open (fails before this fix: the parent stayed open for an owner\'s step)', () => [
      [g1, g2, g3].every((r) => r.status === 0) && !beforePlan && new RegExp(`\\*\\*${bigId}\\*\\*.*split into ${k1Id}, ${k2Id}`).test(done())
        && after.some((e) => e.type === 'task.done') && !after.some((e) => ['warn', 'blocked'].includes(e.status) || /^(ask|alert)|owner/.test(e.type)) && !done().includes(`**${ownId}**`) && lineOf(ownId),
      JSON.stringify({ status: [g1, g2, g3].map((r) => r.status), beforePlan, own: lineOf(ownId), g3: out(g3).slice(-300), after: after.map((e) => [e.type, e.status, String(e.msg).slice(0, 120)]) })]);

    // ================= h: a builder lane under studio/ is accepted and works in the main checkout =================
    const h1 = task(['add', 'Write the dock design notes', '--role', 'builder', '--lane', 'studio/design']);
    const hId = idOf(h1);
    const code = `import { claimWantsCopy } from ${JSON.stringify(pathToFileURL(path.join(S, 'harness', 'lane-at-claim.mjs')).href)};
console.log(JSON.stringify(claimWantsCopy({ agent: 'builder-h1', task: ${JSON.stringify(hId || '')}, env: { STUDIO_ROLE: 'builder' } })));`;
    const h2 = spawnSync(process.execPath, ['--input-type=module', '-e', code], { windowsHide: true, cwd: S, env: base, encoding: 'utf8', timeout: 120000 });
    const copy = (() => { try { return JSON.parse(String(h2.stdout).trim().split('\n').pop()); } catch { return null; } })();
    await guard('3.00 (b3) a builder task with the lane studio/design is accepted at add with that lane, and its claim gets no lane copy ("lane studio/design is the board\'s"): it works in the main checkout', () => [
      h1.status === 0 && hId && added(hId).lane === 'studio/design' && copy?.want === false && /lane studio\/design is the board's/.test(copy.why),
      JSON.stringify({ h1: out(h1).slice(-400), meta: added(hId), copy, err: String(h2.stderr).slice(-400) })]);

    await guard('3.00 (b) every spawn in the files this part changes passes windowsHide: true', () => {
      const bad = [];
      for (const f of ['harness/lane-infer.mjs', 'harness/task-hold.mjs', 'harness/lane-studio.mjs', 'qa/selftest-300b.mjs']) {
        for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/)) if (/\b(spawnSync|spawn|execFileSync|execSync)\(/.test(l) && !/^\s*(\/\/|\*)/.test(l) && !/windowsHide: true/.test(l)) bad.push(`${f}: ${l.trim().slice(0, 100)}`);
      }
      return [bad.length === 0, bad.join('\n')];
    });
  } finally {
    for (const d of [S, E]) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ } }
  }
}
