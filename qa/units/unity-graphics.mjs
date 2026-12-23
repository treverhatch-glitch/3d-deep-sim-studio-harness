/**
 * qa/units/unity-graphics.mjs: the Unity graphics split (harness/engines/unity/unity.mjs).
 * 1. detection: a test tagged FullVisual or Graphics turns the split on; no tag leaves it off.
 * 2. the arguments of the two starts: the headless start excludes both categories, the graphics start includes both (a fake
 *    editor script records the arguments of each start and writes the results file it is given).
 * 3. the flaky list over both halves of a split run: judged as a non-split run is judged (judgeRun: the same lines,
 *    the same names).
 * 4. graphicsSplitHint: on or off, and the category list.
 * A made-up project and a made-up editor. Nothing here starts Unity.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FAKE_EDITOR = `#!/usr/bin/env node
import fs from 'node:fs';
const a = process.argv.slice(2);
const out = a.includes('-testResults') ? a[a.indexOf('-testResults') + 1] : '';
fs.appendFileSync(process.env.FAKE_LOG, a.join(' ') + '\\n');
const xml = fs.readFileSync(a.includes('-nographics') ? process.env.FAKE_HEADLESS_XML : process.env.FAKE_DEVICE_XML, 'utf8');
fs.writeFileSync(out, xml);
process.exit(/result="Failed"/.test(xml) ? 1 : 0);
`;

/** A made-up Unity project: one test assembly (Editor only, so Edit Mode), one test file per tag ('' = no attribute). */
function project(root, tags) {
  const assets = path.join(root, 'Assets', 'Tests');
  fs.mkdirSync(assets, { recursive: true });
  fs.mkdirSync(path.join(root, 'ProjectSettings'), { recursive: true });
  fs.writeFileSync(path.join(root, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.1f1\n');
  const asmdef = { name: 'Tests', defineConstraints: ['UNITY_INCLUDE_TESTS'], includePlatforms: ['Editor'] };
  fs.writeFileSync(path.join(assets, 'Tests.asmdef'), JSON.stringify(asmdef));
  tags.forEach((t, i) => {
    const attr = t ? `[Category("${t}")]\n` : '';
    fs.writeFileSync(path.join(assets, `T${i}.cs`), `using NUnit.Framework;\n${attr}public class T${i} {}\n`);
  });
  return root;
}

/** A NUnit results file with the named failing tests (each one line of message) and the passing count. */
function nunit(passed, failedNames = []) {
  const cases = failedNames
    .map(
      (n) =>
        `<test-case name="${n}" fullname="${n}" result="Failed">` + '<failure><message><![CDATA[boom]]></message></failure></test-case>',
    )
    .join('');
  const fine = '<test-case name="T" result="Passed"/>'.repeat(passed);
  const total = passed + failedNames.length;
  const result = failedNames.length ? 'Failed' : 'Passed';
  return (
    `<?xml version="1.0"?><test-run total="${total}" passed="${passed}" failed="${failedNames.length}"` +
    ` skipped="0" result="${result}"><test-suite>${fine}${cases}</test-suite></test-run>`
  );
}

export default async function unit({ dir, report, tmpRoot }) {
  const mod = await import(pathToFileURL(path.join(dir, 'harness', 'engines', 'unity', 'unity.mjs')).href);
  const T = path.join(tmpRoot, `c4-graphics-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const check = (name, fn) => {
    try {
      fn();
      report(name, true);
    } catch (e) {
      report(name, false, e.message);
    }
  };
  const xmlFile = (name, text) => {
    const f = path.join(T, name);
    fs.writeFileSync(f, text);
    return f;
  };
  const FLAKY = 'Ns.Flaky';
  const REAL = 'Ns.Real';
  const flakyList = [FLAKY];

  // 1. detection
  const full = project(path.join(T, 'full'), ['FullVisual']);
  const old = project(path.join(T, 'old'), ['Graphics']);
  const none = project(path.join(T, 'none'), ['']);
  check('C4 graphics: a test tagged FullVisual turns the split on', () => {
    assert.equal(mod.graphicsSplit(full, {}).on, true);
  });
  check('C4 graphics: a test tagged Graphics turns the split on', () => {
    assert.equal(mod.graphicsSplit(old, {}).on, true);
  });
  check('C4 graphics: no tag leaves the split off', () => {
    assert.equal(mod.graphicsSplit(none, {}).on, false);
  });

  // 2. the two starts' arguments, from a fake editor
  check('C4 graphics: both tags give the category arguments "!FullVisual;!Graphics" and "FullVisual;Graphics"', () => {
    assert.equal(mod.headlessCategory(['FullVisual', 'Graphics']), '!FullVisual;!Graphics');
    assert.equal(mod.graphicsCategory(['FullVisual', 'Graphics']), 'FullVisual;Graphics');
  });
  // The stand-in editor is a script with a #! line, which Windows cannot start (as in 2.70.0 (u)): the arguments are
  // checked above on every platform, the two real starts where the stand-in runs.
  if (process.platform === 'win32')
    report('C4 graphics: the stand-in editor check (skipped on Windows: the stand-in editor is a POSIX script)', true, '');
  else
    check(
      'C4 graphics: with both tags in the project the headless start excludes both categories and the graphics start includes both',
      () => {
        const fake = path.join(T, 'fake-unity.mjs');
        fs.writeFileSync(fake, FAKE_EDITOR);
        fs.chmodSync(fake, 0o755);
        const log = path.join(T, 'args.log');
        const keys = ['STUDIO_UNITY', 'FAKE_LOG', 'FAKE_HEADLESS_XML', 'FAKE_DEVICE_XML'];
        const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
        const headXml = xmlFile('head-green.xml', nunit(2));
        const devXml = xmlFile('dev-green.xml', nunit(1));
        Object.assign(process.env, { STUDIO_UNITY: fake, FAKE_LOG: log, FAKE_HEADLESS_XML: headXml, FAKE_DEVICE_XML: devXml });
        try {
          fs.rmSync(log, { force: true });
          const both = project(path.join(T, 'both'), ['FullVisual', 'Graphics', '']);
          const split = mod.graphicsSplit(both, {});
          assert.deepEqual(split.categories, ['FullVisual', 'Graphics']);
          assert.deepEqual(mod.graphicsSplit(old, {}).categories, ['Graphics']);
          const r = mod.runPlatform(both, 'EditMode', { heavy: false }, { split, log: () => {} });
          assert.equal(r.ok, true, `the fake run should pass: ${r.problems.join(' | ')}`);
          const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
          assert.equal(lines.length, 2, 'two starts');
          const [head, dev] = lines.map((l) => l.split(' '));
          assert.ok(head.includes('-nographics'), 'headless start runs -nographics');
          assert.equal(head[head.indexOf('-testCategory') + 1], '!FullVisual;!Graphics');
          assert.ok(!dev.includes('-nographics'), 'graphics start has a device');
          assert.equal(dev[dev.indexOf('-testCategory') + 1], 'FullVisual;Graphics');
        } finally {
          for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
        }
      },
    );
  check('C4 graphics: the category constants are FullVisual then Graphics', () => {
    assert.deepEqual(mod.GRAPHICS_CATEGORIES, ['FullVisual', 'Graphics']);
    assert.equal(mod.headlessCategory(), '!FullVisual;!Graphics');
    assert.equal(mod.graphicsCategory(), 'FullVisual;Graphics');
  });
  check(
    'C4 graphics: a project tagged only Graphics keeps its arguments ("!Graphics", "Graphics"); only FullVisual gets its own; both get both',
    () => {
      assert.equal(mod.headlessCategory(['Graphics']), '!Graphics');
      assert.equal(mod.graphicsCategory(['Graphics']), 'Graphics');
      assert.equal(mod.headlessCategory(['FullVisual']), '!FullVisual');
      assert.equal(mod.graphicsCategory(['FullVisual', 'Graphics']), 'FullVisual;Graphics');
      assert.deepEqual(mod.graphicsCategoriesIn('.', { EditMode: [], PlayMode: [] }), ['Graphics']);
    },
  );

  // 3. the flaky list over both halves: a split run judged as a non-split run is judged
  const headGreen = mod.judgeRun('EditMode', xmlFile('h-green.xml', nunit(3)), '', 0);
  const devGreen = mod.judgeRun('EditMode', xmlFile('d-green.xml', nunit(1)), '', 0);
  const devFlaky = mod.judgeRun('EditMode', xmlFile('d-flaky.xml', nunit(1, [FLAKY])), '', 1);
  const devReal = mod.judgeRun('EditMode', xmlFile('d-real.xml', nunit(1, [REAL])), '', 1);
  const headReal = mod.judgeRun('EditMode', xmlFile('h-real.xml', nunit(2, [REAL])), '', 1);
  const headFlakyDevReal = mod.judgeRun('EditMode', xmlFile('h-flaky2.xml', nunit(2, [FLAKY])), '', 1);

  check('C4 graphics: a graphics-half flaky failure with a green headless half is judged as the non-split run', () => {
    const nonSplit = mod.judgeRun('EditMode', xmlFile('one-flaky.xml', nunit(3, [FLAKY])), '', 1);
    const split = mod.mergeSplitHalves('EditMode', headGreen, devFlaky);
    assert.equal(split.ok, nonSplit.ok);
    assert.deepEqual(split.problems, nonSplit.problems);
    assert.deepEqual(
      split.results.failures.map((f) => f.name),
      nonSplit.results.failures.map((f) => f.name),
    );
    const js = mod.judgeFailures({ failures: split.results.failures, flakyTests: flakyList });
    const jn = mod.judgeFailures({ failures: nonSplit.results.failures, flakyTests: flakyList });
    assert.deepEqual(js, jn);
    assert.deepEqual(js, { red: false, real: [], flaky: [FLAKY] });
  });
  check('C4 graphics: a real failure in the graphics half is red and named', () => {
    const split = mod.mergeSplitHalves('EditMode', headGreen, devReal);
    assert.equal(split.ok, false);
    assert.ok(
      split.problems.some((p) => p.includes(`${REAL} failed`)),
      split.problems.join(' | '),
    );
    const j = mod.judgeFailures({ failures: split.results.failures, flakyTests: flakyList });
    assert.deepEqual(j, { red: true, real: [REAL], flaky: [] });
  });
  check('C4 graphics: a real failure in the headless half is red and named', () => {
    const split = mod.mergeSplitHalves('EditMode', headReal, devGreen);
    assert.equal(split.ok, false);
    assert.ok(
      split.problems.some((p) => p.includes(`${REAL} failed`)),
      split.problems.join(' | '),
    );
    const j = mod.judgeFailures({ failures: split.results.failures, flakyTests: flakyList });
    assert.deepEqual(j, { red: true, real: [REAL], flaky: [] });
  });
  check('C4 graphics: a flaky headless failure plus a real graphics failure is red, naming only the real one', () => {
    const split = mod.mergeSplitHalves('EditMode', headFlakyDevReal, devReal);
    assert.equal(split.ok, false);
    const j = mod.judgeFailures({ failures: split.results.failures, flakyTests: flakyList });
    assert.deepEqual(j, { red: true, real: [REAL], flaky: [FLAKY] });
    assert.ok(split.problems.some((p) => p.includes(`${REAL} failed`)));
  });
  check('C4 graphics: a listed prefix ending in * judges a failure flaky', () => {
    const j = mod.judgeFailures({ failures: [{ name: 'Ns.FlakyOne' }, { name: REAL }], flakyTests: ['Ns.Flaky*'] });
    assert.deepEqual(j, { red: true, real: [REAL], flaky: ['Ns.FlakyOne'] });
  });

  // 4. the hint for a land script
  check('C4 graphics: graphicsSplitHint gives on or off and the category list', () => {
    assert.deepEqual(mod.graphicsSplitHint({ on: true }), { graphicsSplit: 'on', graphicsCategories: ['FullVisual', 'Graphics'] });
    assert.deepEqual(mod.graphicsSplitHint({ on: false, categories: ['Graphics'] }), {
      graphicsSplit: 'off',
      graphicsCategories: ['Graphics'],
    });
  });
}
