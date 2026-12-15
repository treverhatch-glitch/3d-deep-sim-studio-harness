// Selftest for studio/handoff/apply-queued-tasks.mjs: the idempotent replay of queued-tasks.json onto the board.
// Runs the script against the throwaway copy's own board (--root dir), with fixture files written to tmpRoot.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT_REL = path.join('studio', 'handoff', 'apply-queued-tasks.mjs');
const JSON_REL = path.join('studio', 'handoff', 'queued-tasks.json');

function parseLastJson(text) {
  const s = String(text || '');
  const at = s.lastIndexOf('\n{');
  const start = s.startsWith('{') ? 0 : at < 0 ? -1 : at + 1;
  if (start < 0) return null;
  try { return JSON.parse(s.slice(start)); } catch { return null; }
}

export async function selftestC6Handoff({ dir, report, tmpRoot, root = null }) {
  // The script is taken from the copy when the copy has studio/handoff (a copy leaves the studio's own folders out), else
  // from the tree under test (root, given by qa/selftest.mjs) or UNIT_ROOT.
  const base = fs.existsSync(path.join(dir, SCRIPT_REL)) ? dir : (root || process.env.UNIT_ROOT || dir);
  const script = path.join(base, SCRIPT_REL);
  const shipped = path.join(base, JSON_REL);

  const run = (args) => {
    const r = spawnSync(process.execPath, [script, ...args, '--root', dir], {
      cwd: dir, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    return { status: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
  };
  const boardFiles = () => ['NEXT.md', 'DONE.md']
    .map((f) => { const p = path.join(dir, 'studio', f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; })
    .join('\u0000');
  const markers = () => {
    const r = spawnSync(process.execPath, [path.join(dir, 'harness', 'task.mjs'), 'list', '--all'], {
      cwd: dir, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    const q = parseLastJson(r.stdout) || {};
    const found = new Map();
    for (const t of [...(q.inProgress || []), ...(q.backlog || []), ...(q.done || [])]) {
      for (const m of JSON.stringify(t).matchAll(/\[queued:([^\]]+)\]/g)) if (!found.has(m[1])) found.set(m[1], t.id);
    }
    return found;
  };
  const writeFixture = (name, tasks) => {
    const p = path.join(tmpRoot, `${name}.json`);
    fs.writeFileSync(p, JSON.stringify({ schema: 1, note: 'fixture', tasks }, null, 2));
    return p;
  };
  const entry = (key, title, extra = {}) => ({
    dedupeKey: key, repo: 'G', title, track: 'web', priority: 'P2', body: `body of ${key}`, ...extra,
  });
  const lines = (out) => out.split('\n').filter(Boolean);
  const lastLine = (out) => lines(out).pop() || '';

  // (1) the shipped file validates; a dry run queues nothing and leaves the board bytes alone.
  {
    const before = boardFiles();
    const r = run(['--file', shipped]);
    const n = JSON.parse(fs.readFileSync(shipped, 'utf8')).tasks.length;
    const wouldLines = lines(r.out).filter((l) => l.startsWith('WOULD_QUEUE ')).length;
    report('C6 handoff: the shipped queued-tasks.json validates as a dry run (exit 0, one WOULD_QUEUE per entry)',
      r.status === 0 && wouldLines === n, `exit ${r.status}, WOULD_QUEUE ${wouldLines} of ${n}\n${r.out}\n${r.err}`);
    report('C6 handoff: the dry run changes no board file', boardFiles() === before, 'board bytes changed');
  }

  // (2) a three-entry fixture, applied: three QUEUED lines with ids; the board holds three markers.
  const first = writeFixture('first', [
    entry('c6-fix:alpha', 'Alpha fixture task one'),
    entry('c6-fix:beta', 'Beta fixture task two'),
    entry('c6-fix:gamma', 'Gamma fixture task three'),
  ]);
  {
    const r = run(['--apply', '--file', first]);
    const q = lines(r.out).filter((l) => /^QUEUED c6-fix:\S+ -> T-\d+$/.test(l));
    const onBoard = markers();
    report('C6 handoff: --apply on three entries queues three (QUEUED lines with ids, exit 0)',
      r.status === 0 && q.length === 3 && ['alpha', 'beta', 'gamma'].every((k) => onBoard.has(`c6-fix:${k}`)),
      `exit ${r.status}\n${r.out}\n${r.err}`);
  }

  // (3) the owner's test: the same command again queues nothing and leaves the board files byte-identical.
  {
    const before = boardFiles();
    const r = run(['--apply', '--file', first]);
    const skipped = lines(r.out).filter((l) => l.startsWith('SKIPPED_EXISTS ')).length;
    report('C6 handoff: a second --apply queues zero (three SKIPPED_EXISTS, exit 0, board byte-identical)',
      r.status === 0 && skipped === 3 && !/^QUEUED /m.test(r.out) && boardFiles() === before,
      `exit ${r.status}\n${r.out}\n${r.err}`);
  }

  // (4) a fourth entry added to the file is the only one queued on the next run.
  {
    const fourth = writeFixture('fourth', [
      entry('c6-fix:alpha', 'Alpha fixture task one'),
      entry('c6-fix:beta', 'Beta fixture task two'),
      entry('c6-fix:gamma', 'Gamma fixture task three'),
      entry('c6-fix:delta', 'Delta fixture task four'),
    ]);
    const r = run(['--apply', '--file', fourth]);
    const queued = lines(r.out).filter((l) => l.startsWith('QUEUED ')).map((l) => l.split(' ')[1]);
    const skipped = lines(r.out).filter((l) => l.startsWith('SKIPPED_EXISTS ')).length;
    report('C6 handoff: a fourth entry is the only one queued on the third run',
      r.status === 0 && queued.length === 1 && queued[0] === 'c6-fix:delta' && skipped === 3,
      `exit ${r.status}\n${r.out}\n${r.err}`);
  }

  // (5) an entry the board refuses (a title that starts with "--" is read by task add as a flag) gives a
  // REFUSED line with the board's reason and exit 1; the other entries are still filed.
  {
    const mixed = writeFixture('refused', [
      entry('c6-fix:refused', '--Refused by the board'),
      entry('c6-fix:epsilon', 'Epsilon fixture task six'),
    ]);
    const r = run(['--apply', '--file', mixed]);
    const refusedLine = lines(r.out).find((l) => l.startsWith('REFUSED c6-fix:refused: '));
    const epsilonQueued = markers().has('c6-fix:epsilon');
    report('C6 handoff: a board refusal gives REFUSED with the reason, exit 1, and the other entries are filed',
      r.status === 1 && Boolean(refusedLine) && refusedLine.length > 'REFUSED c6-fix:refused: '.length && epsilonQueued,
      `exit ${r.status}\n${r.out}\n${r.err}`);
  }

  // (6) validation: a duplicate key, a bad key and a missing title each exit 2 and file nothing.
  {
    const cases = {
      duplicate: [entry('c6-fix:dup', 'Duplicate key one'), entry('c6-fix:dup', 'Duplicate key two')],
      badkey: [entry('Bad Key!', 'Bad key fixture task')],
      notitle: [{ dedupeKey: 'c6-fix:notitle', repo: 'G', track: 'web', body: 'no title here' }],
    };
    for (const [name, tasks] of Object.entries(cases)) {
      const before = boardFiles();
      const r = run(['--apply', '--file', writeFixture(`bad-${name}`, tasks)]);
      report(`C6 handoff: ${name} in the file exits 2 and files nothing`,
        r.status === 2 && boardFiles() === before && !/^(QUEUED|WOULD_QUEUE|REFUSED) /m.test(r.out),
        `exit ${r.status}\n${r.out}\n${r.err}`);
    }
  }

  // (7) the script's own text: no .studio path, no fs.writeFile or fs.appendFile.
  {
    const text = fs.readFileSync(script, 'utf8');
    report('C6 handoff: the script names no .studio path and calls no writeFile or appendFile',
      !text.includes('.studio') && !/fs\.(writeFile|appendFile)\b/.test(text),
      'the script text has .studio or a write call');
  }

  // (8) --json gives one object with the same counts as the lines.
  {
    const j = writeFixture('json', [
      entry('c6-fix:zeta', 'Zeta fixture task seven'),
      entry('c6-fix:eta', 'Eta fixture task eight'),
    ]);
    const r = run(['--apply', '--json', '--file', j]);
    const obj = parseLastJson(r.out);
    const ok = r.status === 0 && obj && obj.apply === true && obj.queued === 2 && obj.skipped === 0 && obj.refused === 0
      && Array.isArray(obj.rows) && obj.rows.length === 2;
    report('C6 handoff: --json prints one object with the same counts (queued 2, skipped 0, refused 0)', ok,
      `exit ${r.status}\n${r.out}\n${r.err}`);
  }
}
