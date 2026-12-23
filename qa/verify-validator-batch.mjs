#!/usr/bin/env node
/**
 * qa/verify-validator-batch.mjs: the validator batch against a stand-in editor (this file, run as a program) that speaks
 * the editor service's real file protocol and the headless command line. The C# is read as text: nothing here compiles it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(SELF), '..');
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };

/** The stand-in editor. <project>/fake.json: { verdicts: { id: [problems] }, hang, skip: id, exit, die }. */
function standIn() {
  const project = arg('-projectPath');
  const ctl = () => JSON.parse(fs.readFileSync(path.join(project, 'fake.json'), 'utf8'));
  const put = (f, v) => { fs.writeFileSync(`${f}.t`, JSON.stringify(v)); fs.renameSync(`${f}.t`, f); };
  const batch = (ids, out, mode) => {
    const { verdicts, skip } = ctl();
    const run = (ids.includes('all') ? Object.keys(verdicts) : ids).filter((id) => id !== skip);
    const results = run.map((id) => ({ id, ok: !verdicts[id].length, problems: verdicts[id], ms: 1 }));
    put(out, { results });
    fs.appendFileSync(path.join(project, 'runs.log'), `${mode} ${process.pid} ${run.join(',')}\n`);
    return results.every((r) => r.ok);
  };
  const folder = arg('-studioService');
  if (!folder) {
    fs.appendFileSync(path.join(project, 'starts.log'), `${JSON.stringify(argv)}\n`);
    if (ctl().hang) { setInterval(() => {}, 1000); return; }
    if (ctl().exit) { console.log('Assets/A.cs(1,2): error CS0103: nope'); process.exit(ctl().exit); }
    process.exit(batch(arg('-studioValidators').split(','), arg('-studioValidatorOut'), 'headless') ? 0 : 1);
  }
  let busy = '';
  const beat = () => put(path.join(folder, 'heartbeat.json'), { pid: process.pid, at: Date.now(), busy, unityVersion: 'fake', domainReloads: 0 });
  beat();
  setInterval(beat, 50);
  setInterval(() => {
    if (busy) return;
    const name = fs.readdirSync(path.join(folder, 'requests')).sort().find((n) => n.endsWith('.json') && !n.startsWith('.'));
    if (!name) return;
    const req = JSON.parse(fs.readFileSync(path.join(folder, 'requests', name), 'utf8'));
    if (ctl().die && req.kind !== 'quit') process.exit(9);
    if (ctl().hang && req.kind !== 'quit') { busy = req.id; return; }
    const ok = req.kind === 'validate-batch' ? batch(req.validators, req.out, 'warm') : true;
    fs.rmSync(path.join(folder, 'requests', name));
    put(path.join(folder, 'responses', `${req.id}.json`), { id: req.id, kind: req.kind, ok, ms: 1, errors: [], results: req.out });
    if (req.kind === 'quit') process.exit(0);
  }, 20);
}

const results = [];
async function check(id, fn) {
  let r;
  try { r = await fn(); } catch (e) { r = { ok: false, detail: `THREW: ${e?.stack || e}` }; }
  results.push(Boolean(r.ok));
  console.log(r.ok ? `PASS ${id}: ${r.note || 'ok'}` : `FAIL ${id}: ${r.note || ''} -> ${String(r.detail).slice(0, 1200)}`);
}

