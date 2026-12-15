/**
 * qa/selftest-310p.mjs — 3.10 (p): work done outside the harness is queued, tracked, checked and plugged in
 * (harness/outside.mjs). One temp copy of the studio: a builder task, then outside items added with
 * `task add --kind outside`; supervise() runs with fake sessions. The checks a studio writes are a small node script.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileUrlIn as u, gEnvOf, gitArgsOf, guardOf, nextLine as line, out, readJsonl as events, readText } from './kit.mjs';

export async function selftest310P({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitArgsOf(gEnvOf(ident));
  const guard = guardOf(report);
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|VERTEX)/i.test(k)) clean[k] = '';
  const T = path.join(tmpRoot, `310p-${process.pid}`);
  const S = path.join(T, 'S');
  const ev = path.join(S, '.studio', 'events-310p.jsonl');
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_QUOTA_PROBE: 'off', STUDIO_MODEL_ROUTING: 'off', STUDIO_LANELESS: 'shared', STUDIO_LANE_INFER: 'off', STUDIO_REACHABILITY: 'off', STUDIO_TRAIN_AUTO: 'off',
    STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-310p-${process.pid}.pem`), AGENT_EVENTS_FILE: ev, npm_lifecycle_event: '', NODE_OPTIONS: '',
  };
  const env = (x = {}) => ({ ...process.env, ...base, ...x });
  const task = (args, x = {}) => { const r = spawnSync(process.execPath, ['harness/task.mjs', ...args], { windowsHide: true, cwd: S, encoding: 'utf8', env: env(x), timeout: 180000 }); return { code: r.status, text: out(r) }; };
  let pn = 0;
  const probe = (code, x = {}) => {
    const f = path.join(S, `.probe-310p-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, encoding: 'utf8', env: env(x), timeout: 180000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the sweep */ }
    const t = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
    try { return JSON.parse(t); } catch { return { _err: out(r).slice(-2500) }; }
  };
  const SUP = `const sup = await import(${u(S, 'harness/supervisor.mjs')});
const starts = [];
const deps = { sessions: () => [], launchableRoles: (r) => r, nextAgentName: (role) => role + '-t' + starts.length, startAgent: (o) => { starts.push(o.task); return { ok: true }; } };
const r = await sup.supervise({ watcher: true, deps }, { startedAt: Date.now(), names: [] });
const page = await (await import(${u(S, 'harness/owner-page.mjs')})).pageText({ root: process.cwd() });
console.log(JSON.stringify({ starts, why: r.why || [], page }));`;
  const PASS = (ahead) => `const o = await import(${u(S, 'harness/outside.mjs')}); const sent = [];
const r = o.outsidePass({ root: process.cwd(), now: Date.now() + ${ahead}, notice: (n) => sent.push(n.text) });
console.log(JSON.stringify({ actions: r.actions, sent, ledger: o.ledgerLines({ root: process.cwd(), now: Date.now() + ${ahead} }) }));`;
  const item = (id) => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'outside', `${id}.json`), 'utf8')); } catch { return null; } };
  const box = (id, f) => path.join(S, '.studio', 'inbox', id, f);
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const of = (type) => events(ev).filter((e) => e.type === type);
  const W = (rel, text) => { const f = path.join(T, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

  try {
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', '.env', 'studio/beta.json', 'studio/task-holds.json', 'studio/policy.json', 'studio/handoffs']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(ev), { recursive: true });
    fs.writeFileSync(path.join(S, 'studio', 'NEXT.md'), `# Studio Task Queue (\`studio/NEXT.md\`)\n\n## IN_PROGRESS\n\n## BACKLOG\n${line({ id: 'T-001', title: 'Work T-001' })}\n\n## DONE\n`);
    fs.writeFileSync(path.join(S, 'studio', 'budget.json'), `${JSON.stringify({ order: ['claude'], tools: {} }, null, 2)}\n`);
    fs.writeFileSync(path.join(S, 'studio', 'mode.json'), `${JSON.stringify({ mode: 'extreme', autostart: { on: true, by: 'tester' }, history: [] }, null, 2)}\n`); // the supervisor starts on its own only with auto-start on
    const gf = path.join(S, 'studio', 'game.json');
    let game = {};
    try { game = JSON.parse(fs.readFileSync(gf, 'utf8')); } catch { game = {}; }
    const kinds = { model: { checks: [{ name: 'nobad', run: 'node check-bad.mjs {inbox} {manifest}', timeoutMin: 2 }], integrate: { title: 'Wire in {title}', role: 'builder', track: 'engine:unity', lane: 'Game/Art', after: ['{for}'] } } };
    fs.writeFileSync(path.join(S, 'check-bad.mjs'), "import fs from 'node:fs'; import path from 'node:path';\nif (!fs.existsSync(process.argv[3])) process.exit(2);\nif (fs.existsSync(path.join(process.argv[2], 'bad.txt'))) { console.log('bad.txt is in the delivery'); process.exit(1); }\n");
    g(S, ['init', '-q', '-b', 'main']); g(S, ['config', 'core.autocrlf', 'false']); g(S, ['add', '-A']); g(S, ['commit', '-qm', 'studio', '--no-verify']);

    // p9: a board with no outside item
    {
      const listBefore = task(['list']).text;
      const r = probe(SUP);
      const l = task(['outside', 'list']);
      await guard('3.10 (p9) a board with no outside item: the supervisor starts T-001 as before, the owner page has no outside block, the ledger says nothing is outside and nothing is written under .studio/outside (fails before this fix: there was no ledger to ask)', () => [
        JSON.stringify(r.starts) === '["T-001"]' && !/Outside the harness/.test(r.page || '') && /^Nothing outside/.test(l.text) && l.code === 0 && !fs.existsSync(path.join(S, '.studio', 'outside')) && task(['list']).text === listBefore, JSON.stringify({ r, l })]);
    }

    fs.writeFileSync(gf, `${JSON.stringify({ ...game, outside: { kinds } }, null, 2)}\n`);
    const outDir = path.join(T, 'tool-out');
    fs.mkdirSync(outDir, { recursive: true });
    const add = task(['add', 'Crate model', '--kind', 'outside', '--runner', '3d-tool', '--out', outDir, '--manifest', 'model', '--for', 'T-001', '--priority', 'P0', '--agent', 'prod-1']);
    // p1: listed and shown, never launched, never queued for a train
    {
      const l = JSON.parse(task(['list']).text || '{}');
      const shown = task(['show', 'T-002']);
      const r = probe(SUP);
      const st = task(['start', 'T-002', '--agent', 'claude-p1']);
      const dn = task(['done', 'T-002', '--agent', 'claude-p1', '--train']);
      const nx = task(['next', '--agent', 'claude-p2']);
      const q = readText(path.join(S, '.studio', 'train', 'queue.json'));
      await guard('3.10 (p1) an outside item is on the board and in task show, but the supervisor starts only T-001 and says why, task start and task next pass it by, and task done --train refuses it with nothing queued (fails before this fix: a P0 task on the board got a builder session)', () => [
        add.code === 0 && (l.backlog || []).some((t) => t.id === 'T-002' && t.role === 'outside') && shown.code === 0 && JSON.stringify(r.starts) === '["T-001"]' && r.why.some((w) => /T-002 it is outside work/.test(w))
          && st.code !== 0 && /outside work/.test(st.text) && dn.code !== 0 && /closes when its delivery is approved/.test(dn.text) && !/T-002/.test(q) && /"T-001"/.test(nx.text) && item('T-002')?.state === 'queued',
        JSON.stringify({ add, starts: r.starts, why: r.why, st, dn, nx: nx.text.slice(0, 300) })]);
    }

    // p2: claim, beat, one silent notice
    {
      const c = task(['outside', 'claim', 'T-002', '--by', 'overseer', '--runner', '3d-tool']);
      const a = probe(PASS(61 * 60000));
      const b = probe(PASS(62 * 60000));
      const silentAfter = item('T-002')?.silent;
      const bt = task(['outside', 'beat', 'T-002', '--by', 'overseer', '--note', 'baking']);
      const cleared = item('T-002')?.silent === null;
      const f = W('tool-out/progress.txt', 'step 2\n');
      const later = new Date(Date.now() + 5 * 60000);
      fs.utimesSync(f, later, later);
      probe(PASS(6 * 60000));
      const it = item('T-002') || {};
      await guard('3.10 (p2) a claimed item silent past outside.staleMin (60) gets one notice and one ledger line, a second pass sends none, a beat clears it and a change in its --out folder counts as a beat (fails before this fix: work outside the harness had no heartbeat)', () => [
        c.code === 0 && it.claim?.by === 'overseer' && a.actions?.length === 1 && a.sent?.length === 1 && a.ledger.some((x) => /SILENT since/.test(x)) && b.actions?.length === 0 && b.sent?.length === 0
          && of('outside.silent').length === 1 && of('outside.silent')[0].to === 'overseer' && silentAfter && bt.code === 0 && cleared && it.beat?.via === 'out folder' && of('outside.claimed').length === 1,
        JSON.stringify({ c, a, b, bt, it })]);
    }

    // p3, p4: delivery into the inbox, the kind's checks, a red one
    const del = path.join(T, 'delivery');
    W('delivery/crate.obj', 'v 0 0 0\n');
    W('delivery/notes.md', 'Part names: Lid, Body. Pivot at the base.\n');
    W('delivery/bad.txt', 'x\n');
    const d1 = task(['outside', 'deliver', 'T-002', '--from', del, '--by', 'overseer']);
    {
      const m = JSON.parse(readText(box('T-002', 'manifest.json')) || '{}');
      const f = (p) => (m.files || []).find((x) => x.path === p);
      await guard('3.10 (p3) a delivery is copied into .studio/inbox/<ID>/files with manifest.json: kind, each file with its size and sha256, the notes file, who delivered and when, the open tasks that use it; the source folder is untouched (fails before this fix: results were copied by hand)', () => [
        d1.code === 0 && m.kind === 'model' && m.deliveredBy === 'overseer' && Number.isFinite(Date.parse(m.at)) && m.notes === 'notes.md' && JSON.stringify(m.uses) === '["T-001"]' && (m.files || []).length === 3
          && f('crate.obj')?.sha256 === sha(box('T-002', 'files/crate.obj')) && f('crate.obj')?.bytes === 8 && fs.existsSync(path.join(del, 'bad.txt')) && of('outside.delivered').length === 1,
        JSON.stringify({ d1, m })]);
    }
    {
      const ch = JSON.parse(readText(box('T-002', 'checks.json')) || '{}');
      const noDespite = task(['outside', 'approve', 'T-002', '--by', 'pat']);
      await guard('3.10 (p4) the kind\'s check runs on delivery with {inbox} and {manifest}; red, it is stored beside the manifest and shown, the item is "checks red", the claimer is told, and approval without --despite is refused (fails before this fix: nothing checked a delivery)', () => [
        ch.configured === true && ch.checks?.[0]?.name === 'nobad' && ch.checks[0].ok === false && ch.checks[0].code === 1 && /bad\.txt is in the delivery/.test(ch.checks[0].tail) && /check nobad: red/.test(d1.text)
          && item('T-002').state === 'checks red' && of('outside.checked').pop()?.to === 'overseer' && noDespite.code === 1 && /--despite/.test(noDespite.text) && item('T-002').approvals.length === 0,
        JSON.stringify({ ch, d1: d1.text, noDespite })]);
    }

    // p5, p6: who approves; the integration task from the template
    {
      const worker = task(['outside', 'approve', 'T-002', '--by', 'builder-s1', '--despite', 'the marker file is fine'], { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-s1' });
      const self = task(['outside', 'approve', 'T-002', '--by', 'pat', '--permission', 'pat said yes in the studio chat', '--despite', 'the marker file is fine'], { STUDIO_LOCK_OWNER: 'overseer', CLAUDECODE: '1' });
      const owner = task(['outside', 'approve', 'T-002', '--by', 'pat', '--despite', 'the marker file is fine', '--note', 'looks right']);
      const it = item('T-002') || {};
      const ap = it.approvals?.[0] || {};
      const board = readText(path.join(S, 'studio', 'NEXT.md'));
      const t3 = /\*\*T-003\*\* \[P0\] \(`builder`\) — Wire in Crate model/.test(board);
      const eng = JSON.parse(readText(path.join(S, '.studio', 'engine', 'tasks.json')) || '{}')['T-003'] || {};
      const hand = readText(path.join(S, 'studio', 'handoffs', 'T-003.md'));
      const holds = JSON.parse(readText(path.join(S, 'studio', 'task-holds.json')) || '{}');
      await guard('3.10 (p5) approval by a worker session is refused, by the session that claimed and delivered it (on a person\'s permission) is refused, by the owner accepted; the record keeps who, how, when and why despite red checks (fails before this fix: no approval step existed)', () => [
        worker.code === 3 && self.code === 3 && /claimed or delivered/.test(self.text) && owner.code === 0 && ap.verdict === 'approved' && ap.by === 'pat' && ap.via === 'person' && ap.despite === 'the marker file is fine' && ap.note === 'looks right' && Number.isFinite(Date.parse(ap.at)) && of('outside.approved').length === 1,
        JSON.stringify({ worker, self, owner, ap })]);
      await guard('3.10 (p6) approval files the integration task from outside.kinds.<kind>.integrate with its lane, track and after, the delivery\'s notes and the inbox path in its hand-off; the outside item closes as plugged in (fails before this fix: integration was filed by hand)', () => [
        t3 && eng.track === 'engine:unity' && JSON.stringify(holds.tasks?.['T-003']?.after) === '["T-001"]' && /Part names: Lid, Body/.test(hand) && /\.studio\/inbox\/T-002\/files/.test(hand) && /crate\.obj/.test(hand)
          && it.state === 'plugged in' && JSON.stringify(it.plugged) === '["T-003"]' && of('outside.plugged').length === 1 && /\*\*T-002\*\*/.test(readText(path.join(S, 'studio', 'DONE.md'))) && !/\*\*T-002\*\*/.test(board),
        JSON.stringify({ owner: owner.text, eng, holds: holds.tasks?.['T-003'], hand: hand.slice(0, 400), it })]);
    }

    // p7: a re-delivery keeps the old manifest and notes the open tasks
    {
      W('delivery/crate.obj', 'v 0 0 1\n');
      fs.rmSync(path.join(del, 'bad.txt'));
      const d2 = task(['outside', 'deliver', 'T-002', '--from', del, '--by', 'overseer']);
      const m1 = JSON.parse(readText(box('T-002', 'manifest.1.json')) || '{}');
      const m2 = JSON.parse(readText(box('T-002', 'manifest.json')) || '{}');
      const n1 = readText(path.join(S, 'studio', 'handoffs', 'T-001.conductor.md'));
      const n3 = readText(path.join(S, 'studio', 'handoffs', 'T-003.conductor.md'));
      await guard('3.10 (p7) a second delivery replaces the inbox, keeps the old manifest as manifest.1.json and notes T-001 (uses) and T-003 (filed) with what changed by hash; the item stays plugged in (fails before this fix: a re-export reached no task)', () => [
        d2.code === 0 && m1.n === 1 && m2.n === 2 && !fs.existsSync(box('T-002', 'files/bad.txt')) && fs.existsSync(box('T-002', 'checks.1.json'))
          && /re-delivered .*changed crate\.obj \([0-9a-f]{7} → [0-9a-f]{7}\); removed bad\.txt/.test(n1) && /re-delivered/.test(n3) && item('T-002').state === 'plugged in',
        JSON.stringify({ d2: d2.text, n1, n3 })]);
    }

    // p6 (no template), p5 (stand-in), p8: the ledger and the owner page
    {
      task(['add', 'Research note', '--kind', 'outside', '--runner', 'cloud-agent', '--manifest', 'note', '--agent', 'prod-1']);
      task(['add', 'Barrel model', '--kind', 'outside', '--runner', '3d-tool', '--manifest', 'model', '--agent', 'prod-1']);
      W('note/report.md', '# Findings\nSources: a, b\n');
      W('barrel/barrel.obj', 'v 1 1 1\n');
      for (const [id, from] of [['T-004', 'note'], ['T-005', 'barrel']]) { task(['outside', 'claim', id, '--by', 'overseer']); task(['outside', 'deliver', id, '--from', path.join(T, from), '--by', 'overseer']); }
      fs.writeFileSync(path.join(S, 'studio', 'beta.json'), `${JSON.stringify({ on: true, by: 'pat', at: new Date().toISOString(), why: 'the push', agents: ['overseer'] }, null, 2)}\n`);
      g(S, ['add', '-A']); g(S, ['commit', '-qm', 'beta on', '--no-verify']);
      const si = task(['outside', 'approve', 'T-004', '--by', 'overseer'], { STUDIO_LOCK_OWNER: 'overseer' });
      const it4 = item('T-004') || { approvals: [] };
      const before = readText(path.join(S, 'studio', 'NEXT.md'));
      await guard('3.10 (p6b) the stand-in (beta mode\'s named agent, who claimed and delivered it) may approve; with no integrate template nothing is filed and the words say what to add; the stand-in\'s use is recorded (fails before this fix: no approval step existed)', () => [
        si.code === 0 && /nothing filed: studio\/game\.json sets no outside\.kinds\.note\.integrate/.test(si.text) && it4.state === 'approved' && it4.approvals[0].via === 'beta agent' && !/Research note \(/.test(before) && !/T-006/.test(before)
          && of('beta.use').some((e) => e.task === 'T-004' && e.meta?.kind === 'outside') && of('outside.plugged').length === 1,
        JSON.stringify({ si, it4 })]);
      const l = task(['outside', 'list']);
      const r = probe(SUP);
      const block = (r.page || '').split('\n').slice((r.page || '').split('\n').findIndex((x) => /^Outside the harness:/.test(x)));
      await guard('3.10 (p8) the ledger lists every outside item by runner with claimer, last beat, age and state, the approvals waiting on the owner first, and the owner page has the same block (fails before this fix: work outside the harness was in nobody\'s list)', () => [
        l.code === 0 && /^3 outside item\(s\); 1 wait\(s\) for the owner's approval/.test(l.text) && l.text.indexOf('T-005 [waiting approval]') < l.text.indexOf('3d-tool:') && /claimed by overseer, last beat \d+ min ago/.test(l.text)
          && /cloud-agent:\n\s+T-004 \[approved\]/.test(l.text) && /T-002 \[plugged in\]/.test(l.text) && /^Outside the harness:/.test(block[0] || '') && /T-005 \[waiting approval\]/.test(block.slice(0, 4).join('\n')) && (r.page || '').split('\n').length <= 61,
        JSON.stringify({ l: l.text, page: r.page })]);
    }
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the temp sweep */ }
  }
}
