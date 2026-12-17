/**
 * qa/selftest-qw-jobs.mjs: program jobs (harness/job-queue.mjs), the newest runnable build always kept and offered with
 * its mark (build-marks.mjs, engine-clean.mjs, playtest.mjs), and the media job (media-job.mjs). Scratch studios under
 * tmpRoot; stand-in programs are process.execPath with a .mjs file; the headroom probe is injected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);
const T0 = Date.parse('2026-12-17T10:00:00Z');
const ROOMY = () => ({ availGb: 30, commitUsedGb: 10, commitLimitGb: 50 });
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function selftest({ dir, report, tmpRoot, root }) {
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const jq = await imp('job-queue.mjs');
  const bcm = await imp('build-cleanup.mjs');
  const marks = await imp('build-marks.mjs');
  const clean = await imp('engine-clean.mjs');
  const pt = await imp('playtest.mjs');
  const media = await imp('media-job.mjs');
  const real = root || process.env.UNIT_ROOT;

  const tools = path.join(tmpRoot, 'qwjobs-tools');
  fs.mkdirSync(tools, { recursive: true });
  const sleeper = path.join(tools, 'sleeper.mjs');
  fs.writeFileSync(sleeper, 'setTimeout(() => {}, 30000);\n');
  const quick = path.join(tools, 'quick.mjs');
  fs.writeFileSync(quick, 'process.exit(0);\n');
  const writer = path.join(tools, 'writer.mjs');
  fs.writeFileSync(writer, "import fs from 'node:fs'; import path from 'node:path';\n"
    + 'const [out, ...names] = process.argv.slice(2); fs.mkdirSync(out, { recursive: true });\n'
    + "for (const n of names) fs.writeFileSync(path.join(out, n), 'x');\n");
  const node = (file, ...a) => [process.execPath, file, ...a].map((x) => `"${x}"`).join(' ');
  const kids = [];
  const standIn = (file) => { const c = spawn(process.execPath, [file], { stdio: 'ignore', windowsHide: true }); kids.push(c); return c; };

  let n = 0;
  const studio = (game) => {
    n += 1;
    const r = path.join(tmpRoot, `qwj${n}`);
    fs.mkdirSync(path.join(r, 'studio'), { recursive: true });
    fs.mkdirSync(path.join(r, '.studio', 'locks'), { recursive: true });
    fs.writeFileSync(path.join(r, 'studio', 'game.json'), J(game));
    return r;
  };
  const JOBS = { media: { cmd: node(quick), needGb: 8, timeoutMin: 5, engine: 'unity' } };
  const capture = () => { const evs = []; return { evs, emit: (e) => { evs.push(e); return e; } }; };

  try {
    // ---- N7: kinds, kill-switch ----
    let s = studio({ engines: { unity: {} }, jobs: JOBS });
    let r = jq.enqueue({ root: s, kind: 'sampler', now: T0, deps: { probe: ROOMY, emit: () => null } });
    report('QW-N7: a kind that is not configured in studio/game.json jobs is refused', !r.ok && /not a configured job kind/.test(r.why) && jq.readQueue(s).length === 0, J(r));
    const off = studio({ engines: { unity: {} }, jobs: false });
    r = jq.enqueue({ root: off, kind: 'media', now: T0, deps: { emit: () => null } });
    report('QW-N7: jobs: false refuses a job and the tick does nothing', !r.ok && /jobs are off/.test(r.why) && jq.jobsTick({ root: off }).off === true, J(r));
    const bad = studio({ engines: { unity: {} }, jobs: { media: { cmd: 'x', timeoutMin: 5 } } });
    r = jq.enqueue({ root: bad, kind: 'media', now: T0, deps: { emit: () => null } });
    report('QW-N7: a kind with no needGb is refused (an unknown need is never enough)', !r.ok && /needGb is missing/.test(r.why), J(r));

    // ---- N7: behind an active land lock, starts when it clears; media_job_queued ----
    s = studio({ engines: { unity: {} }, jobs: JOBS });
    const lock = path.join(s, '.studio', 'locks', 'unity-train.lock');
    fs.writeFileSync(lock, J({ pid: process.pid, id: 'train-t1', at: T0 }));
    const cap = capture();
    r = jq.enqueue({ root: s, kind: 'media', note: 'photos', now: T0, deps: { probe: ROOMY, emit: cap.emit } });
    const sig = cap.evs.find((e) => e.type === 'signal.media_job_queued');
    report('QW-N7: queueing signals media_job_queued with job, kind, needGb, behind and why',
      r.ok && sig && sig.meta.job === r.job.id && sig.meta.kind === 'media' && sig.meta.needGb === 8 && Array.isArray(sig.meta.behind)
        && /unity train train-t1 runs/.test(sig.meta.why), J(sig));
    const starts = [];
    const start = (root2, job) => { starts.push(job.id); return { pid: process.pid, identity: null }; };
    let t = jq.jobsTick({ root: s, now: T0 + 60000, deps: { probe: ROOMY, start, emit: cap.emit } });
    let q = jq.readQueue(s)[0];
    report('QW-N7: job media waits behind an active land lock, with the reason recorded', t.started === null && starts.length === 0
      && q.state === 'queued' && /land lock is held/.test(q.wait.why) && q.peakWait.ticks === 1, J({ t, q }));
    fs.rmSync(lock);
    t = jq.jobsTick({ root: s, now: T0 + 120000, deps: { probe: ROOMY, start, emit: cap.emit } });
    q = jq.readQueue(s)[0];
    report('QW-N7: once the land lock clears the job starts detached and its pid is recorded, with a jobs.started event',
      t.started === q.id && starts.length === 1 && q.state === 'running' && q.pid === process.pid
        && cap.evs.some((e) => e.type === 'jobs.started' && e.meta.job === q.id), J({ t, q }));

    // ---- N7: headroom short or unknown ----
    const probes = {
      'free RAM short': () => ({ availGb: 9, commitUsedGb: 10, commitLimitGb: 50 }),
      'commit headroom short': () => ({ availGb: 30, commitUsedGb: 45, commitLimitGb: 50 }),
      'commit headroom unknown': () => ({ availGb: 30 }),
    };
    const want = { 'free RAM short': /free RAM 9 GB is under 12 GB/, 'commit headroom short': /commit headroom 5 GB is under 12 GB/,
      'commit headroom unknown': /MISSING TELEMETRY: commitHeadroomGb unknown/ };
    for (const [name, probe] of Object.entries(probes)) {
      s = studio({ engines: { unity: {} }, jobs: JOBS });
      jq.enqueue({ root: s, kind: 'media', now: T0, deps: { probe, emit: () => null } });
      const st = [];
      t = jq.jobsTick({ root: s, now: T0 + 60000, deps: { probe, start: (a, j) => { st.push(j.id); return { pid: 1 }; }, emit: () => null } });
      q = jq.readQueue(s)[0];
      report(`QW-N7: with ${name} the job waits and the reason is recorded`, !st.length && q.state === 'queued' && want[name].test(q.wait.why)
        && Object.keys(q.waits).length === 1, J(q));
    }

    // ---- N7: a dead pid without an exit record is failed, never started twice ----
    s = studio({ engines: { unity: {} }, jobs: JOBS });
    jq.enqueue({ root: s, kind: 'media', now: T0, deps: { probe: ROOMY, emit: () => null } });
    let count = 0;
    const startQuick = () => { count += 1; const c = standIn(quick); return { pid: c.pid, identity: null }; };
    jq.jobsTick({ root: s, now: T0 + 1000, deps: { probe: ROOMY, start: startQuick, emit: () => null } });
    const pid1 = jq.readQueue(s)[0].pid;
    for (let i = 0; i < 40 && alive(pid1); i += 1) await wait(50);
    const cap2 = capture();
    jq.jobsTick({ root: s, now: T0 + 2000, deps: { probe: ROOMY, start: startQuick, emit: cap2.emit } });
    jq.jobsTick({ root: s, now: T0 + 3000, deps: { probe: ROOMY, start: startQuick, emit: cap2.emit } });
    q = jq.readQueue(s)[0];
    const logText = fs.readFileSync(jq.jobLog(s, q.id), 'utf8');
    report('QW-N7: a dead pid with no exit record is reported failed (in the log and an event) and not started again',
      count === 1 && q.state === 'failed' && /no exit record/.test(q.why) && /no exit record/.test(logText)
        && cap2.evs.filter((e) => e.type === 'jobs.ended').length === 1, J({ count, q }));

    // A crash between "starting" and the pid: lost, failed, not restarted.
    s = studio({ engines: { unity: {} }, jobs: JOBS });
    jq.enqueue({ root: s, kind: 'media', now: T0, deps: { probe: ROOMY, emit: () => null } });
    count = 0;
    jq.jobsTick({ root: s, now: T0 + 1000, deps: { probe: ROOMY, start: () => { throw new Error('the daemon died'); }, emit: () => null } });
    jq.jobsTick({ root: s, now: T0 + 2000, deps: { probe: ROOMY, start: startQuick, emit: () => null } });
    q = jq.readQueue(s)[0];
    report('QW-N7: a start that fails is recorded failed and is not started a second time', count === 0 && q.state === 'failed', J(q));

    // An exit record ends the job with its code.
    s = studio({ engines: { unity: {} }, jobs: JOBS });
    r = jq.enqueue({ root: s, kind: 'media', now: T0, deps: { probe: ROOMY, emit: () => null } });
    jq.jobsTick({ root: s, now: T0 + 1000, deps: { probe: ROOMY, start: () => ({ pid: process.pid }), emit: () => null } });
    fs.writeFileSync(path.join(jq.jobsDir(s), `${r.job.id}.exit.json`), J({ code: 0 }));
    jq.jobsTick({ root: s, now: T0 + 2000, deps: { probe: ROOMY, emit: () => null } });
    q = jq.readQueue(s)[0];
    report('QW-N7: the runner\'s exit record ends the job done with its exit code, start and end kept', q.state === 'done' && q.code === 0 && q.startedAt && q.endedAt, J(q));

    // ---- N7: timeout stops that pid only ----
    s = studio({ engines: { unity: {} }, jobs: JOBS });
    jq.enqueue({ root: s, kind: 'media', now: T0, deps: { probe: ROOMY, emit: () => null } });
    const a = standIn(sleeper); const b = standIn(sleeper);
    await wait(200);
    jq.jobsTick({ root: s, now: T0 + 1000, deps: { probe: ROOMY, start: () => ({ pid: a.pid }), emit: () => null } });
    jq.jobsTick({ root: s, now: T0 + 3 * 60000, deps: { probe: ROOMY, emit: () => null } });
    const stillRunning = jq.readQueue(s)[0].state === 'running';
    const killed = [];
    jq.jobsTick({ root: s, now: T0 + 6 * 60000 + 2000, deps: { probe: ROOMY, emit: () => null, kill: (pid) => { killed.push(pid); process.kill(pid); return { survivors: [] }; } } });
    for (let i = 0; i < 40 && alive(a.pid); i += 1) await wait(50);
    q = jq.readQueue(s)[0];
    report('QW-N7: a job past its timeout is stopped by its process id only (the other process lives on)',
      stillRunning && J(killed) === J([a.pid]) && !alive(a.pid) && alive(b.pid) && q.state === 'failed' && /over its 5 min limit/.test(q.why), J({ killed, q }));

    // cancel
    s = studio({ engines: { unity: {} }, jobs: JOBS });
    r = jq.enqueue({ root: s, kind: 'media', now: T0, deps: { probe: ROOMY, emit: () => null } });
    const c = jq.cancelJob({ root: s, id: r.job.id, by: 'tester', deps: { emit: () => null } });
    t = jq.jobsTick({ root: s, now: T0 + 1000, deps: { probe: ROOMY, start: () => { throw new Error('must not start'); }, emit: () => null } });
    report('QW-N7: cancel drops a queued job and the tick does not start it', c.ok && jq.readQueue(s)[0].state === 'cancelled' && t.started === null, J(c));

    // media kind with no cmd runs the harness's media sequence
    s = studio({ engines: { unity: { media: { tour: 'x' } } }, jobs: { media: { needGb: 8, timeoutMin: 30, engine: 'unity' } } });
    const kc = jq.jobsConfig(s).kinds.media;
    report('QW-N4c: jobs.media with no cmd runs the harness media sequence for its engine', kc && /media-job\.mjs/.test(kc.cmd) && /--engine unity/.test(kc.cmd), J(kc));

    // ---- N4(b): the newest runnable build is kept, whatever the verdict ----
    const fx = JSON.parse(fs.readFileSync(path.join(real, 'studio', 'handoff', 'replay', 'builds-1217.json'), 'utf8'));
    const scene = (folders, extra = {}) => {
      const r2 = studio({});
      const builds = path.join(r2, 'builds');
      fs.mkdirSync(builds);
      folders.forEach(([name, mark, exe], i) => {
        const p = path.join(builds, name);
        fs.mkdirSync(p);
        fs.writeFileSync(path.join(p, exe ? 'Game.exe' : 'Game.bin'), 'x');
        if (mark) marks.markBuild(p, { outcome: mark, commit: `abc${i}def0` });
        fs.utimesSync(p, T0 / 1000 + i * 100, T0 / 1000 + i * 100);
      });
      fs.writeFileSync(path.join(r2, 'studio', 'game.json'), J({ engines: { unity: { builds: { dir: builds, keep: 1, pattern: 'gate-*' }, ...extra } } }));
      return { root: r2, builds, left: () => fs.readdirSync(builds).filter((x) => x.startsWith('gate-')).sort() };
    };
    const last = fx.expect.lastLandBuildFolder; const post = fx.expect.postLandFolder;
    let sc = scene([[last, 'pass', true], [post, null, true]], { playtest: { dir: path.join(tmpRoot, `qwpt${n}`), shortcut: false } });
    fs.mkdirSync(path.join(sc.root, '.studio', 'engine'), { recursive: true });
    fs.writeFileSync(path.join(sc.root, '.studio', 'engine', 'unity-land-builds.json'),
      J([{ at: fx.expect.lastLandBuildAt, commit: '3c72ee8a', output: path.join(tmpRoot, 'gone', last, 'Game.exe'), tasks: [] }]));
    r = bcm.afterVerdict({ root: sc.root, engine: 'unity', outcome: fx.expect.postLandOutcome, buildDir: path.join(sc.builds, post), keepForPlaytest: false });
    report('QW-N4b: after a red post-land verdict the newest build stays on disk, marked red',
      J(sc.left()) === J([post]) && marks.outcomeOf(path.join(sc.builds, post)) === 'fail', J({ left: sc.left(), r }));
    const p = await pt.playtest({ engine: 'unity', root: sc.root, events: [], platform: 'linux', log: () => {} });
    const notes = p.folder ? fs.readFileSync(path.join(p.folder, 'PLAYTEST.md'), 'utf8') : '';
    report('QW-N4b: playtest offers the kept red build (no land record) with its mark shown in the result, the line and PLAYTEST.md',
      p.ok && p.action === 'promoted' && p.mark === 'fail' && p.source === 'kept' && /MARKED RED/.test(p.lines.join('\n')) && /MARKED RED/.test(notes),
      J({ p, notes: notes.slice(0, 300) }));

    sc = scene([['gate-1', 'fail', true]]);
    bcm.afterTrainEnd({ root: sc.root, engine: 'unity', outcome: 'red' });
    const afterRed = sc.left();
    sc = scene([['gate-1', 'pass', true]]);
    bcm.underPressure({ root: sc.root, engine: 'unity' });
    const afterPressure = sc.left();
    report('QW-N4b: cleanup never removes the last runnable build (red train end, disk pressure)', J(afterRed) === J(['gate-1']) && J(afterPressure) === J(['gate-1']),
      J({ afterRed, afterPressure }));
    sc = scene([['gate-1', 'pass', true], ['gate-2', 'pass', true], ['gate-3', null, false]]);
    const d = clean.pruneBuilds({ ...clean.buildsConfig('unity', { root: sc.root }), root: sc.root });
    report('QW-N4b: the landing prune (keep 1, newest by name) keeps the newest runnable build when the newest folder has no executable',
      J(sc.left()) === J(['gate-2', 'gate-3']) && d.runnable === 'gate-2', J({ left: sc.left(), d }));
    sc = scene([['gate-1', 'fail', true]]);
    const gj = JSON.parse(fs.readFileSync(path.join(sc.root, 'studio', 'game.json'), 'utf8'));
    gj.engines.unity.builds.keepRunnable = false;
    fs.writeFileSync(path.join(sc.root, 'studio', 'game.json'), J(gj));
    bcm.afterTrainEnd({ root: sc.root, engine: 'unity', outcome: 'red' });
    report('QW-N4b: builds.keepRunnable false turns the hold off', sc.left().length === 0, J(sc.left()));

    // ---- N4(c): the media job ----
    const mediaScene = (cut) => {
      const m = scene([['gate-1', 'fail', true]]);
      const g = JSON.parse(fs.readFileSync(path.join(m.root, 'studio', 'game.json'), 'utf8'));
      g.engines.unity.media = { tour: { cmd: node(writer, '{out}', 'a.png', 'b.png'), files: ['*.png'] }, cut: { cmd: cut, files: ['cut.mp4'] },
        post: { files: ['{tour}/*.png', '{cut}/cut.mp4'], text: 'cut of {commit} ({mark})' } };
      fs.writeFileSync(path.join(m.root, 'studio', 'game.json'), J(g));
      return m;
    };
    const posts = [];
    const mdeps = (evs) => ({ hook: { url: 'https://example.invalid/hook' }, postFiles: async (url, body) => { posts.push(body); return { ok: true, sent: body.files.length }; },
      emit: (e) => { evs.push(e); return e; } });
    let evs = [];
    let ms = mediaScene(node(writer, '{out}', 'other.mp4'));
    let mr = await media.runMedia({ root: ms.root, engine: 'unity', now: T0, deps: mdeps(evs) });
    report('QW-N4c: the media job fails loudly when a promised file is missing, and posts nothing',
      !mr.ok && /cut: a promised file is missing: cut\.mp4/.test(mr.why) && posts.length === 0 && evs.some((e) => e.type === 'engine.media' && e.status === 'error'), J(mr));
    evs = [];
    ms = mediaScene(node(writer, '{out}', 'cut.mp4'));
    mr = await media.runMedia({ root: ms.root, engine: 'unity', now: T0, deps: mdeps(evs) });
    report('QW-N4c: from the kept (red) build the tour and cut run in order, their files exist and are posted with the mark named',
      mr.ok && mr.mark === 'fail' && posts.length === 1 && posts[0].files.length === 3 && /MARKED RED/.test(posts[0].content)
        && J(mr.steps.map((x) => x.name)) === J(['tour', 'cut']) && fs.existsSync(path.join(mr.run, 'media.json')), J({ mr, post: posts[0] }));
    ms = mediaScene(node(writer, '{out}', 'cut.mp4'));
    fs.rmSync(path.join(ms.builds, 'gate-1'), { recursive: true });
    mr = await media.runMedia({ root: ms.root, engine: 'unity', now: T0, deps: mdeps([]) });
    report('QW-N4c: with no runnable build kept the media job fails and says so', !mr.ok && /no runnable unity build is kept/.test(mr.why), J(mr));
  } finally {
    for (const k of kids) { try { k.kill(); } catch (e) { report('QW-N7: stand-in cleanup', false, e.message); } }
  }
}
