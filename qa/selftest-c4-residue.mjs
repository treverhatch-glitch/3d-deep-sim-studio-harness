/**
 * qa/selftest-c4-residue.mjs — C4: the .NET compile stage's build servers are ended after it
 * (harness/compile-residue.mjs, wired in harness/engine-rules.mjs), and the after-land tour and the post-land
 * build share one exclusive claim, machine:gpu (harness/heavy-budget.mjs CAP_GROUPS, GPU_CLAIM).
 *
 *   residue   compileEnv keeps a caller's own value; compileArgs appends once to a dotnet build and leaves other
 *             commands; the owner's fixture: only the servers started after the stage that name its work copy
 *   ends      endResidue ends exactly those, never throws, and ends nothing with an empty work copy
 *   gpu       the two kinds block each other through admit(); unrelated kinds are unaffected; six alternating
 *             requests never run both at once
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftestC4Residue({ dir, report, tmpRoot }) {
  const cr = await import(pathToFileURL(path.join(dir, 'harness', 'compile-residue.mjs')).href);
  const hb = await import(pathToFileURL(path.join(dir, 'harness', 'heavy-budget.mjs')).href);
  const SINCE = 1000;
  const W = 'C:\\Studio\\.studio\\tmp\\rules-t1-abc';
  // Owner's fixture: the work copy's folder is named in the command lines with other slashes and case.
  const table = [
    { pid: 11, ppid: 1, name: 'VBCSCompiler.exe', startMs: 2000,
      cmd: 'dotnet VBCSCompiler.dll -pipename:x C:/studio/.studio/tmp/RULES-t1-abc' },
    { pid: 12, ppid: 20, name: 'MSBuild.exe', cmd: 'MSBuild.exe /nodemode:1 /nodeport:3', startMs: 2100 },
    { pid: 20, ppid: 1, name: 'dotnet.exe', cmd: `dotnet build ${W}\\SimTests.sln`, startMs: 1500 },
    { pid: 13, ppid: 30, name: 'VBCSCompiler.exe', cmd: 'dotnet VBCSCompiler.dll -pipename:other', startMs: 2200 },
    { pid: 30, ppid: 1, name: 'explorer.exe', cmd: 'C:\\Other\\bin\\tool.exe D:/other/rules-t9', startMs: 900 },
    { pid: 14, ppid: 1, name: 'VBCSCompiler.exe', startMs: 500,
      cmd: 'dotnet VBCSCompiler.dll C:/studio/.studio/tmp/rules-t1-abc' },
    { pid: 15, ppid: 1, name: 'dotnet.exe', cmd: 'dotnet exec testhost.dll C:/studio/.studio/tmp/rules-t1-abc', startMs: 2300 },
    { pid: 16, ppid: 1, name: 'MSBuild.exe', cmd: 'MSBuild.exe C:/studio/.studio/tmp/rules-t1-abc', startMs: null },
  ];
  const ids = (xs) => xs.map((p) => p.pid).sort((a, b) => a - b).join(',');

  // (1) compileEnv
  {
    const env = cr.compileEnv({ FOO: 'x' });
    const ok = env.MSBUILDDISABLENODEREUSE === '1' && env.DOTNET_CLI_USE_MSBUILD_SERVER === '0'
      && env.UseSharedCompilation === 'false' && env.FOO === 'x';
    const kept = cr.compileEnv({ MSBUILDDISABLENODEREUSE: '0' }).MSBUILDDISABLENODEREUSE === '0';
    report('C4 residue compileEnv adds the three variables and keeps the value a caller set', ok && kept, JSON.stringify(env));
  }

  // (2) compileArgs
  {
    const once = cr.compileArgs('dotnet build X.sln -c Release');
    const twice = cr.compileArgs(once);
    const want = 'dotnet build X.sln -c Release -p:UseSharedCompilation=false';
    const chain = 'dotnet build X.sln && node after.mjs';
    const ok = once === want && twice === once && cr.compileArgs('node tool.mjs') === 'node tool.mjs'
      && cr.compileArgs('dotnet --info') === 'dotnet --info' && cr.compileArgs(chain) === chain && cr.compileArgs('dotnet test T.csproj') === 'dotnet test T.csproj';
    report('C4 residue compileArgs appends once to dotnet build and leaves node and dotnet --info unchanged', ok,
      `${once} | ${twice}`);
  }

  // (3) the owner's fixture
  {
    const got = ids(cr.residueOf({ table, since: SINCE, workDir: W }));
    report('C4 residue returns only servers started after the stage that name the work copy (direct or by parent chain)',
      got === '11,12', `got ${got}`);
  }

  // (4) ppid cycle
  {
    const cyc = [
      { pid: 42, ppid: 43, name: 'MSBuild.exe', cmd: 'MSBuild.exe', startMs: 2000 },
      { pid: 43, ppid: 44, name: 'a.exe', cmd: 'a', startMs: 1 },
      { pid: 44, ppid: 43, name: 'b.exe', cmd: 'b', startMs: 1 },
    ];
    const got = cr.residueOf({ table: cyc, since: SINCE, workDir: W });
    report('C4 residue a ppid cycle does not hang and returns nothing it cannot tie to the work copy',
      Array.isArray(got) && got.length === 0);
  }

  // (5) endResidue with injected list and kill
  {
    const killed = [];
    const res = cr.endResidue({ since: SINCE, workDir: W, list: () => table, kill: (pid) => killed.push(pid) });
    const exact = killed.sort((a, b) => a - b).join(',') === '11,12'
      && res.ended.map((e) => e.pid).sort((a, b) => a - b).join(',') === '11,12' && res.missing === false;
    report('C4 residue endResidue ends exactly the returned processes', exact, JSON.stringify(res));

    let threw = false; let res2 = null;
    const denied = () => { throw new Error('denied'); };
    try { res2 = cr.endResidue({ since: SINCE, workDir: W, list: () => table, kill: denied }); } catch { threw = true; }
    report('C4 residue endResidue never throws when kill throws, and counts nothing as ended',
      !threw && res2 && res2.ended.length === 0, JSON.stringify(res2));

    let threw2 = false; let res3 = null;
    const noList = () => { throw new Error('no list'); };
    try { res3 = cr.endResidue({ since: SINCE, workDir: W, list: noList, kill: () => {} }); } catch { threw2 = true; }
    report('C4 residue endResidue never throws when the list fails, and says it is missing',
      !threw2 && res3 && res3.missing === true && res3.ended.length === 0, JSON.stringify(res3));
  }

  // (6) empty workDir
  {
    const killed = [];
    const res = cr.endResidue({ since: SINCE, workDir: '', list: () => table, kill: (pid) => killed.push(pid) });
    report('C4 residue an empty work copy ends nothing',
      killed.length === 0 && res.ended.length === 0 && cr.residueOf({ table, since: SINCE, workDir: '' }).length === 0);
  }

  // gpu: one exclusive group, machine:gpu, through the module's own admit()
  const root = tmpRoot;
  const env = {};
  const claimOf = (kind) => hb.jobClaim(kind, { root, env });
  const gate = (kind, holders) => hb.admit(claimOf(kind), hb.budgetState(null, holders, { env }), {
    slots: 4, holders,
    kindMax: hb.maxConcurrent(kind, { root, env }),
    groupMax: hb.maxConcurrent(hb.capGroup(kind), { root, env }),
  });
  const hold = (kind) => ({ claim: { kind } });
  {
    const group = hb.GPU_CLAIM === 'machine:gpu' && hb.capGroup('post-land-build') === 'machine:gpu'
      && hb.capGroup('after-land-tour') === 'machine:gpu' && hb.maxConcurrent(hb.GPU_CLAIM, { root, env }) === 1
      && claimOf('after-land-tour').kind === 'after-land-tour';
    report('C4 gpu both kinds belong to one group machine:gpu with a cap of one', group);
  }
  {
    const a = gate('after-land-tour', [hold('post-land-build')]);
    const b = gate('post-land-build', [hold('after-land-tour')]);
    report('C4 gpu a post-land-build holder blocks an after-land-tour start and the reverse',
      !a.ok && a.area === 'kind' && !b.ok && b.area === 'kind', JSON.stringify([a.line, b.line]));
  }
  {
    const a = gate('heavy', [hold('post-land-build')]);
    const b = gate('post-land-build', [hold('heavy')]);
    const c = gate('unity', [hold('after-land-tour')]);
    report('C4 gpu two unrelated kinds are unaffected by the machine:gpu holder', a.ok && b.ok && c.ok,
      JSON.stringify([a.line, b.line, c.line]));
  }
  {
    const kinds = ['post-land-build', 'after-land-tour', 'post-land-build', 'after-land-tour',
      'post-land-build', 'after-land-tour'];
    let running = []; let next = 0; let t = 0; let overlap = false; const started = [];
    while ((next < kinds.length || running.length) && t < 200) {
      running = running.filter((r) => r.end > t);
      while (next < kinds.length && gate(kinds[next], running.map((r) => hold(r.kind))).ok) {
        running.push({ kind: kinds[next], end: t + 2 }); started.push(kinds[next]); next += 1;
      }
      if (running.length > 1) overlap = true;
      t += 1;
    }
    report('C4 gpu a schedule of six alternating requests never has both kinds running at once',
      !overlap && started.length === 6, `started ${started.length}, overlap ${overlap}`);
  }
}