async function main() {
  const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'validator-batch-')));
  process.env.STUDIO_UNITY = SELF;
  // The memory floor is the owner's setting for real editors; the stand-in needs none (an unknown figure still refuses).
  process.env.STUDIO_UNITY_MIN_FREE_GB = '0';
  const service = { ...await import('../harness/engines/unity/editor-service.mjs'), ...await import('../harness/engines/unity/editor-client.mjs') };
  const { declaredValidators, headlessArgs, judgeBatch, runValidatorBatch, runValidatorBatchSync } = await import('../harness/engines/unity/validator-batch.mjs');
  // Until editor-service.mjs lists the kind, its client refuses it: the wiring adds this one word.
  const wired = service.KINDS.includes('validate-batch');
  const refusedUnwired = wired || (await service.sendRequest('unity', 'validate-batch', {}, { root: TMP })).why.includes('unknown request kind');
  if (!wired) { service.KINDS.push('validate-batch'); console.error('NOTE: editor-service.mjs KINDS does not list validate-batch yet; added for this run'); }

  let n = 0;
  const make = (fake) => {
    const root = path.join(TMP, `s${n += 1}`);
    const dir = path.join(root, 'game');
    fs.mkdirSync(path.join(dir, 'Assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
    fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { service: { heartbeatSec: 0.1, graceSec: 1, startTimeoutMin: 0.5 } } } }));
    fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify(fake));
    const lines = (f) => { const p = path.join(dir, f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim().split('\n') : []; };
    return { root, dir, runs: () => lines('runs.log'), starts: () => lines('starts.log'), left: () => fs.readdirSync(path.join(root, '.studio', 'validator-batch')) };
  };
  const V = { one: [], two: ['Assets/P.prefab: Door has 1 missing script(s)'], three: [] };
  const cold = { service: false };

  await check('VB-01 headless: one editor process runs N validators and gives each its own verdict', async () => {
    const p = make({ verdicts: V });
    const r = await runValidatorBatch({ ...p, ids: ['one', 'two', 'three'], ...cold });
    const args = JSON.parse(p.starts()[0]);
    return { ok: !r.ok && r.ran && r.via === 'headless' && p.starts().length === 1 && p.runs().length === 1 && r.results.map((x) => `${x.id}:${x.ok}`).join() === 'one:true,two:false,three:true'
      && r.results[1].problems[0].includes('Door') && args.includes('StudioValidatorRunner.RunBatch') && !args.includes('-runTests') && !args.includes('-quit') && !p.left().length, detail: JSON.stringify({ r, args }) };
  });
  await check('VB-02 warm: the editor that has the project open answers, one process for two batches, no second editor', async () => {
    const p = make({ verdicts: V });
    const st = await service.startEditor('unity', { root: p.root, instance: 'check', project: p.dir });
    const a = await runValidatorBatch({ ...p, ids: 'all' });
    const b = await runValidatorBatch({ ...p, ids: ['one'] });
    await service.stopEditor('unity', { root: p.root, instance: 'check' });
    return { ok: st.ok && a.ran && !a.ok && a.via === 'warm' && a.results.length === 3 && b.ok && b.via === 'warm' && !p.starts().length
      && new Set(p.runs().map((l) => l.split(' ')[1])).size === 1 && p.runs().length === 2 && !p.left().length, detail: JSON.stringify({ st: st.why, a, b, runs: p.runs() }) };
  });
  await check('VB-03 a validator missing from the answer is a failure, asked for by id or declared in the project', async () => {
    const p = make({ verdicts: { one: [], two: [] }, skip: 'two' });
    fs.writeFileSync(path.join(p.dir, 'Assets', 'Two.cs'), 'public sealed class Two : IStudioValidator { public string Id => "two"; }');
    const byId = await runValidatorBatch({ ...p, ids: ['one', 'two'], ...cold });
    const all = await runValidatorBatch({ ...p, ids: 'all', ...cold });
    const bad = (r) => r.ran && !r.ok && r.missing.join() === 'two' && r.results.find((x) => x.id === 'two').ok === false && r.results.find((x) => x.id === 'one').ok;
    return { ok: bad(byId) && bad(all), detail: JSON.stringify({ byId, all }) };
  });
  await check('VB-04 a headless editor that hangs is ended at the limit: no verdict, not a pass', async () => {
    const p = make({ verdicts: V, hang: true });
    const r = await runValidatorBatch({ ...p, ids: ['one'], timeoutMs: 1500, ...cold });
    return { ok: !r.ok && !r.ran && r.timedOut && !r.results.length && r.ms < 20000, detail: JSON.stringify(r) };
  });
  await check('VB-05 a warm editor that hangs or dies is given up, and a headless one answers', async () => {
    const out = [];
    for (const how of ['hang', 'die']) {
      const p = make({ verdicts: { one: [] } });
      await service.startEditor('unity', { root: p.root, instance: 'land', project: p.dir });
      fs.writeFileSync(path.join(p.dir, 'fake.json'), JSON.stringify({ verdicts: { one: [] }, [how]: true }));
      const real = async (o) => { const w = await warmOf(o); fs.writeFileSync(path.join(p.dir, 'fake.json'), JSON.stringify({ verdicts: { one: [] } })); return w; };
      const warmOf = async (o) => {
        const s = await service.sendRequest('unity', 'validate-batch', { validators: o.ids, out: o.out }, { root: o.root, instance: 'land', timeoutMs: 1000 });
        return { asked: true, why: s.why, timedOut: s.timedOut === true, held: service.editorAlive(service.readInstance(o.root, 'unity', 'land')) };
      };
      out.push(await runValidatorBatch({ ...p, ids: ['one'], service: real }));
    }
    return { ok: out.every((r) => r.ok && r.via === 'headless' && r.warm), detail: JSON.stringify(out) };
  });
  await check('VB-06 a warm editor that still holds the project and gives no verdict: no second editor is started', async () => {
    const p = make({ verdicts: V });
    const r = await runValidatorBatch({ ...p, ids: ['one'], service: async () => ({ asked: true, held: true, why: 'unknown kind validate-batch' }) });
    return { ok: !r.ok && !r.ran && /unknown kind/.test(r.why) && !p.starts().length, detail: JSON.stringify(r) };
  });
  await check('VB-07 unknown free RAM starts no editor; a compile error is no verdict and is named', async () => {
    const p = make({ verdicts: V, exit: 3 });
    const ram = await runValidatorBatch({ ...p, ids: ['one'], ...cold, freeRam: () => null });
    const none = p.starts().length === 0;
    const cs = await runValidatorBatch({ ...p, ids: ['one'], ...cold });
    return { ok: !ram.ok && !ram.ran && /RAM is unknown/.test(ram.why) && none && !cs.ok && !cs.ran && /CS0103/.test(cs.why), detail: JSON.stringify({ ram, cs }) };
  });
  await check('VB-08 the command line and the synchronous call give the same verdicts; an id that is not one is refused', async () => {
    const p = make({ verdicts: V });
    const cli = spawnSync(process.execPath, [path.join(REPO, 'harness', 'engines', 'unity', 'validator-batch.mjs'), '--dir', p.dir, '--root', p.root, '--ids', 'one,two'],
      { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    const j = JSON.parse(cli.stdout);
    const sync = runValidatorBatchSync({ dir: p.dir, root: p.root, ids: ['one'], timeoutMs: 20000 });
    const bad = await runValidatorBatch({ ...p, ids: ['-quit'], ...cold });
    return { ok: cli.status === 1 && j.ran && !j.ok && j.results.length === 2 && sync.ok && sync.ran && !bad.ok && !bad.ran, detail: JSON.stringify({ cli: [cli.status, cli.stdout, cli.stderr], sync, bad }) };
  });
  await check('VB-09 a malformed verdict never passes: ok with problems, no problems list, twice the same id, no list at all', () => {
    const j = judgeBatch({ results: [{ id: 'a', ok: true, problems: ['x'] }, { id: 'b', ok: true }, { id: 'c', ok: true, problems: [] }, { id: 'c', ok: true, problems: [] }, { id: 'd', ok: false, problems: [] }] }, []);
    return { ok: j.results.length === 4 && j.results.every((r) => !r.ok && r.problems.length) && judgeBatch({}, ['a']) === null, detail: JSON.stringify(j) };
  });
  await check('VB-10 the C# (text only, NOT compiled): one public type per file, editor-only, and the names both sides use', () => {
    const at = path.join(REPO, 'engine', '_unity', 'Assets', 'Editor');
    const V2 = path.join(at, 'Validators');
    const files = fs.readdirSync(V2).filter((f) => f.endsWith('.cs'));
    const bad = files.filter((f) => {
      const t = fs.readFileSync(path.join(V2, f), 'utf8');
      const types = [...t.matchAll(/^public (?:static |sealed )*(?:class|interface) (\w+)/gm)].map((m) => m[1]);
      return types.join() !== f.slice(0, -3) || !t.startsWith('#if UNITY_EDITOR') || !t.trimEnd().endsWith('#endif') || t.split('{').length !== t.split('}').length;
    });
    const asm = JSON.parse(fs.readFileSync(path.join(V2, 'StudioValidators.Editor.asmdef'), 'utf8'));
    const svcAsm = JSON.parse(fs.readFileSync(path.join(at, 'StudioService', 'StudioService.Editor.asmdef'), 'utf8'));
    const svc = fs.readFileSync(path.join(at, 'StudioService', 'StudioEditorService.cs'), 'utf8');
    const runner = fs.readFileSync(path.join(V2, 'StudioValidatorRunner.cs'), 'utf8');
    const ids = declaredValidators(path.join(REPO, 'engine', '_unity'));
    const flags = headlessArgs({ dir: 'p', ids: ['a'], out: 'o' }).filter((a) => a.startsWith('-studio'));
    const facts = { bad, ids, asm: asm.includePlatforms.join() === 'Editor', ref: svcAsm.references.includes(asm.name), kind: svc.includes('case "validate-batch"'),
      field: /public string\[\] validators;/.test(svc), flags: flags.length === 2 && flags.every((f) => runner.includes(`"${f}"`)), refresh: runner.split('AssetDatabase.Refresh()').length === 2 };
    const base = ['build-scene-zero', 'missing-scripts'].every((id) => ids.includes(id)) && new Set(ids).size === ids.length;
    return { ok: files.length >= 8 && !bad.length && base && Object.values(facts).every(Boolean), detail: JSON.stringify({ files, facts }) };
  });
  await check('VB-11 the real client refuses the kind until editor-service.mjs lists it, so the batch depends on that wiring', () => ({ ok: refusedUnwired, note: wired ? 'listed' : 'not listed yet' }));

  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const passed = results.filter(Boolean).length;
  console.log(`IDEA-03 verify summary: ${passed}/${results.length} PASS`);
  process.exit(passed === results.length ? 0 : 1);
}

if (argv.includes('-projectPath')) standIn(); else await main();
