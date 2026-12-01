/**
 * qa/selftest-320e.mjs — 3.20 (e): the game tester builds in its own clean copy at the run's commit. The copy was the
 * whole-game check's (harness/whole-game.mjs, removed in 3.20); the tester keeps it in harness/tester.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

export async function selftest320E({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s320e-${process.pid}`);
  fs.mkdirSync(path.join(T, 'studio'), { recursive: true });
  const git = (...a) => spawnSync('git', ['-c', 'user.name=selftest', '-c', 'user.email=selftest@example.invalid', ...a], { cwd: T, encoding: 'utf8', windowsHide: true });
  const commit = (text) => { fs.writeFileSync(path.join(T, 'game.txt'), text); git('add', '-A'); git('commit', '-qm', text); return git('rev-parse', 'HEAD').stdout.trim(); };
  git('init', '-q');
  fs.writeFileSync(path.join(T, 'studio', 'notes.md'), 'the studio\'s own\n');
  const sha1 = commit('one');
  const sha2 = commit('two');
  const savedEv = process.env.AGENT_EVENTS_FILE;
  process.env.AGENT_EVENTS_FILE = path.join(T, '.studio', 'events.jsonl');
  try {
    const t = await import(pathToFileURL(path.join(dir, 'harness', 'tester.mjs')).href);
    const build = async (id, sha) => {
      fs.mkdirSync(t.runDir(T, id), { recursive: true });
      fs.writeFileSync(path.join(t.runDir(T, id), 'run.json'), JSON.stringify({ sha, config: { copy: ['game.txt'] } }));
      const r = await t.buildRun(T, id, {});
      let dist = null;
      try { dist = fs.readFileSync(path.join(t.runDir(T, id), 'dist', 'game.txt'), 'utf8'); } catch {}
      return { r, dist };
    };
    const a = await build('r1', sha1);
    const copy = path.join(T, '.studio', 'tester-wt');
    const linked = fs.existsSync(path.join(copy, 'studio', 'notes.md')) && fs.realpathSync(path.join(copy, 'studio')) === fs.realpathSync(path.join(T, 'studio'));
    const b = await build('r2', sha2);
    await guard('3.20 (e1) the tester builds the run\'s commit in .studio/tester-wt, not the main checkout (whose HEAD and files stay), with the studio folder linked from main, and moves the same copy to the next run\'s commit (fails if the copy moved out of harness/whole-game.mjs is lost)', () => [
      a.r.ok && a.dist === 'one' && b.r.ok && b.dist === 'two' && linked
        && git('rev-parse', 'HEAD').stdout.trim() === sha2 && fs.readFileSync(path.join(T, 'game.txt'), 'utf8') === 'two',
      JSON.stringify({ a, b, linked })]);
  } finally {
    if (savedEv === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = savedEv;
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
  }
}
