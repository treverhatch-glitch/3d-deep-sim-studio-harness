/**
 * qa/selftest-320d.mjs — 3.20 (d): four small faults around tasks and wind-down. A task waiting on a stuck task is
 * named once a day; `task add` keeps --note and refuses unknown options; a wind-down's end can change and --until
 * reads its zone; a planner's parts keep the parent's engine track. A studio copy with a made-up engine repository.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest320D({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(tmpRoot, `320d-studio-${process.pid}`);
  const E = path.join(tmpRoot, `320d-engine-${process.pid}`);
  const evFile = path.join(S, '.studio', 'events-320d.jsonl');
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_WORKTREES: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_TRAIN: 'off', STUDIO_GAME: 'demo', STUDIO_OVERLAP: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-320d-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
    AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S,
  };
  const evs = eventsOf(evFile);
  const run = (file, args, env = {}) => spawnSync(process.execPath, [path.join(S, file), ...args], { windowsHide: true, cwd: S, env: { ...base, ...env }, encoding: 'utf8', timeout: 300000 });
  const task = (args, env) => run('harness/task.mjs', args, env);
  const idOf = (r) => (out(r).match(/"id":\s*"(T-\d+)"/) || [])[1];
  const rec = (id) => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'engine', 'tasks.json'), 'utf8'))[id] || {}; } catch { return {}; } };
  const added = (id) => evs().filter((e) => e.type === 'task.added' && e.task === id).pop()?.meta || {};
  const lane = ['--role', 'builder', '--lane', 'game/demo/notes'];

  try {
    fs.mkdirSync(E, { recursive: true });
    g(E, 'init', '-q', '-b', 'port/main');
    write(E, 'Assets/Art/Hull.png', 'x\n');
    g(E, 'add', '-A'); g(E, 'commit', '-qm', 'engine');
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/handoffs', 'studio/bible', 'studio/references/anchors.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
    write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', folder: E.split(path.sep).join('/') } } }, null, 2)}\n`);
    write(S, 'studio/gates.json', `${JSON.stringify({ gates: [{ id: 'secrets', command: 'node scripts/secret-scan.mjs', required: true, lite: true }] }, null, 2)}\n`);
    write(S, 'game/demo/notes/a.md', 'a\n');
    write(S, 'studio/NEXT.md', '# Studio Task Queue\n\n## IN_PROGRESS\n\n## BACKLOG\n\n## DONE\n');
    write(S, 'studio/DONE.md', '# Done\n');
    g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');

    // ===== a: a task waiting on a parked task is named once a day =====
    const A = idOf(task(['add', 'Dependency work', ...lane]));
    const B = idOf(task(['add', 'Waiting work', ...lane, '--after', A]));
    task(['park', A, '--by', 'owner-x', '--why', 'wait for the art']);
    const pass = (at) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { staleDepPass } from ${JSON.stringify(pathToFileURL(path.join(S, 'harness/watch.mjs')).href)}; console.log(JSON.stringify(staleDepPass({ now: ${Math.round(at)} })));`], { windowsHide: true, cwd: S, env: { ...base }, encoding: 'utf8', timeout: 120000 });
    const lines = (at) => { try { return JSON.parse(out(pass(at)).trim().split('\n').pop()); } catch { return ['no answer']; } };
    // One clock for the three passes, and "again" inside the UTC day of the 40 h pass whatever hour this runs at: as
    // "41 h" it crossed midnight when the unit ran between 07:00 and 07:59 UTC, and the second warning was a new day's.
    const t0 = Date.now(); const t40 = t0 + 40 * 3600000; const dayEnd = (Math.floor(t40 / 86400000) + 1) * 86400000;
    const [early, late, again] = [lines(t0 + 3600000), lines(t40), lines(t40 + Math.min(3600000, (dayEnd - t40) / 2))];
    await guard('3.20 (a1) a task waiting 40 h for a parked task gets one warn event and one line naming the chain, who parked it, why and the fix; none under 12 h, none again the same day (fails before this fix: nothing said a thing)', () => [
      early.length === 0 && late.length === 1 && late[0] !== 'no answer' && late[0].includes(`${B} waits for ${A} (parked 40 h ago by owner-x: "wait for the art")`) && /unpark/.test(late[0]) && again.length === 0
        && evs().filter((e) => e.type === 'task.dep_stale' && e.task === B && e.status === 'warn').length === 1,
      JSON.stringify({ early, late, again })]);

    // ===== b: --note is kept, an unknown option is refused =====
    const n1 = task(['add', 'Noted work', ...lane, '--note', 'keep the old names']);
    const nid = idOf(n1);
    const noteFile = path.join(S, 'studio', 'handoffs', `${nid}.conductor.md`);
    await guard('3.20 (b1) task add --note keeps the text as the task\'s first note (fails before this fix: the note was dropped without a word)', () => [
      Boolean(nid) && fs.existsSync(noteFile) && /keep the old names/.test(fs.readFileSync(noteFile, 'utf8')), out(n1).slice(-400)]);
    const u = task(['add', 'Bogus work', ...lane, '--bogus', 'x']);
    await guard('3.20 (b2) task add with an option it does not know exits 1 naming it and queues nothing (fails before this fix: it queued the task and ignored the option)', () => [
      u.status === 1 && /--bogus/.test(out(u)) && !/Bogus work/.test(fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8')), out(u).slice(-300)]);

    const typo = task(['add', 'Typo work', ...lane, '--not-layr', 'x']);
    await guard('3.20 (b3) an unknown option that is close to a known one names it ("did you mean --not-layer?") (fails before this fix: the option was ignored)', () => [
      typo.status === 1 && /--not-layr \(did you mean --not-layer\?\)/.test(out(typo)), out(typo).slice(-300)]);

    // ===== e: every option the docs and role texts show for task add is accepted =====
    const { ADD_FLAGS } = await import(pathToFileURL(path.join(S, 'harness/task.mjs')).href);
    const texts = [];
    const walk = (rel) => { for (const e of fs.readdirSync(path.join(S, rel), { withFileTypes: true })) { const r = `${rel}/${e.name}`; if (e.isDirectory()) walk(r); else if (/\.(md|txt)$/.test(e.name) && !/(^|\/)(RELEASE-[^/]*|CHANGELOG\.md)$/.test(r)) texts.push(r); } };
    for (const d of ['docs', 'studio', '.claude']) { try { walk(d); } catch { /* absent */ } }
    const shown = new Map();
    for (const f of texts) {
      for (const line of fs.readFileSync(path.join(S, f), 'utf8').replace(/\r\n/g, '\n').split('\n')) {
        const m = line.match(/task(?:\.mjs)?(?: --)? add\b([^`|]*)/);
        if (!m || /--kind\b/.test(m[1])) continue;
        for (const x of m[1].matchAll(/--([a-z][a-z-]*)/g)) if (!ADD_FLAGS.has(x[1]) && x[1] !== 'help') shown.set(x[1], f);
      }
    }
    await guard('3.20 (e1) every --option that docs, role and skill texts show with task add is one task add accepts (a flag documented but not accepted turns this red)', () => [shown.size === 0, JSON.stringify([...shown])]);

    // ===== c: wind-down: change the end, read the zone =====
    const wd = (args) => run('harness/winddown.mjs', args);
    const w1 = wd(['--now', '--by', 'owner-x', '--until', '2099-01-01T09:35+07:00']);
    const w2 = wd(['--now', '--by', 'owner-x', '--until', '2099-01-02T09:35Z']);
    const st = (() => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'winddown.json'), 'utf8')); } catch { return {}; } })();
    const w3 = wd(['--now', '--by', 'owner-x', '--until', '2001-01-01T09:35Z']);
    await guard('3.20 (c1) --until while a wind-down is active changes the end and says the old and the new one; an explicit zone is kept; a past time is refused (fails before this fix: "Already winding down", the end unchanged)', () => [
      w1.status === 0 && w2.status === 0 && /was 2099-01-01T02:35:00\.000Z, now 2099-01-02T09:35Z = 2099-01-02T09:35:00\.000Z/.test(out(w2)) && st.until === '2099-01-02T09:35:00.000Z' && w3.status === 1 && /not a time in the future/.test(out(w3)),
      JSON.stringify([w1, w2, w3].map((r) => `${r.status}: ${out(r).slice(-250)}`))]);
    const parseUntil = (await import(pathToFileURL(path.join(S, 'harness/winddown.mjs')).href)).parseUntil || (async () => ({}));
    const now = Date.parse('2026-11-30T10:00:00Z');
    const bare = await parseUntil('17:35', { env: { STUDIO_TZ: 'Asia/Bangkok' }, now });
    const off = await parseUntil('2026-12-01T09:35+07:00', { env: {}, now });
    const noZone = await parseUntil('2026-12-01 09:35', { env: {}, now });
    const passed = await parseUntil('09:35', { env: { STUDIO_TZ: 'Asia/Bangkok' }, now });
    await guard('3.20 (c2) a bare clock time is read in the studio\'s zone and echoed with its UTC offset; one already past today means tomorrow and says so with the full date; an explicit offset is honoured; no zone and no STUDIO_TZ says UTC (fails before this fix: a bare time was "not in the future")', () => [
      /^2026-12-01 09:35 \+07:00, tomorrow/.test(passed.echo || '') && passed.ms === Date.parse('2026-12-01T02:35:00Z') && bare.ms === Date.parse('2026-11-30T10:35:00Z') && /\+07:00 \(the studio's zone Asia\/Bangkok\)/.test(bare.echo) && off.ms === Date.parse('2026-12-01T02:35:00Z') && /\+00:00 \(the studio's zone UTC, STUDIO_TZ unset\)/.test(noZone.echo),
      JSON.stringify({ bare, passed, off, noZone })]);

    // ===== d: a planner's parts keep the parent's engine track =====
    const big = task(['add', 'Rebuild the hull shading', '--role', 'builder', '--track', 'engine:unity', '--priority', 'P0', '--lane', 'Assets/Art', '--size', '5']);
    const bigId = idOf(big);
    const plan = (out(big).match(/"split":\s*"(T-\d+)"/) || [])[1];
    const pinned = { STUDIO_ROLE: 'planner', STUDIO_LOCK_OWNER: 'planner-1', STUDIO_TASK_PIN: plan || '' };
    const p1 = idOf(task(['add', 'Hull shading pass 1', '--role', 'builder'], pinned));
    const p2 = idOf(task(['add', 'Hull shading pass 2', '--role', 'builder', '--split-of', plan || 'none'], pinned));
    await guard('3.20 (d1) a part filed by a planner pinned to the split task, with no --split-of or with the planner task\'s own id, takes the parent\'s engine track and lane (fails before this fix: no track, so the part ran in the web lane)', () => [
      [p1, p2].every((id) => id && rec(id).track === 'engine:unity' && added(id).lane === 'Assets/Art' && added(id).splitOf === bigId),
      JSON.stringify({ big: out(big).slice(-200), recs: [rec(p1), rec(p2)], metas: [added(p1), added(p2)] })]);
  } finally {
    for (const d of [S, E]) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {} }
  }
}
