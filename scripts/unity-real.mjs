#!/usr/bin/env node
/**
 * scripts/unity-real.mjs — the harness's Unity readers, checked against a real editor's own output. It makes small
 * projects of a genre kit (harness/engines/unity/kit.mjs), each with one more Edit Mode test assembly the .NET project
 * does not compile; the online job engine-unity-real (.github/workflows/ci.yml) runs the real editor on each and the
 * harness's functions are held against what it wrote:
 * plan: the editor starts with harness/engines/unity/unity.mjs editModePlan's arguments (-assemblyNames); only those tests may have
 * run. red: one test fails on purpose; failingTests must name it. broken: one file does not compile; compileErrorFiles
 * must name it. quarantine: the red copy with the harness's own "!<name>" filter: green, that test not run. mixed: the
 * same with a positive name and a negation in one filter; it only records what ran (never fails the job).
 *    node scripts/unity-real.mjs prepare [--out <dir>]   make the copies; prints the arguments (also to $GITHUB_OUTPUT)
 *    node scripts/unity-real.mjs check   [--out <dir>]   judge what the editor left under <dir>/out/<name>/ (no licence: neither step runs)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../harness/is-main.mjs';
import { makeProject } from '../harness/engines/unity/kit.mjs';
import { editModePlan, parseNUnit } from '../harness/engines/unity/unity.mjs';
import { failingTests, compileErrorFiles } from '../harness/engine-land.mjs';
import { unityQuarantineFilter } from '../harness/engines/unity/quarantine-filter.mjs';
import { flagOf, slash } from '../harness/helpers.mjs';
import { testCases } from '../harness/nunit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The kit the copies are made of; the readers do not mind which. */
const KIT = 'platformer';
export const CASES = ['plan', 'red', 'broken', 'quarantine', 'mixed'];
export const EXTRA_ASM = 'StudioRealExtraTests';
export const EXTRA_DIR = 'Assets/Tests/RealExtra';
export const FAILING = 'Studio.RealExtra.Tests.ExtraTests.FailsOnPurpose';
export const PASSING = 'Studio.RealExtra.Tests.ExtraTests.OneAndOne';
export const FILTERS = { quarantine: unityQuarantineFilter([FAILING]), mixed: `${PASSING};${unityQuarantineFilter([FAILING])}` };
export const BROKEN_FILE = `${EXTRA_DIR}/Broken.cs`;

const ASMDEF = `${JSON.stringify(
  {
    name: EXTRA_ASM,
    rootNamespace: 'Studio.RealExtra.Tests',
    references: [],
    includePlatforms: ['Editor'],
    excludePlatforms: [],
    allowUnsafeCode: false,
    overrideReferences: true,
    precompiledReferences: ['nunit.framework.dll'],
    autoReferenced: false,
    defineConstraints: ['UNITY_INCLUDE_TESTS'],
    versionDefines: [],
    noEngineReferences: true,
  },
  null,
  2,
)}\n`;
const testsCs = (
  failing,
) => `// Written by scripts/unity-real.mjs for the online check: an Edit Mode test assembly the .NET project does not compile.
using NUnit.Framework;

namespace Studio.RealExtra.Tests
{
    public class ExtraTests
    {
        [Test]
        public void OneAndOne() { Assert.AreEqual(2, 1 + 1); }

        [Test]
        public void TextJoins() { Assert.AreEqual("ab", "a" + "b"); }
${
  failing
    ? `
        [Test]
        public void FailsOnPurpose() { Assert.AreEqual(1, 2, "red on purpose: the harness must name this test"); }
`
    : ''
}    }
}
`;
const BROKEN_CS = `// Written by scripts/unity-real.mjs for the online check: this file must not compile (the harness must name it).
namespace Studio.RealExtra.Tests
{
    public class Broken
    {
        public int Value() { return MissingThing.DoesNotExist; }
    }
}
`;

/** Copy the template to <out>/<name> (no Library, Temp, obj or bin) and add the extra assembly for that case. */
export function prepareCase(out, name) {
  const dir = path.join(out, name);
  fs.rmSync(dir, { recursive: true, force: true });
  makeProject({ kit: KIT, dir });
  const extra = path.join(dir, ...EXTRA_DIR.split('/'));
  fs.mkdirSync(extra, { recursive: true });
  fs.writeFileSync(path.join(extra, `${EXTRA_ASM}.asmdef`), ASMDEF);
  fs.writeFileSync(path.join(extra, 'ExtraTests.cs'), testsCs(name === 'red' || name in FILTERS));
  if (name === 'broken') fs.writeFileSync(path.join(extra, 'Broken.cs'), BROKEN_CS);
  return dir;
}

