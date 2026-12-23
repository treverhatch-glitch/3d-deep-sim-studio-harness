/**
 * qa/selftest-340d.mjs — 3.40 (d): prompts name the agent (no $STUDIO_ variable the permission check refuses), read-only
 * git in the agent's own engine lane, the futility check reads its own session's part of the log, the "make the lesson a
 * check" ladder files a line in studio/HARNESS-TASKS.md (no board task), and a planned refresh that leaves uncommitted
 * work is `continues`, not no-work. Pure functions of the copied repo; no session is launched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

export async function selftest340D({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340d-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const J = (x) => JSON.stringify(x);
  const agentM = await imp('agent.mjs');
  const allow = await imp('allowlist.mjs');

  // ---- d1: the launch prompt names the agent ----
  await guard('3.40 (d1) the built prompt of a launched agent names the agent and holds no $STUDIO_ or %STUDIO_ variable, for the roles that have their own text and for a lane copy with no lane (fails before: it wrote $STUDIO_LOCK_OWNER into the commands)', () => {
    const rows = ['builder', 'director', 'producer', 'qa-playtester'].map((role) => {
      const p = agentM.sessionPromptParts({ role, agent: 'zed-7', model: 'm1', task: 'T-1', copy: { branch: 'lane/zed-7', laneless: true }, tool: 'claude' });
      const text = `${p.stable}\n${p.volatile}`;
      return { role, named: text.includes('--agent zed-7') || text.includes('--owner zed-7'), vars: (text.match(/[$%]STUDIO_\w+/g) || []).slice(0, 3) };
    });
    return [rows.every((r) => r.named && !r.vars.length), J(rows)];
  });

  // ---- d2 / d3: read-only git in the own engine lane ----
  const own = 'C:/work/engine-own'; const other = 'C:/work/engine-other'; const main = 'C:/work/main';
  const verbs = ['show', 'ls-files', 'grep', 'rev-parse', 'merge-base', 'blame', 'cat-file'];
  const runs = (list, deny, cmd) => list.some((r) => r.startsWith('Bash(') && allow.ruleMatches(r.slice(5, -1), cmd)) && !deny.some((r) => allow.ruleMatches(r.slice(5, -1), cmd));
  const withEng = allow.allowedToolsList({ engineDir: own }); const noEng = allow.allowedToolsList({});
  const deny = allow.deniedToolsList({ engineDir: own });
  await guard('3.40 (d2) git show, ls-files, grep, rev-parse, merge-base, blame and cat-file run in the own engine lane, and not in another lane or the main checkout (those rules are exactly what they were without an engine lane) (fails before: only status, diff, log, add, commit)', () => {
    const ownOk = verbs.map((v) => [v, runs(withEng, deny, `git -C ${own} ${v} HEAD`)]).filter(([, ok]) => !ok).map(([v]) => v);
    const same = [other, main].flatMap((d) => verbs.map((v) => `git -C ${d} ${v} HEAD`)).filter((c) => runs(withEng, deny, c) !== runs(noEng, [], c));
    const wrote = ['push', 'reset', 'checkout'].filter((v) => runs(withEng, deny, `git -C ${own} ${v} x`));
    return [!ownOk.length && !same.length && !wrote.length, J({ ownOk, same, wrote })];
  });
  const tools = await imp('tool-adapters.mjs');
  await guard('3.40 (d3) git -C <own lane> show --output=x (and its abbreviation --out=x, and git grep -O<cmd>) is refused, a plain show is not; the launcher passes the deny rules as --disallowedTools (fails before: no deny rules)', () => {
    const bad = [`git -C ${own} show --output=x HEAD`, `git -C ${own} show --out=x HEAD`, `git -C ${own} grep -Ocmd foo`, `git -C ${own} cat-file --output=x HEAD`];
    const open = bad.filter((c) => runs(withEng, deny, c));
    const argv = tools.toolCommand('claude', { model: 'm', file: 'f', prompt: 'p', engineDir: own }).argv;
    const plain = tools.toolCommand('claude', { model: 'm', file: 'f', prompt: 'p' }).argv;
    return [!open.length && runs(withEng, deny, `git -C ${own} show HEAD:a.txt`) && argv.includes('--disallowedTools') && !plain.includes('--disallowedTools'), J({ open, flag: argv.includes('--disallowedTools') })];
  });

  // ---- d4: the futility check reads this session's part of the log ----
  const fut = await imp('futility.mjs');
  await guard('3.40 (d4) a session\'s weighted tokens count only the log from its logFrom: an earlier session\'s tokens before it do not (fails before: the whole file was read)', () => {
    const line = (id, n) => `${J({ type: 'assistant', message: { id, usage: { input_tokens: n, output_tokens: 0 } } })}\n`;
    const rel = path.relative(dir, path.join(T, 'a.log'));
    const old = line('m1', 100000);
    fs.writeFileSync(path.join(T, 'a.log'), old + line('m2', 700));
    const full = fut.readLogTokens({ log: rel });
    const mine = fut.readLogTokens({ log: rel, logFrom: Buffer.byteLength(old) });
    return [mine === 700 && full === 100700, J({ mine, full })];
  });

  // ---- d5 / d6: the lesson ladder files a line, not a board task ----
  const learn = await imp('learn.mjs');
  const task = await imp('task.mjs');
  const rep = [{ id: 'sig-d5d5d5d5', signature: 'task.not_done: zebra quilting', sample: `T-1 not done yet: ${'x'.repeat(300)}`, count: 4, days: ['2026-10-01', '2026-10-02'], lesson: 'Hand back early', lessonAt: null, afterLesson: 0 }];
  const boardN = () => { const q = task.parseNextQueue(); return q.inProgress.length + q.backlog.length + q.done.length; };
  const file = path.join(dir, 'studio', 'HARNESS-TASKS.md');
  const lessonLines = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split(/\r?\n/).filter((l) => l.includes('task.not_done: zebra quilting'));
  const before = boardN();
  const first = learn.ladder({ rep });
  const afterOne = lessonLines();
  await guard('3.40 (d5) a lesson past its threshold adds one line (date | signature | count | message cut to 160) to studio/HARNESS-TASKS.md and no task to the board (fails before: a builder task "Make the lesson a check")', () => {
    const parts = (afterOne[0] || '').split(' | ');
    return [first.length === 1 && afterOne.length === 1 && boardN() === before && parts.length === 4 && parts[2] === '4' && parts[3].length <= 160, J({ first, afterOne, before, after: boardN() })];
  });
  learn.ladder({ rep });
  await guard('3.40 (d6) the same signature again adds nothing', () => [lessonLines().length === 1 && boardN() === before, J({ lines: lessonLines().length })]);

  // ---- d7 / d8 / d9: a planned refresh that continues is not no-work ----
  const so = await imp('session-outcome.mjs');
  const base = { agent: 'zed-7', task: 'T-1', startedAt: '2026-10-01T00:00:00.000Z', events: [{ type: 'task.start', task: 'T-1', agent: 'zed-7', ts: '2026-10-01T00:01:00.000Z' }], counts: false };
  await guard('3.40 (d7) a refresh with uncommitted changes in the lane: continues true, noWork false, dirtyFiles set (fails before: noWork true)', () => {
    const o = so.sessionOutcome({ ...base, commits: 0, refreshed: true, dirtyFiles: 3 });
    return [o.continues === true && o.noWork === false && o.dirtyFiles === 3 && o.claimed === true && o.done === false && 'why' in o && 'ms' in o, J(o)];
  });
  await guard('3.40 (d8) a refresh with a clean lane and no commit is still no-work', () => {
    const o = so.sessionOutcome({ ...base, commits: 0, refreshed: true, dirtyFiles: 0 });
    return [o.noWork === true && !o.continues && !('dirtyFiles' in o), J(o)];
  });
  await guard('3.40 (d9) a normal end is unchanged: with a commit, and without one (dirty files do not matter unless the session was refreshed)', () => {
    const a = so.sessionOutcome({ ...base, commits: 2, counts: true });
    const b = so.sessionOutcome({ ...base, commits: 0, counts: true, dirtyFiles: 4 });
    return [a.noWork === false && !a.continues && b.noWork === true && !b.continues && !('dirtyFiles' in b), J({ a, b })];
  });

  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
