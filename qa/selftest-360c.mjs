/**
 * qa/selftest-360c.mjs — 3.60 (c): the playthrough bridge inside the Unity template (engine/_unity), checked as text.
 * No Unity runs here: the online Unity job compiles the C# and runs its Play Mode tests (docs/REAL-RUNS.md).
 * c1 the template check knows the bridge files and passes without .NET; c2 the C# names exactly the template's wire
 * commands, refuses state and act in blue in its own code, has no eval, no game's name and no template game type in
 * the generic files, and a planted break of each is caught; c3 the Play Mode tests name each case and sit under the
 * test assembly that references the game, and a missing or wrong test assembly is caught.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

export async function selftest360C({ dir, report, tmpRoot }) {
  const T = path.join(tmpRoot, `s360c-${process.pid}`);
  const tpl = path.join(dir, 'engine', '_unity');
  const tc = spawnSync(process.execPath, [path.join(dir, 'scripts', 'check-unity-template.mjs')], {
    cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, STUDIO_DOTNET: path.join(T, 'no-dotnet') },
  });
  report('3.60 (c1): the Unity template check knows the bridge files and passes, with or without .NET',
    tc.status === 0 && /\[unity-template\] bridge: \d+ files/.test(tc.stdout), `${tc.status}\n${tc.stdout}\n${tc.stderr}`);

  let mod = null;
  let why = '';
  try { mod = await import(pathToFileURL(path.join(dir, 'scripts', 'unity-bridge-check.mjs')).href); } catch (e) { why = e.message; }
  if (!mod) {
    report('3.60 (c2): the bridge C# names the wire\'s commands, refuses blue in its own code, and plants are caught', false, why);
    report('3.60 (c3): the bridge\'s Play Mode tests sit under the test assembly, and a broken one is caught', false, why);
    return;
  }
  const clean = mod.bridgeProblems(tpl, { names: ['tin-moon'] });
  let n = 0;
  // A copy of the template with one file changed; `changed` is false when the planted text was not found.
  const plant = (rel, from, to) => {
    const copy = path.join(T, `p${(n += 1)}`);
    fs.cpSync(tpl, copy, { recursive: true });
    const f = path.join(copy, rel);
    const before = fs.readFileSync(f, 'utf8');
    const after = typeof to === 'function' ? to(before) : before.replace(from, to);
    fs.writeFileSync(f, after);
    return { copy, changed: after !== before };
  };
  const caught = (p, re) => p.changed && mod.bridgeProblems(p.copy, { names: ['tin-moon'] }).some((x) => re.test(x));
  const core = 'Assets/Game/StudioBridge.cs';
  const cases = {
    blue: caught(plant(core, 'r.Fail("blue mode")', 'r.Fail("refused")'), /blue mode/),
    evalCmd: caught(plant(core, '"state", "act"', '"state", "act", "eval"'), /RedCommands|eval/),
    extraCmd: caught(plant(core, '"quit"', '"quit", "drag"'), /Commands is/),
    gameName: caught(plant(core, 'namespace Studio.Game', '// tin-moon\nnamespace Studio.Game'), /tin-moon/),
    templateType: caught(plant(core, 'namespace Studio.Game', '// GameDriver\nnamespace Studio.Game'), /GameDriver/),
    noHandler: caught(plant(core, 'case "dump":', 'case "dump-x":'), /handler for "dump"/),
  };
  report('3.60 (c2): the bridge C# names exactly the wire\'s template commands, refuses state and act in blue in its own '
    + 'code, has no eval and no game\'s name; a planted break of each is caught',
    clean.length === 0 && Object.values(cases).every(Boolean), JSON.stringify({ clean, cases }));

  const asm = 'Assets/Tests/PlayMode/ControlsTests.asmdef';
  const tests = {
    noAsm: caught(plant(asm, null, () => ''), /test assembly/),
    noGameRef: caught(plant(asm, '"Game", ', ''), /references/),
    noCase: caught(plant('Assets/Tests/PlayMode/StudioBridgeTests.cs', 'public IEnumerator BlueRefusesStateAndAct(',
      'public IEnumerator Other('), /BlueRefusesStateAndAct/),
  };
  report('3.60 (c3): the bridge\'s Play Mode tests name each case and sit under the test assembly that references the game; '
    + 'a broken assembly or a missing case is caught',
  clean.length === 0 && Object.values(tests).every(Boolean), JSON.stringify({ clean, tests }));
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