/** Every file under dir (recursive) whose name matches re. */
function filesUnder(dir, re) {
  const out = [];
  const walk = (d) => {
    let es = [];
    try {
      es = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (re.test(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}
const readAll = (files) =>
  files
    .map((f) => {
      try {
        return fs.readFileSync(f, 'utf8');
      } catch {
        return '';
      }
    })
    .join('\n');
const caseNames = (xml) =>
  testCases(xml)
    .map((c) => c.fullname)
    .filter(Boolean);

/** Judge one case from what the editor left. { name, ok, why, detail }. Pure over the texts given. */
export function judgeCase(name, { xml = '', log = '', planArgs = [] } = {}) {
  const names = caseNames(xml);
  const extra = names.filter((n) => n.startsWith('Studio.RealExtra.Tests.'));
  const sim = names.filter((n) => n.startsWith('Studio.Sim.Tests.'));
  if (name === 'plan') {
    if (planArgs[0] !== '-assemblyNames' || planArgs[1] !== EXTRA_ASM)
      return {
        name,
        ok: false,
        why: `editModePlan gave ${JSON.stringify(planArgs)}, expected ["-assemblyNames","${EXTRA_ASM}"]`,
        detail: {},
      };
    const res = xml ? parseNUnit(xml) : null;
    const ok = extra.length >= 2 && sim.length === 0 && res && res.failed === 0;
    return {
      name,
      ok: Boolean(ok),
      why: ok
        ? `with ${planArgs.join(' ')} the editor ran ${extra.length} test(s) of ${EXTRA_ASM} and none of the .NET-covered assembly`
        : `with ${planArgs.join(' ')} the editor ran ${extra.length} extra test(s) and ${sim.length} .NET-covered test(s)${res ? `, ${res.failed} failed` : '; no results file was read'}`,
      detail: { extra, sim, results: res },
    };
  }
  if (name === 'red') {
    const fromXml = failingTests(xml);
    const fromLog = failingTests(log);
    const ok = fromXml.includes(FAILING);
    return {
      name,
      ok,
      why: ok
        ? `failingTests names ${FAILING} from the editor's results${fromLog.includes(FAILING) ? ' and from its log' : ' (its log alone does not name it)'}`
        : `failingTests gave ${JSON.stringify(fromXml)} from the results and ${JSON.stringify(fromLog)} from the log; expected ${FAILING}`,
      detail: { fromXml, fromLog, ran: names.length },
    };
  }
  if (name === 'broken') {
    const files = compileErrorFiles(log);
    const ok = files.some((f) => f === BROKEN_FILE || f.endsWith(`/${BROKEN_FILE}`));
    const lines = String(log)
      .split(/\r?\n/)
      .filter((l) => /error CS\d+/.test(l))
      .slice(0, 4);
    return {
      name,
      ok,
      why: ok
        ? `compileErrorFiles names ${BROKEN_FILE} from the editor's log`
        : `compileErrorFiles gave ${JSON.stringify(files)}; expected ${BROKEN_FILE}. Error lines the editor printed: ${JSON.stringify(lines)}`,
      detail: { files, lines, ran: names.length },
    };
  }
  if (name === 'quarantine') {
    const res = xml ? parseNUnit(xml) : null;
    const ok = Boolean(res) && res.failed === 0 && !names.includes(FAILING) && extra.length >= 2;
    return {
      name,
      ok,
      why: ok
        ? `with -testFilter "${FILTERS.quarantine}" the editor was green, ran ${names.length} test(s) (${extra.length} of ${EXTRA_ASM}) and did not run ${FAILING}`
        : `with -testFilter "${FILTERS.quarantine}" the editor ran ${names.length} test(s), ${extra.length} of ${EXTRA_ASM}${names.includes(FAILING) ? `, including ${FAILING}` : ''}${res ? `, ${res.failed} failed` : '; no results file was read'}`,
      detail: { extra, results: res },
    };
  }
  if (name === 'mixed') {
    const has = (n) => (names.includes(n) ? 'ran' : 'did not run');
    return {
      name,
      ok: true,
      why: `with -testFilter "${FILTERS.mixed}" the editor ran ${names.length} test(s): ${PASSING} ${has(PASSING)}, ${FAILING} ${has(FAILING)}, ${extra.length} of ${EXTRA_ASM}${xml ? '' : '; no results file was read'} (recorded only)`,
      detail: { extra },
    };
  }
  return { name, ok: false, why: 'unknown case', detail: {} };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flag = flagOf(argv);
  const out = path.resolve(ROOT, flag('out') || '.unity-real');
  const cmd = argv[0];
  if (cmd === 'prepare') {
    for (const n of CASES) console.log(`[unity-real] ${n}: ${slash(path.relative(ROOT, prepareCase(out, n)))}`);
    const plan = editModePlan(path.join(out, 'plan'));
    console.log(`[unity-real] plan: ${plan.why}`);
    console.log(`[unity-real] plan_args: ${plan.args.join(' ')}`);
    if (process.env.GITHUB_OUTPUT)
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `plan_args=${plan.args.join(' ')}\n${Object.entries(FILTERS)
          .map(([k, v]) => `${k}_args=-testFilter "${v}"\n`)
          .join('')}`,
      );
    process.exit(plan.args[0] === '-assemblyNames' ? 0 : 1);
  } else if (cmd === 'check') {
    const planArgs = editModePlan(path.join(out, 'plan')).args;
    let bad = 0;
    for (const n of CASES) {
      const dir = path.join(out, 'out', n);
      const xmls = filesUnder(dir, /\.xml$/i);
      const logs = filesUnder(dir, /\.(log|txt)$/i);
      console.log(
        `[unity-real] ${n}: the editor left ${xmls.length} results file(s) and ${logs.length} log(s) in ${slash(path.relative(ROOT, dir))}: ${[...xmls, ...logs].map((f) => path.basename(f)).join(', ') || 'nothing'}`,
      );
      const r = judgeCase(n, { xml: readAll(xmls), log: `${readAll(logs)}\n${readAll(xmls)}`, planArgs });
      console.log(`[unity-real] ${r.ok ? 'PASS' : 'FAIL'} ${n}: ${r.why}`);
      if (n === 'mixed' && process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `mixed filter: ${r.why}\n`);
      if (!r.ok) {
        bad += 1;
        console.log(`[unity-real]   ${JSON.stringify(r.detail).slice(0, 1500)}`);
      }
    }
    console.log(
      bad
        ? `[unity-real] ${bad} of ${CASES.length} case(s) failed against the real editor`
        : `[unity-real] all ${CASES.length} cases hold against the real editor`,
    );
    process.exit(bad ? 1 : 0);
  } else {
    console.error('Usage: node scripts/unity-real.mjs prepare|check [--out <dir>]');
    process.exit(2);
  }
}
