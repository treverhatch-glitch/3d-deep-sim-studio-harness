/**
 * qa/selftest-380b.mjs — 3.80 (b): the dialogue check (harness/dialogue*.mjs, `npm run dialogue`).
 * b1 each FAIL, one fixture each, with the node named. b2 each WARNING; "strict" turns them to FAIL.
 * b3 one small story as JSON and as Yarn gives the same graph and the same numbers. b4 nested Yarn options and
 * <<if>> blocks give the right edges; a line the reader does not know is reported "not read".
 * b5 a trap is found, a loop with an exit is not. b6 language tables: a missing and an unused key.
 * b7 only a task's changed dialogue files are checked; a repo with none is silent. b8 `dot` has the graph's nodes and
 * edges; both example files pass.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardOf } from './kit.mjs';

const STORY_JSON = { id: 's', start: 'A', speakers: ['Ann', 'Bo'], vars: { gold: 0, met: false }, nodes: {
  A: { speaker: 'Ann', text: 'Hello there.', choices: [{ text: 'Hi.', to: 'B', set: { met: true } }, { text: 'Buy', to: 'C', if: 'gold >= 10' }] },
  B: { speaker: 'Bo', text: 'Nice.', next: 'C' },
  C: { speaker: 'Ann', text: 'Bye.', end: true } } };
const STORY_YARN = `title: A
---
<<declare $gold = 0>>
<<declare $met = false>>
Ann: Hello there.
-> Hi.
    <<set $met to true>>
    <<jump B>>
-> Buy <<if $gold >= 10>>
    <<jump C>>
===
title: B
---
Bo: Nice.
<<jump C>>
===
title: C
---
Ann: Bye.
===
`;

export async function selftest380B({ dir, report, tmpRoot }) {
  const guard = guardOf(report);
  const T = path.join(tmpRoot, `s380b-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  let n = 0;
  const mk = (files, cfg = null) => {
    const root = path.join(T, `r${n++}`);
    for (const [f, data] of Object.entries(files)) {
      const abs = path.join(root, f);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
    }
    if (cfg) { fs.mkdirSync(path.join(root, 'studio'), { recursive: true }); fs.writeFileSync(path.join(root, 'studio', 'narrative.json'), JSON.stringify(cfg)); }
    return root;
  };
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href).catch(() => null);
  const Chk = await imp('dialogue-check.mjs');
  const Rd = await imp('dialogue-read.mjs');
  const St = await imp('dialogue-stats.mjs');
  const Cli = await imp('dialogue.mjs');
  const check = async (files, cfg, opts = { all: true }) => (await Chk.checkDialogue(mk(files, cfg), opts));
  const has = (r, level, id, node) => r.findings.some((f) => f.level === level && f.check === id && (!node || f.node === node));
  const j = (nodes, extra = {}) => ({ id: 'x', start: 'A', speakers: ['Ann'], nodes, ...extra });
  const L = (text = 'Hi.', extra = {}) => ({ speaker: 'Ann', text, ...extra });

  await guard('3.80 (b1) every FAIL is found, with its node named', async () => {
    if (!Chk) return [false, 'harness/dialogue-check.mjs is missing'];
    const cases = {
      'no-start': [{ id: 'x', start: 'Z', nodes: { A: L('Hi.', { end: true }) } }, null],
      'missing-target': [j({ A: L('Hi.', { next: 'Q' }) }), 'A'],
      'dead-end': [j({ A: L('Hi.', { next: 'B' }), B: L('Stuck.') }), 'B'],
      'trap': [j({ A: L('Hi.', { choices: [{ text: 'a', to: 'B' }, { text: 'b', to: 'D' }] }), B: L('x', { next: 'C' }), C: L('y', { next: 'B' }),
        D: L('z', { end: true }) }), 'B'],
      'unknown-speaker': [j({ A: { speaker: 'Zed', text: 'Hi.', end: true } }), 'A'],
      'bad-if': [j({ A: L('Hi.', { choices: [{ text: 'a', to: 'B', if: 'a >=' }] }), B: L('x', { end: true }) }), 'A'],
      'missing-voice': [j({ A: L('Hi.', { voice: 'audio/none.wav', end: true }) }), 'A'],
    };
    const bad = [];
    for (const [id, [data, node]] of Object.entries(cases)) {
      const r = await check({ 'a.dialogue.json': data });
      if (!has(r, 'FAIL', id, node || undefined)) bad.push(id);
    }
    const dup = await check({ 'a.yarn': 'title: A\n---\nAnn: x\n===\ntitle: A\n---\nAnn: y\n===\n' });
    if (!has(dup, 'FAIL', 'duplicate-node', 'A')) bad.push('duplicate-node (yarn)');
    const rawDup = await check({ 'b.dialogue.json': '{"id":"x","start":"A","nodes":{"A":{"text":"a","end":true},"A":{"text":"b","end":true}}}' });
    if (!has(rawDup, 'FAIL', 'duplicate-node', 'A')) bad.push('duplicate-node (json)');
    const ok = await check({ 'c.dialogue.json': j({ A: L('Hi.', { end: true }) }) });
    if (ok.findings.some((f) => f.level === 'FAIL')) bad.push('a clean file failed');
    return [bad.length === 0, bad.join(', ')];
  });

  await guard('3.80 (b2) every WARNING is found; strict turns them to FAIL', async () => {
    if (!Chk) return [false, 'missing'];
    const long = 'x'.repeat(150);
    const ch = (k) => ({ text: `c${k}`, to: 'B' });
    const data = j({
      A: L('Hi.', { choices: [ch(1), ch(2), ch(3), ch(4), ch(5), { text: 'never', to: 'B', if: 'gold > 5' }] }),
      B: L(long, { next: 'E' }), E: L('   ', { if: 'seen', set: { flag: true }, end: true }), U: L('Nobody comes.', { end: true }) },
    { vars: { gold: 0 } });
    const r = await check({ 'a.dialogue.json': data });
    const want = [['unreachable', 'U'], ['var-never-set', 'E'], ['var-never-read', 'E'], ['dead-choice', 'A'], ['empty-line', 'E'], ['long-line', 'B'],
      ['too-many-choices', 'A']];
    const bad = want.filter(([id, node]) => !has(r, 'WARN', id, node)).map((w) => w[0]);
    const s = await check({ 'a.dialogue.json': data }, { strict: true });
    for (const [id, node] of want) if (!has(s, 'FAIL', id, node)) bad.push(`strict ${id}`);
    const box = await check({ 'a.dialogue.json': j({ A: L('twelve chars', { end: true }) }) }, { boxes: { Ann: { maxChars: 5 } } });
    if (!has(box, 'WARN', 'long-line', 'A')) bad.push('box limit');
    return [bad.length === 0, bad.join(', ')];
  });

  await guard('3.80 (b3) the same story as JSON and as Yarn: the same graph, the same numbers', async () => {
    if (!Rd || !St) return [false, 'reader or stats missing'];
    const gj = Rd.loadGraphs(mk({ 's.dialogue.json': STORY_JSON }), ['s.dialogue.json']).graphs[0];
    const gy = Rd.loadGraphs(mk({ 's.yarn': STORY_YARN }), ['s.yarn']).graphs[0];
    const sj = JSON.stringify(Rd.graphShape(gj));
    const sy = JSON.stringify(Rd.graphShape(gy));
    const a = JSON.stringify(St.dialogueStats(gj));
    const b = JSON.stringify(St.dialogueStats(gy));
    return [sj === sy && a === b && Rd.graphShape(gj).edges.length === 3, `${sj} / ${sy} / ${a} / ${b}`];
  });

  await guard('3.80 (b4) nested Yarn options and <<if>> blocks give the right edges; the unread is "not read"', async () => {
    if (!Rd) return [false, 'missing'];
    const yarn = `title: Start
---
Cap: Choose.
-> Left
    Nav: Ok.
    -> Deep
        <<jump Far>>
    -> Shallow
        <<jump Near>>
-> Right <<if $brave>>
    <<jump Near>>
-> Skip
<<if $x > 1>>
    <<jump Far>>
<<elseif $y>>
    <<jump Near>>
<<else>>
    <<stop>>
<<endif>>
<<mystery 4>>
===
title: Near
---
Cap: Near.
===
title: Far
---
Cap: Far.
===
`;
    const r = Rd.loadGraphs(mk({ 's.yarn': yarn }), ['s.yarn']);
    const edges = Rd.graphShape(r.graphs[0]).edges.filter((e) => e.startsWith('Start->'));
    const want = ['Start->Far[x > 1]', 'Start->Far', 'Start->Near[!(x > 1) && y]', 'Start->Near[brave]', 'Start->Near'];
    const missing = want.filter((w) => !edges.includes(w) && !edges.some((e) => e.split('[')[0] === w.split('[')[0]));
    const unread = (r.notRead || []).some((x) => /not read/.test(x.msg) && /mystery/.test(x.msg));
    return [missing.length === 0 && edges.length === 5 && unread, `${edges.join(' | ')} unread=${unread}`];
  });

  await guard('3.80 (b5) a trap is found; a loop that has an exit is not a trap', async () => {
    if (!Chk) return [false, 'missing'];
    const trap = await check({ 'a.dialogue.json': j({ A: L('Hi.', { choices: [{ text: 'in', to: 'B' }, { text: 'out', to: 'E' }] }),
      B: L('b', { next: 'C' }), C: L('c', { next: 'B' }), E: L('e', { end: true }) }) });
    const loop = await check({ 'a.dialogue.json': j({ A: L('Hi.', { next: 'B' }), B: L('b', { choices: [{ text: 'again', to: 'A' }, { text: 'leave', to: 'E' }] }),
      E: L('e', { end: true }) }) });
    const traps = trap.findings.filter((f) => f.check === 'trap').map((f) => f.node).sort().join(',');
    return [traps === 'B,C' && !loop.findings.some((f) => f.check === 'trap'), `traps=${traps} loop=${loop.findings.map((f) => f.check)}`];
  });

  await guard('3.80 (b6) language tables: a missing key and an unused key', async () => {
    if (!Chk) return [false, 'missing'];
    const files = { 'a.dialogue.json': j({ A: { speaker: 'Ann', textKey: 'a.hi', next: 'B' }, B: { speaker: 'Ann', textKey: 'a.bye', end: true } }),
      'studio/narrative/strings/en.json': { 'a.hi': 'Hi.', 'a.bye': 'Bye.' }, 'studio/narrative/strings/th.json': { 'a.hi': 'x', 'a.old': 'y' } };
    const r = await check(files);
    const miss = r.findings.some((f) => f.check === 'missing-key' && /a\.bye/.test(f.msg) && /th/.test(f.msg));
    const unused = r.findings.some((f) => f.check === 'unused-key' && /a\.old/.test(f.msg));
    return [miss && unused, JSON.stringify(r.findings.map((f) => `${f.check}:${f.msg}`))];
  });

  await guard('3.80 (b7) only changed dialogue files are checked; a repo with none is silent', async () => {
    if (!Cli || !Chk) return [false, 'missing'];
    const bad = { start: 'Z', nodes: {} };
    const root = mk({ 'old.dialogue.json': bad, 'new.dialogue.json': j({ A: L('Hi.', { end: true }) }), 'readme.md': 'x' });
    const changed = Cli.changedDialogueFiles(root, { files: ['new.dialogue.json', 'readme.md', 'gone.yarn'] });
    const some = await Chk.checkDialogue(root, { files: changed });
    const everything = await Chk.checkDialogue(root, { all: true });
    const empty = mk({ 'a.txt': 'x' });
    const r = spawnSync(process.execPath, [path.join(dir, 'harness', 'dialogue.mjs'), 'check', '--all'], { cwd: empty, encoding: 'utf8', windowsHide: true });
    const fail = spawnSync(process.execPath, [path.join(dir, 'harness', 'dialogue.mjs'), 'check', '--all'], { cwd: root, encoding: 'utf8', windowsHide: true });
    const silent = r.status === 0 && `${r.stdout}${r.stderr}`.trim() === '';
    return [changed.join() === 'new.dialogue.json' && !some.findings.some((f) => f.level === 'FAIL') && everything.findings.some((f) => f.level === 'FAIL')
      && silent && fail.status === 1, `${changed} ${r.status} ${JSON.stringify(`${r.stdout}${r.stderr}`)} ${fail.status}`];
  });

  await guard('3.80 (b8) dot has the graph\'s nodes and edges; both example files pass', async () => {
    if (!St || !Rd || !Chk) return [false, 'missing'];
    const g = Rd.loadGraphs(mk({ 's.dialogue.json': STORY_JSON }), ['s.dialogue.json']).graphs[0];
    const dot = St.dialogueDot(g);
    const nodes = dot.split('\n').filter((l) => /^\s*"[^"]+" \[/.test(l)).length;
    const edges = dot.split('\n').filter((l) => /->/.test(l)).length;
    const ex = await Chk.checkDialogue(dir, { files: ['studio/narrative/examples/example.dialogue.json', 'studio/narrative/examples/example.yarn'] });
    const fails = ex.findings.filter((f) => f.level !== 'NOTE');
    return [nodes === 3 && edges === 3 && ex.files.length === 2 && fails.length === 0, `${nodes} ${edges} ${JSON.stringify(fails)}`];
  });

  try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* cleaned later */ }
}
