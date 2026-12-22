/**
 * qa/selftest-340o.mjs — 3.40 (o): ceilings on the always-loaded text that may only go down
 * (STUDIO_BRIEF_CEILINGS, default off): scripts/check-brief-ceilings.mjs, and a role brief that role-brief.mjs has to
 * cut says so (one brief.over_ceiling event per role per day, a closing line in the brief). Every check runs the
 * scripts in the unit's copy of the repo; the cut brief is made from a fixture studio folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf, guardCap3000Of } from './kit.mjs';

// The sha-256 of the fixture's brief body made by the code before this change (recorded from claude/340-build).
// owner-approved 22 Dec 2026: the pitfalls section now sits in the marked agent-written block (harness/role-brief.mjs).
const OFF_BODY_SHA = 'c61de2651af7d8dce16fd1686b8b91f6bf7cd4b0e845f6aa1365d2c9cc2d2777';

export async function selftest340O({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340o-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const evFile = path.join(T, 'events.jsonl');
  const evs = eventsOf(evFile);
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|PSModulePath|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const env = (on) => ({ ...clean, AGENT_EVENTS_FILE: evFile, CI: '', NODE_OPTIONS: '', STUDIO_BRIEF_CEILINGS: on ? 'on' : 'off' });
  const rel = (...p) => path.join(dir, ...p);
  const rd = (f) => fs.readFileSync(rel(f), 'utf8');
  const check = (args, on = true) => spawnSync(process.execPath, [rel('scripts', 'check-brief-ceilings.mjs'), ...args], { cwd: dir, env: env(on), encoding: 'utf8', windowsHide: true, timeout: 120000 });
  const said = (r) => `${r.stdout || ''}${r.stderr || ''}`;
  const keep = new Map();
  const save = (f) => { if (!keep.has(f)) keep.set(f, fs.existsSync(rel(f)) ? rd(f) : null); };
  const restore = () => { for (const [f, t] of keep) { if (t === null) fs.rmSync(rel(f), { force: true }); else fs.writeFileSync(rel(f), t); } keep.clear(); };
  const put = (f, t) => { save(f); fs.mkdirSync(path.dirname(rel(f)), { recursive: true }); fs.writeFileSync(rel(f), t); };
  const ceilingsOf = () => JSON.parse(rd('studio/brief-ceilings.json')).ceilings;
  const words = (t) => (t.match(/\S+/g) || []).length;

  // The ceilings as the code before this change had no file for: made by --update, then every later check starts from them.
  save('studio/brief-ceilings.json');
  fs.rmSync(rel('studio', 'brief-ceilings.json'), { force: true });
  const made = check(['--update']);
  const base = fs.existsSync(rel('studio', 'brief-ceilings.json')) ? rd('studio/brief-ceilings.json') : '';

  // The copy has no .git: one of its own, so "committed" means the ceilings file as --update found it.
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true });
  git('init', '-q'); git('add', 'studio/brief-ceilings.json'); git('commit', '-qm', 'ceilings');
  const setBase = (text) => { fs.writeFileSync(rel('studio', 'brief-ceilings.json'), text); git('add', 'studio/brief-ceilings.json'); git('commit', '-qm', 'ceilings again'); };

  // ---- o1: a file over its ceiling fails the check and names it ----
  await guard('3.40 (o1) with the switch on, a ceilings file made by --update passes the check, and a role file grown past its ceiling fails it, naming the file (fails before this change: no check)', () => {
    const ok0 = check([]);
    put('studio/roles/builder.md', `${rd('studio/roles/builder.md')}\n${'one more rule nobody asked for. '.repeat(30)}\n`);
    const r = check([]);
    restore(); fs.writeFileSync(rel('studio', 'brief-ceilings.json'), base);
    return [made.status === 0 && ok0.status === 0 && r.status === 1 && /studio\/roles\/builder\.md/.test(said(r)) && /over/i.test(said(r)), `update ${made.status} ${said(made).slice(0, 300)} | clean ${ok0.status} ${said(ok0).slice(0, 300)} | grown ${r.status} ${said(r).slice(0, 500)}`];
  });

  // ---- o2: an always-loaded file with no ceiling fails the check ----
  await guard('3.40 (o2) a new role file (always loaded by the sessions of that role) with no ceiling fails the check and is named (fails before this change: no check)', () => {
    put('studio/roles/newcomer.md', '# Newcomer\n\nRules the new role reads at the start of every session.\n');
    const r = check([]);
    restore();
    return [r.status === 1 && /studio\/roles\/newcomer\.md/.test(said(r)) && /no ceiling|unlisted/i.test(said(r)), `${r.status} ${said(r).slice(0, 500)}`];
  });

  // ---- o3: --update lowers, never raises ----
  await guard('3.40 (o3) --update lowers the ceiling of a file that shrank, leaves the ceiling of a file that grew (printing the diff it refuses), and the grown file stays red after it (fails before this change: no --update)', () => {
    const before = ceilingsOf();
    const prod = rd('studio/roles/producer.md');
    put('studio/roles/producer.md', prod.split(/\s+/).slice(0, -25).join(' ') + '\n');
    put('studio/roles/builder.md', `${rd('studio/roles/builder.md')}\n${'a longer builder role. '.repeat(30)}\n`);
    const up = check(['--update']);
    const after = ceilingsOf();
    const again = check([]);
    const lowered = after['studio/roles/producer.md'].words < before['studio/roles/producer.md'].words;
    const same = after['studio/roles/builder.md'].words === before['studio/roles/builder.md'].words && after['studio/roles/builder.md'].bytes === before['studio/roles/builder.md'].bytes;
    restore(); fs.writeFileSync(rel('studio', 'brief-ceilings.json'), base);
    return [lowered && same && up.status === 1 && /^\+.*words/m.test(said(up)) && again.status === 1 && /studio\/roles\/builder\.md/.test(said(again)), `lowered ${lowered} same ${same} update ${up.status} ${said(up).slice(0, 500)} | again ${again.status} ${said(again).slice(0, 300)}`];
  });

  // ---- o-i1: moving text into a new always-loaded file does not satisfy the check ----
  await guard('3.40 (o-i1) ADVERSARIAL: a rules file that shrinks because its text moved into a NEW file it imports (and a role file that shrinks into a new role file) fails the check on the new file, --update does not list it, so the text cannot be hidden by moving it', () => {
    const rules = rd('AGENTS.lite.md');
    put('studio/EXTRA.md', rules);
    put('AGENTS.lite.md', '# Agent rules, Lite\n\n@studio/EXTRA.md\n');
    const a = check([]);
    const aUp = check(['--update']);
    const aAfter = check([]);
    restore(); fs.writeFileSync(rel('studio', 'brief-ceilings.json'), base);
    const role = rd('studio/roles/builder.md');
    put('studio/roles/builder-more.md', role);
    put('studio/roles/builder.md', '# Builder\n');
    const b = check([]);
    const bUp = check(['--update']);
    const bAfter = check([]);
    restore(); fs.writeFileSync(rel('studio', 'brief-ceilings.json'), base);
    const grown = rd('studio/roles/builder.md');
    put('studio/roles/builder.md', `${grown}\n${'more words to hide. '.repeat(30)}\n`);
    const j = JSON.parse(base); j.ceilings['studio/roles/builder.md'].fixed = true;
    fs.writeFileSync(rel('studio', 'brief-ceilings.json'), JSON.stringify(j, null, 2));
    const c = check(['--update']);
    restore(); fs.writeFileSync(rel('studio', 'brief-ceilings.json'), base);
    const listed = (t) => JSON.stringify(ceilingsOf()).includes(t);
    return [a.status === 1 && /studio\/EXTRA\.md/.test(said(a)) && aAfter.status === 1 && b.status === 1 && /studio\/roles\/builder-more\.md/.test(said(b)) && bAfter.status === 1 && !listed('EXTRA.md') && !listed('builder-more') && c.status === 1 && /fixed/.test(said(c)) && /studio\/roles\/builder\.md/.test(said(c)),
      `import ${a.status} ${said(a).slice(0, 300)} update ${aUp.status} after ${aAfter.status} | role ${b.status} ${said(b).slice(0, 300)} update ${bUp.status} after ${bAfter.status} | fixed by hand ${c.status} ${said(c).slice(0, 300)}`];
  });

  // ---- o5: a fixed entry is never lowered by --update and still fails when over ----
  await guard('3.40 (o5) an entry marked "fixed" (a file the harness rewrites) keeps its hand-set ceiling through --update when the file is smaller, and still fails the check once the file is over it (fails before this change: no fixed entries, the ceiling was lowered)', () => {
    const j = JSON.parse(base);
    const cur = j.ceilings['studio/roles/builder.md'];
    const fixedCap = { words: cur.words + 40, bytes: cur.bytes + 400, fixed: true };
    j.ceilings['studio/roles/builder.md'] = fixedCap;
    setBase(JSON.stringify(j, null, 2));
    const up = check(['--update']);
    const kept = JSON.stringify(ceilingsOf()['studio/roles/builder.md']) === JSON.stringify(fixedCap);
    const okNow = check([]);
    put('studio/roles/builder.md', `${rd('studio/roles/builder.md')}\n${'x '.repeat(80)}\n`);
    const r = check([]);
    restore(); setBase(base);
    return [up.status === 0 && kept && okNow.status === 0 && r.status === 1 && /studio\/roles\/builder\.md/.test(said(r)), `update ${up.status} ${said(up).slice(0, 200)} kept ${kept} clean ${okNow.status} over ${r.status} ${said(r).slice(0, 300)}`];
  });

  // ---- the cut brief: a fixture studio folder whose sources overfill the brief ----
  const F = path.join(T, 'fixture');
  const line = (i, w) => `${w} item ${i} says what to do and why in about a dozen plain words here`;
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(F, f)), { recursive: true }); fs.writeFileSync(path.join(F, f), t); };
  w('studio/mode.json', '{"scope":"lite"}\n');
  w('AGENTS.lite.md', `# Rules\n\n## Never\n${Array.from({ length: 30 }, (_, i) => `- ${line(i, 'never')}`).join('\n')}\n\n## Work\n${Array.from({ length: 30 }, (_, i) => `- ${line(i, 'work')}`).join('\n')}\n`);
  w('studio/PITFALLS.md', `# Pitfalls\n${Array.from({ length: 12 }, (_, i) => `- [all] ${line(i, 'pitfall')} and then some more words to fill the budget quickly`).join('\n')}\n`);
  w('studio/protected.json', JSON.stringify({ globs: Array.from({ length: 40 }, (_, i) => `dir${i}/**`) }));
  w('studio/gates.json', JSON.stringify({ gates: Array.from({ length: 14 }, (_, i) => ({ id: `gate${i}`, command: 'node x.mjs', required: true, lite: true, fix: `what broke: do this first thing for gate ${i} please; then more` })) }));
  w('studio/policy.json', JSON.stringify({ never: ['a', 'b'], notes: Array.from({ length: 6 }, (_, i) => line(i, 'policy')) }));
  const url = pathToFileURL(rel('harness', 'role-brief.mjs')).href;
  const writeBrief = (on) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(url)}); const w = m.writeRoleBrief({ root: ${JSON.stringify(F)} }); console.log(JSON.stringify({ body: w.text.slice(w.text.indexOf('\\n') + 1), words: w.words }));`],
      { cwd: dir, env: env(on), encoding: 'utf8', windowsHide: true, timeout: 120000 });
    try { return { ...JSON.parse(r.stdout.trim().split('\n').pop()), status: r.status }; } catch { return { body: '', words: 0, status: r.status, err: `${r.stdout} ${r.stderr}`.slice(0, 500) }; }
  };
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
  const overEvents = () => evs().filter((e) => e.type === 'brief.over_ceiling');
  const stateFile = path.join(F, '.studio', 'brief-over-ceiling.json');

  // ---- o-off: the switch off leaves everything as it was ----
  await guard('3.40 (o-off) with the switch off: the check exits 0 with one line saying it is off and writes nothing, a cut brief is byte-identical to the one the code before this change made, and no brief.over_ceiling event or state file appears (a guard of unchanged behaviour)', () => {
    const c = check([], false);
    const cu = check(['--update'], false);
    const b = writeBrief(false);
    const oneLine = said(c).trim().split('\n').length === 1 && /off/i.test(said(c));
    const lastLine = b.body.trim().split('\n').pop();
    return [c.status === 0 && oneLine && cu.status === 0 && fs.readFileSync(rel('studio', 'brief-ceilings.json'), 'utf8') === base && b.status === 0 && sha(b.body) === OFF_BODY_SHA && !/left out/.test(lastLine) && overEvents().length === 0 && !fs.existsSync(stateFile),
      `check ${c.status} ${said(c).slice(0, 200)} | update ${cu.status} | body sha ${sha(b.body)} words ${b.words} last: ${lastLine.slice(0, 120)} ${b.err || ''} | events ${overEvents().length} state ${fs.existsSync(stateFile)}`];
  });

  // ---- o4: switched on, the cut brief says so, once a day ----
  await guard('3.40 (o4) with the switch on, a brief the guard has to cut emits one brief.over_ceiling event (warn; role, words, ceiling, lines dropped) and ends with a plain line saying how many lines were left out and where the full text is; written again the same day it carries the line and emits nothing more; still within 800 words (fails before this change: silent)', () => {
    const b1 = writeBrief(true);
    const e1 = overEvents();
    const b2 = writeBrief(true);
    const e2 = overEvents();
    const last = b1.body.trim().split('\n').pop();
    const m = e1[0]?.meta || {};
    const n = Number((last.match(/(\d+) lines?/) || [])[1]);
    return [e1.length === 1 && e2.length === 1 && e1[0].status === 'warn' && m.role === 'builder' && m.ceiling === 800 && m.dropped > 0 && n === m.dropped && /AGENTS\.lite\.md/.test(last) && words(b1.body) <= 800 && b2.body === b1.body,
      `events ${e1.length}/${e2.length} ${JSON.stringify(e1[0] || null).slice(0, 400)} last: ${last.slice(0, 200)} words ${words(b1.body)} ${b1.err || ''}`];
  });
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  restore();
}
