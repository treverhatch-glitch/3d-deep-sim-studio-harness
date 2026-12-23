/**
 * qa/selftest-c6-standards.mjs: the autonomous-standards registry against its tree. The registry validates; every id
 * ascends and only a retired one is missing; the doc equals the render of the registry; the structural rules bite on broken
 * copies; the land-contract template and its echo snippets match the table; auditRegistry sorts; and no task id
 * (T-nnn) appears in the registry, the doc or the templates. No child process, no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftestC6Standards({ dir, report }) {
  const std = await import(pathToFileURL(path.join(dir, 'harness', 'autonomous-standards.mjs')).href);
  const contract = await import(pathToFileURL(path.join(dir, 'harness', 'land-contract.mjs')).href);
  const { readRegistry, validateRegistry, renderRegistry, auditRegistry } = std;
  // run-unit does not copy templates/, so the tree for validation and template reads is UNIT_ROOT when it is set.
  const tplRoot = process.env.UNIT_ROOT || dir;
  const reg = readRegistry(dir);
  const now = Date.now();

  // 1. The registry validates against the tree.
  const v = validateRegistry(reg, { root: tplRoot, now });
  report('C6 standards: the registry validates against the tree with no problem', v.ok,
    v.problems.length ? v.problems.join('\n') : '');

  // 2. The ids ascend, and the only ones missing are those of the standards that were retired: a number is never used again.
  const RETIRED = ['AS-08', 'AS-23', 'AS-27', 'AS-37', 'AS-65'];
  const nums = reg.standards.map((e) => Number(e.id.slice(3)));
  const all = Array.from({ length: nums.at(-1) }, (_, i) => i + 1);
  const gone = all.filter((n) => !nums.includes(n)).map((n) => `AS-${String(n).padStart(2, '0')}`);
  report('C6 standards: the ids ascend from AS-01 to the last, and only the retired ones are missing',
    nums.every((n, i) => !i || n > nums[i - 1]) && gone.join() === RETIRED.join(), JSON.stringify({ gone }));

  // 3. The doc is the render of the registry.
  const docFile = path.join(dir, 'docs', 'AUTONOMOUS-STANDARDS.md');
  const docText = fs.existsSync(docFile) ? fs.readFileSync(docFile, 'utf8') : null;
  report('C6 standards: docs/AUTONOMOUS-STANDARDS.md equals renderRegistry of the registry',
    docText === renderRegistry(reg), docText === null ? 'the doc is missing' : 'the doc differs from the render');

  // 4. The structural rules bite: each broken copy gives at least one problem.
  const copy = () => JSON.parse(JSON.stringify(reg));
  const auto = reg.standards.findIndex((e) => e.status === 'autonomous');
  const gapAt = reg.standards.findIndex((e) => e.status === 'P0_gap');
  const broken = [
    ['a codeLocation naming a file that does not exist', (r) => {
      r.standards[auto].codeLocation = 'harness/no-such-file.mjs#startGate';
    }],
    ['a codeLocation naming an export that does not exist', (r) => {
      r.standards[auto].codeLocation = 'harness/start-gate.mjs#noSuchExport';
    }],
    ['an evidence unit that has no file', (r) => { r.standards[auto].evidence = 'selftest:c9-missing'; }],
    ['a duplicate id', (r) => { r.standards[1].id = r.standards[0].id; }],
    ['status "done"', (r) => { r.standards[auto].status = 'done'; }],
    ['a P0_gap without gap text', (r) => { delete r.standards[gapAt].gap; }],
    ['a lastVerifiedAt in the future', (r) => {
      r.standards[auto].lastVerifiedAt = new Date(now + 365 * 86400000).toISOString();
    }],
  ];
  const misses = [];
  for (const [what, mutate] of broken) {
    const r = copy();
    mutate(r);
    const res = validateRegistry(r, { root: tplRoot, now });
    if (res.ok || res.problems.length < 1) misses.push(what);
  }
  report('C6 standards: each structural rule bites (missing file, missing export, missing unit, duplicate id, status, gap, '
    + 'future time)', misses.length === 0, `not caught: ${misses.join('; ')}`);

  // 5. contract.json equals the table; the echo snippets list no hint by default.
  const hintOf = (r) => (r.engine ? { name: r.name, what: r.what, engine: r.engine } : { name: r.name, what: r.what });
  const expected = { version: contract.CONTRACT_VERSION, hints: contract.CONTRACT.map(hintOf) };
  const tplDir = path.join(tplRoot, 'templates', 'land-contract');
  const readTpl = (f) => (fs.existsSync(path.join(tplDir, f)) ? fs.readFileSync(path.join(tplDir, f), 'utf8') : '');
  const contractText = readTpl('contract.json').replace(/\r\n/g, '\n'); // a Windows checkout may hold CRLF
  const sh = readTpl('echo.sh');
  const ps = readTpl('echo.ps1');
  const shEmpty = /LAND_CONTRACT_HONOURS=\(\s*\)/.test(sh) && !/STUDIO_[A-Z0-9_]/.test(sh);
  const psEmpty = /\$LandContractHonours\s*=\s*@\(\s*\)/.test(ps) && !/STUDIO_[A-Z0-9_]/.test(ps);
  report('C6 standards: templates/land-contract/contract.json equals the table, and echo.ps1 and echo.sh list no hint',
    contractText === `${JSON.stringify(expected, null, 2)}\n` && shEmpty && psEmpty,
    `contract match: ${contractText === `${JSON.stringify(expected, null, 2)}\n`}, sh empty: ${shEmpty}, ps empty: ${psEmpty}`);

  // 6. auditRegistry sorts fired, silent and gaps; a prefix counts as a match.
  const synth = {
    standards: [
      { id: 'AS-01', status: 'autonomous', triggerEvent: 'a.b' },
      { id: 'AS-02', status: 'P0_gap', triggerEvent: 'x' },
      { id: 'AS-03', status: 'autonomous', triggerEvent: 'c' },
      { id: 'AS-04', status: 'autonomous', triggerEvent: 'a' },
    ],
  };
  const a1 = auditRegistry({ reg: synth, eventTypes: ['a.b.x', 'a.q'] });
  const a1ok = JSON.stringify(a1) === JSON.stringify({ fired: ['AS-01', 'AS-04'], silent: ['AS-03'], gaps: ['AS-02'] });
  const realAudit = auditRegistry({ reg, eventTypes: ['agent.start'] });
  // The first registry's three open gaps are still gaps, and the audit's list is exactly the registry's P0_gap entries.
  const gapIds = reg.standards.filter((e) => e.status === 'P0_gap').map((e) => e.id);
  const realGaps = JSON.stringify(realAudit.gaps) === JSON.stringify(gapIds)
    && JSON.stringify(gapIds.slice(0, 3)) === JSON.stringify(['AS-24', 'AS-25', 'AS-26']);
  const realFired = realAudit.fired.includes('AS-01') && realAudit.fired.includes('AS-38') && !realAudit.fired.includes('AS-02');
  report('C6 standards: auditRegistry sorts fired, silent and gaps as specified, and the real gaps are AS-23..AS-26',
    a1ok && realGaps && realFired, `${JSON.stringify(a1)} ${JSON.stringify(realAudit)}`);

  // 7. No task id (T-nnn) in the registry, the doc or the templates.
  const texts = [
    ['registry', JSON.stringify(reg)],
    ['doc', docText || ''],
    ...['README.md', 'contract.json', 'echo.ps1', 'echo.sh'].map((f) => [f, readTpl(f)]),
  ];
  const taskHits = texts.filter(([, t]) => /\bT-\d+\b/.test(t)).map(([n]) => n);
  report('C6 standards: no task id (T-nnn) in the registry, the doc or the templates', taskHits.length === 0,
    `found in: ${taskHits.join(', ')}`);
}
