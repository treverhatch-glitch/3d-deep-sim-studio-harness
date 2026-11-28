/**
 * qa/selftest-300g.mjs — 3.00 (g): posting files, pictures after a landing (engines.<x>.afterLand), task preview.
 * A local HTTP server parses the multipart body. The train check runs a made-up engine repo with a stand-in land script
 * (the scaffolding is qa/selftest-284u.mjs's).
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readJsonFile as readJson, writeIn as write } from './kit.mjs';

/** The parts of a multipart body: [{ name, filename, text }]. */
const parts = (buf, type) => {
  const b = Buffer.from(`--${/boundary=(.+)$/.exec(type || '')?.[1] || ''}`);
  const res = [];
  let at = buf.indexOf(b);
  while (at >= 0) {
    const next = buf.indexOf(b, at + b.length);
    if (next < 0) break;
    const chunk = buf.subarray(at + b.length + 2, next - 2);
    const cut = chunk.indexOf('\r\n\r\n');
    const head = chunk.subarray(0, cut).toString();
    res.push({ name: /name="([^"]*)"/.exec(head)?.[1], filename: /filename="([^"]*)"/.exec(head)?.[1], text: chunk.subarray(cut + 4).toString() });
    at = next;
  }
  return res;
};

export async function selftest300G({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s300g-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_TRAIN_DETACH: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_HEAVY_SLOTS: '1',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-300g-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  // ---- the webhook stand-in (in this process): every request kept, the answer set by `answer` ----
  const got = [];
  let answer = 200;
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { got.push({ type: req.headers['content-type'], body: Buffer.concat(chunks) }); res.writeHead(answer); res.end(answer === 200 ? '' : 'no'); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const HOOK = `http://127.0.0.1:${srv.address().port}/api/webhooks/4242/SECRETTOKEN-300g-abcdef`;
  const posted = () => got.map((r) => { const p = parts(r.body, r.type); return { json: JSON.parse(p.find((x) => x.name === 'payload_json')?.text || '{}'), files: p.filter((x) => /^files\[\d+\]$/.test(x.name || '')) }; });
  const waitFor = async (fn, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return Boolean(fn()); };

  const S = path.join(T, 'studio');
  fs.mkdirSync(path.join(S, 'studio'), { recursive: true });
  const evFile = path.join(T, 'events.jsonl');
  fs.writeFileSync(evFile, '');
  const events = eventsFileOf(evFile);
  const savedEv = process.env.AGENT_EVENTS_FILE;
  process.env.AGENT_EVENTS_FILE = evFile;
  const mod = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const setCfg = (engines, extra = {}) => fs.writeFileSync(path.join(S, 'studio', 'game.json'), JSON.stringify({ engines, ...extra }));
  const BUILDS = path.join(T, 'builds');
  const mkBuild = (n = 'gate-1') => fs.mkdirSync(path.join(BUILDS, n), { recursive: true });
  // The stand-in studio command: writes three pictures (the train id inside) and records its arguments.
  const shotter = path.join(T, 'shotter.mjs');
  fs.writeFileSync(shotter, `import fs from 'node:fs'; import path from 'node:path';
const [build, out, train, mode] = process.argv.slice(2);
if (mode === 'hang') setTimeout(() => {}, 120000);
else if (mode === 'fail') process.exit(3);
else { for (const n of ['other.png', 'shot-01.png', 'shot-02.png']) fs.writeFileSync(path.join(out, n), n + ' ' + train); fs.writeFileSync(path.join(out, 'args.txt'), [build, out, train].join('|')); }
`);
  const stepFor = (extra = {}) => ({ name: 'day', when: ['^art/'], run: `"${process.execPath}" "${shotter}" "{build}" "{out}" "{train}"`, timeoutMin: 2, files: '*.png', first: ['shot-02.png'], ...extra });
  const hook = { url: HOOK };
  const R = { root: S, engine: 'unity' };
  const stepOf = async (extra) => (await (await mod('harness/after-land.mjs')).stepsOf(S, 'unity')).find((s) => s.name === (extra?.name || 'day'));
  let S2 = null;

  try {
    const rp = await mod('harness/report-post.mjs');
    const al = await mod('harness/after-land.mjs');

    // ---- (a) postFiles ----
    const mk = (n, size = 10) => { const f = path.join(T, `f${n}.png`); fs.writeFileSync(f, Buffer.alloc(size, 65 + (n % 20))); return { name: `shot-${String(n).padStart(2, '0')}.png`, path: f }; };
    const three = [1, 2, 3].map((n) => mk(n));
    const r3 = await rp.postFiles(HOOK, { content: 'Hello', files: three }, { root: S });
    const p3 = posted()[0];
    await guard('3.00 (g1) postFiles sends payload_json (content, no mentions) and each file under its own name (fails before this fix: a post could carry JSON text only)', () => [
      r3.ok && r3.sent === 3 && got[0].type.startsWith('multipart/form-data') && p3.json.content === 'Hello' && p3.json.allowed_mentions?.parse?.length === 0
        && p3.files.map((x) => x.filename).join() === 'shot-01.png,shot-02.png,shot-03.png' && p3.files[0].text === 'B'.repeat(10), JSON.stringify({ r3, p3 }).slice(0, 1500)]);
    got.length = 0;
    const twelve = [...three, ...[4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => mk(n))];
    const r12 = await rp.postFiles(HOOK, { content: 'Many', files: twelve }, { root: S });
    const p12 = posted()[0];
    got.length = 0;
    const rBig = await rp.postFiles(HOOK, { content: 'Big', files: three }, { root: S, maxBytes: 25 });
    const pBig = posted()[0];
    got.length = 0;
    fs.writeFileSync(path.join(S, 'studio', 'game.json'), JSON.stringify({ report: { filesMaxMB: 0.00002 } }));
    const lim = rp.filesLimit(S);
    fs.writeFileSync(path.join(S, 'studio', 'game.json'), JSON.stringify({ report: { filesMaxMB: 500 } }));
    const lim2 = rp.filesLimit(S);
    await guard('3.00 (g2) over 10 files, or over the size limit, the rest are left out and named in the text ("2 more in <folder>"); the limit can be lowered in game.json but never raised above 20 MB (fails before this fix: no limit)', () => [
      r12.sent === 10 && r12.left === 2 && p12.files.length === 10 && /\n2 more in /.test(p12.json.content) && p12.json.content.includes(fwd(T))
        && rBig.sent === 2 && pBig.files.length === 2 && /\n1 more in /.test(pBig.json.content) && lim < 100 && lim2 === 20 * 1048576, JSON.stringify({ r12: { ...r12, text: 0 }, c: p12.json.content, rBig, lim, lim2 }).slice(0, 1500)]);
    got.length = 0;
    answer = 500;
    const nEv = events().length;
    const rBad = await rp.postFiles(HOOK, { content: 'x', files: three }, { root: S, deps: { sleep: async () => {} } });
    const evBad = events().slice(nEv).find((e) => e.type === 'report.files');
    answer = 200;
    await guard('3.00 (g3) a failing server: one retry, an error result and an event that does not show the webhook, never a throw (fails before this fix: nothing could attach a file)', () => [
      rBad.ok === false && rBad.attempts === 2 && got.length === 2 && evBad?.status === 'error' && !JSON.stringify(evBad).includes('SECRETTOKEN'), JSON.stringify({ rBad, evBad })]);

    // ---- (b) a step whose `when` matches ----
    got.length = 0;
    mkBuild('gate-1'); mkBuild('gate-2');
    fs.utimesSync(path.join(BUILDS, 'gate-1'), new Date(Date.now() - 100000), new Date(Date.now() - 100000));
    setCfg({ unity: { builds: { dir: BUILDS }, afterLand: [stepFor()] } });
    const step = await stepOf();
    const rs = await al.runStep({ ...R, step, train: 'tr-1', tasks: ['T-1', 'T-2'], deps: { hook, titles: { 'T-1': 'Paint the hull' }, post: { deps: {} } } });
    const pb = posted()[0];
    const outDir = path.join(S, '.studio', 'engine', 'unity-after-land', 'day', 'tr-1');
    const args = fs.existsSync(path.join(outDir, 'args.txt')) ? fs.readFileSync(path.join(outDir, 'args.txt'), 'utf8') : '';
    await guard('3.00 (g4) a matching step runs its command with {build} (the newest build folder), {out} and {train} filled, then posts its files, the `first` one first, with the task ids and titles (fails before this fix: nothing ran after a landing)', () => [
      rs.status === 'done' && args === `${path.join(BUILDS, 'gate-2')}|${outDir}|tr-1` && pb?.files.map((x) => x.filename).join() === 'shot-02.png,other.png,shot-01.png'
        && /day: landed in train tr-1/.test(pb.json.content) && /- T-1 Paint the hull/.test(pb.json.content) && /- T-2/.test(pb.json.content), JSON.stringify({ rs, args, pb }).slice(0, 1500)]);

    // ---- (d) compare ----
    got.length = 0;
    setCfg({ unity: { builds: { dir: BUILDS }, afterLand: [stepFor({ compare: true })] } });
    const stepC = await stepOf();
    fs.utimesSync(outDir, new Date(Date.now() - 50000), new Date(Date.now() - 50000));
    await al.runStep({ ...R, step: stepC, train: 'tr-2', tasks: ['T-3'], deps: { hook, titles: {} } });
    const pc = posted()[0];
    await guard('3.00 (g5) with compare the previous run\'s same-named first file is attached next to the new one as before-<name> (fails before this fix: no before pictures)', () => [
      pc?.files.map((x) => x.filename).slice(0, 2).join() === 'shot-02.png,before-shot-02.png' && pc.files[0].text === 'shot-02.png tr-2' && pc.files[1].text === 'shot-02.png tr-1' && /before-<name>/.test(pc.json.content), JSON.stringify(pc).slice(0, 1200)]);

    // ---- (e) no build folder ----
    got.length = 0;
    const n0 = events().length;
    setCfg({ unity: { builds: { dir: path.join(T, 'no-builds') }, afterLand: [stepFor()] } });
    const rNo = await al.runStep({ ...R, step: await stepOf(), train: 'tr-3', deps: { hook } });
    const evNo = events().slice(n0).find((e) => e.type === 'engine.afterland.skipped');
    await guard('3.00 (g6) no build folder: the step is skipped with an engine.afterland.skipped event, nothing runs, nothing is posted (fails before this fix: no such step)', () => [
      rNo.status === 'skipped' && /no build folder/.test(evNo?.msg || '') && got.length === 0 && !fs.existsSync(path.join(S, '.studio', 'engine', 'unity-after-land', 'day', 'tr-3')), JSON.stringify({ rNo, evNo })]);

    // ---- (f) a command over its limit, a command that fails ----
    const n1 = events().length;
    setCfg({ unity: { builds: { dir: BUILDS }, afterLand: [stepFor({ run: `"${process.execPath}" "${shotter}" "{build}" "{out}" "{train}" hang`, timeoutMin: 0.03 })] } });
    const t0 = Date.now();
    const rHang = await al.runStep({ ...R, step: await stepOf(), train: 'tr-4', deps: { hook } });
    const ms = Date.now() - t0;
    const evHang = events().slice(n1).find((e) => e.type === 'engine.afterland.failed');
    setCfg({ unity: { builds: { dir: BUILDS }, afterLand: [stepFor({ run: `"${process.execPath}" "${shotter}" "{build}" "{out}" "{train}" fail` })] } });
    const rFail = await al.runStep({ ...R, step: await stepOf(), train: 'tr-5', deps: { hook } });
    await guard('3.00 (g7) a command over its time limit is ended and the step is failed (event engine.afterland.failed), a command that exits non-zero too; nothing is posted and nothing throws (fails before this fix: no limit)', () => [
      rHang.status === 'failed' && /ran over its 0.03 min limit/.test(evHang?.msg || '') && ms < 50000 && rFail.status === 'failed' && got.length === 0, JSON.stringify({ rHang, ms, evHang, rFail })]);

    // ---- (c) when does not match, (g) nothing configured ----
    const spawned = [];
    const spy = () => { spawned.push(1); return { pid: 1, unref() {} }; };
    setCfg({ unity: { builds: { dir: BUILDS }, afterLand: [stepFor()] } });
    const cNo = al.afterLandStart({ ...R, train: 'tr-6', tasks: ['T-6'], to: 'x', repo: S, deps: { paths: ['code/a.cs'], spawn: spy } });
    const afterDir = path.join(S, '.studio', 'engine', 'unity-after-land');
    const noPending = !fs.existsSync(path.join(afterDir, 'pending.json'));
    const before = fs.readdirSync(afterDir);
    setCfg({ unity: { builds: { dir: BUILDS } } });
    const nCfg = al.afterLandStart({ ...R, train: 'tr-7', tasks: ['T-7'], to: 'x', repo: S, deps: { paths: ['art/a.png'], spawn: spy } });
    setCfg({});
    fs.rmSync(path.join(S, '.studio'), { recursive: true, force: true });
    const nCfg2 = al.afterLandStart({ ...R, train: 'tr-8', tasks: ['T-8'], to: 'x', repo: S, deps: { paths: ['art/a.png'], spawn: spy } });
    await guard('3.00 (g8) when no landed path matches a step\'s `when`, nothing runs and nothing is written; with no afterLand configured no child starts and no folder is made (fails before this fix: n/a)', () => [
      cNo.started === undefined && spawned.length === 0 && noPending && before.length > 0 && nCfg.why === 'none configured' && nCfg2.why === 'none configured' && !fs.existsSync(path.join(S, '.studio')), JSON.stringify({ cNo, nCfg, nCfg2, spawned })]);

    // ---- the detached runner, end to end (a real child) ----
    got.length = 0;
    setCfg({ unity: { builds: { dir: BUILDS }, afterLand: [stepFor()] } });
    const env = { ...base, AGENT_EVENTS_FILE: evFile, STUDIO_REPORT_WEBHOOK: HOOK, STUDIO_COMM_WEBHOOK: '' };
    const st = al.afterLandStart({ ...R, train: 'tr-9', tasks: ['T-9'], to: 'x', repo: S, env, deps: { paths: ['art/hull.fbx'] } });
    const arrived = await waitFor(() => got.length > 0);
    const pd = arrived ? posted()[0] : null;
    const doneEv = await waitFor(() => events().some((e) => e.type === 'engine.afterland.done' && e.meta?.train === 'tr-9'));
    const lineGone = await waitFor(() => al.afterLandLine(S, 'unity') === '');
    await guard('3.00 (g9) afterLandStart runs a matching step in a detached child that posts by itself (the webhook is not given to the command), a done event follows, and train status shows no step once it ended (fails before this fix: no step after a landing)', () => [
      st.started === true && arrived && pd?.files[0]?.filename === 'shot-02.png' && /T-9/.test(pd.json.content) && doneEv && lineGone, JSON.stringify({ st, arrived, pd, doneEv })]);

    // ---- (h) task preview ----
    got.length = 0;
    const lane = path.join(T, 'lane');
    write(lane, 'art/a.png', 'aaa'); write(lane, 'art/b.png', 'bbb'); write(lane, 'secret/c.png', 'ccc');
    fs.writeFileSync(path.join(T, 'outside.png'), 'zzz');
    const pv = await al.previewFiles({ root: S, id: 'T-5', title: 'Hull art', glob: 'art/*.png', note: 'first pass', laneDir: lane, deps: { hook } });
    const pp = posted()[0];
    const evPv = events().filter((e) => e.type === 'task.preview').pop();
    got.length = 0;
    const out1 = await al.previewFiles({ root: S, id: 'T-5', glob: '../outside.png', laneDir: lane, deps: { hook } });
    const out2 = await al.previewFiles({ root: S, id: 'T-5', glob: path.join(T, 'outside.png'), laneDir: lane, deps: { hook } });
    let linkOk = true;
    try { fs.symlinkSync(path.join(T, 'outside.png'), path.join(lane, 'art', 'link.png')); } catch { linkOk = false; }
    const out3 = linkOk ? await al.previewFiles({ root: S, id: 'T-5', glob: 'art/link.png', laneDir: lane, deps: { hook } }) : { ok: false };
    // The command itself: an unknown task is refused in plain words (the handler is wired), nothing posted.
    const cli = spawnSync(process.execPath, ['harness/task.mjs', 'preview', 'T-nope-300g', '--files', 'art/*.png'], { windowsHide: true, cwd: dir, env: { ...base, AGENT_EVENTS_FILE: evFile }, encoding: 'utf8', timeout: 120000 });
    await guard('3.00 (g10) task preview posts the files its glob matches inside the lane copy with the task id, title and note, leaves a task.preview event, and refuses a path outside it (../, an absolute path, a link that leads out); an unknown task is refused by the command (fails before this fix: no such command)', () => [
      pv.ok && pp.files.map((x) => x.filename).join() === 'a.png,b.png' && /Preview of T-5: Hull art\nfirst pass/.test(pp.json.content) && evPv?.task === 'T-5'
        && out1.ok === false && /outside the lane copy/.test(out1.why) && out2.ok === false && /outside the lane copy/.test(out2.why) && out3.ok === false && got.length === 0
        && cli.status === 1 && /No task T-nope-300g/.test(out(cli)), JSON.stringify({ pv, out1, out2, out3, cli: out(cli).slice(-400) }).slice(0, 1500)]);

    // ---- (i) the train: its landed event and its exit are the same with a step that fails ----
    S2 = path.join(tmpRoot, `300g-studio-${process.pid}`);
    fs.cpSync(dir, S2, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    try { fs.symlinkSync(path.join(dir, 'node_modules'), path.join(S2, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir'); } catch { /* none needed */ }
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S2, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(S2, '.studio'), { recursive: true });
    g(S2, 'init', '-q', '-b', 'main'); g(S2, 'add', '-A'); g(S2, 'commit', '-qm', 'studio', '--no-verify');
    const ev2 = path.join(S2, '.studio', 'events-300g.jsonl');
    const u2 = fileUrlRelSOf(S2);
    const trainRun = (afterLand, n) => {
      const E = path.join(T, `repo-${n}`); const GW = path.join(T, `gate-${n}`);
      fs.mkdirSync(E, { recursive: true });
      g(E, 'init', '-q', '-b', 'port/main'); write(E, 'base.txt', 'b\n'); g(E, 'add', '-A'); g(E, 'commit', '-qm', 'start');
      g(E, 'checkout', '-q', '-b', 'dev'); g(E, 'worktree', 'add', '-q', GW, 'port/main');
      g(E, 'checkout', '-q', '-B', 'feat/a', 'port/main'); write(E, 'art/a.png', 'a\n'); g(E, 'add', '-A'); g(E, 'commit', '-qm', 'art'); g(E, 'checkout', '-q', 'dev');
      const head = g(E, 'rev-parse', 'feat/a').stdout.trim();
      const land = path.join(T, 'land-stub.mjs');
      fs.writeFileSync(land, `import { spawnSync } from 'node:child_process';
const [gw, src] = process.argv.slice(2);
const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'merge', '--no-ff', '-m', 'land', 'refs/heads/' + src], { cwd: gw, encoding: 'utf8', windowsHide: true });
console.log(r.status === 0 ? 'landed ' + src : 'conflict');
process.exit(r.status === 0 ? 0 : 1);
`);
      fs.rmSync(path.join(S2, '.studio', 'train'), { recursive: true, force: true }); fs.rmSync(path.join(S2, '.studio', 'engine'), { recursive: true, force: true });
      fs.writeFileSync(ev2, '');
      fs.mkdirSync(path.join(S2, '.studio', 'train'), { recursive: true });
      fs.writeFileSync(path.join(S2, '.studio', 'train', 'unity-queue.json'), JSON.stringify([{ task: 'T-901', agent: 'a', branch: 'feat/a', head, at: new Date().toISOString() }]));
      fs.writeFileSync(path.join(S2, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { land: `node "${fwd(land)}" "${fwd(GW)}" {branch}`, target: 'port/main', cwd: fwd(E), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, builds: { dir: fwd(path.join(T, 'no-builds-2')) }, ...(afterLand ? { afterLand } : {}) } } }));
      const f = path.join(S2, `.probe-300g-${n}.mjs`);
      fs.writeFileSync(f, `import { runUnityTrain } from ${u2('harness/unity-train.mjs')};
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: {} });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed }));`);
      const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S2, env: { ...base, AGENT_EVENTS_FILE: ev2, STUDIO_MAIN_ROOT: S2 }, encoding: 'utf8', timeout: 240000 });
      fs.rmSync(f, { force: true });
      const evs = eventsFileOf(ev2)();
      return { status: r.status, res: JSON.parse(String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop() || '{}'), landed: evs.filter((e) => /\.landed$/.test(e.type) && /^task\.train\.unity/.test(e.type)).map((e) => e.msg.replace(/ to [0-9a-f]{7,}/, '').replace(/train [0-9-]+/, 'train')), after: evs.filter((e) => /^engine\.afterland\./.test(e.type)).map((e) => e.type), raw: out(r).slice(-800) };
    };
    const plain = trainRun(null, 1);
    const withStep = trainRun([{ name: 'day', when: ['^art/'], run: `"${process.execPath}" -e "process.exit(3)"` }], 2);
    const sawSkip = await waitFor(() => eventsFileOf(ev2)().some((e) => e.type === 'engine.afterland.skipped'), 60000);
    await guard('3.00 (g11) a train that lands with an afterLand step that cannot run (no build) has the same landed event, landed list and exit code as one with none; the step is skipped by its own event (fails before this fix: n/a, nothing must change)', () => [
      plain.status === 0 && withStep.status === 0 && plain.res.ok === true && withStep.res.ok === true && plain.res.landed?.join() === 'T-901' && withStep.res.landed?.join() === 'T-901'
        && plain.landed.length === 1 && plain.landed.join() === withStep.landed.join() && plain.after.length === 0 && sawSkip, JSON.stringify({ plain, withStep, sawSkip }).slice(0, 2500)]);
    // A runner or a spawn that throws is never the caller's problem.
    const thrower = al.afterLandStart({ ...R, train: 'tr-10', tasks: ['T-10'], to: 'x', repo: S, deps: { paths: ['art/x'], spawn: () => { throw new Error('no spawn'); } } });
    setCfg({ unity: { afterLand: 'not a list' } });
    const junk = al.afterLandStart({ ...R, train: 'tr-11', to: 'x', repo: S, deps: { paths: ['art/x'] } });
    await guard('3.00 (g12) a spawn that throws, or a malformed afterLand setting, is answered with a reason and never thrown (fails before this fix: n/a)', () => [thrower.why === 'no spawn' && junk.why === 'none configured', JSON.stringify({ thrower, junk })]);
    await guard('3.00 (g13) a studio that still sets engines.<x>.shots gets one line saying it is no longer read and where to move it; one that does not gets none', () => { const a = al.oldShotsLine({ shots: 'Shots' }, 'unity'); const b = al.oldShotsLine({ afterLand: [] }, 'unity'); return [/engines\.unity\.shots is no longer read/.test(a) && /afterLand/.test(a) && b === '', JSON.stringify({ a, b })]; });
  } finally {
    if (savedEv === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = savedEv;
    await new Promise((r) => srv.close(r));
    for (const d of [T, S2]) if (d) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
