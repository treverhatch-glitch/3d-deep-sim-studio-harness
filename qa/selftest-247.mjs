/**
 * qa/selftest-247.mjs — the 2.47.0 checks: an engine project in its own repo (npm run engine -- link), its build
 * target and browser export, and the CI switch to a self-hosted runner.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gitAsTShort as g, out } from './kit.mjs';

export async function selftest247({ dir, run, report, tmpRoot }) {
  const env = { STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off' };

  // A game whose Unity project is a repo beside the studio.
  fs.mkdirSync(path.join(dir, 'game/runway'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'game/runway/package.json'), '{"name":"runway"}');
  fs.mkdirSync(path.join(dir, 'studio'), { recursive: true });
  const gj = path.join(dir, 'studio/game.json');
  fs.writeFileSync(gj, JSON.stringify({ ...(fs.existsSync(gj) ? JSON.parse(fs.readFileSync(gj, 'utf8')) : {}), game: 'runway' }));
  const port = path.join(tmpRoot, `runway-unity-247-${process.pid}`);
  fs.cpSync(path.join(dir, 'engine/_unity'), port, { recursive: true });
  g(port, 'init', '-q', '-b', 'main'); g(port, 'add', '-A'); g(port, 'commit', '-qm', 'port start');
  const rel = path.relative(dir, port).split(path.sep).join('/');
  const link = run(dir, `node harness/engine.mjs link unity "${rel}" --build windows --by prod-1`, env);
  const tf = path.join(dir, 'engine/runway/engine.json');
  const t = (() => { try { return JSON.parse(fs.readFileSync(tf, 'utf8')); } catch { return {}; } })();
  const sim = run(dir, 'node harness/engines/unity/unity.mjs purity', env);
  report('2.47.0: npm run engine -- link unity <repo> records a port that lives in its own repo beside the studio (folder, remote and commit, gate, parity, Windows build, no browser export, the web rule folders) without copying anything into it, and the Unity checks find it from the track', link.status === 0 && t.folder === rel && t.engine === 'unity' && t.game === 'runway' && t.buildTarget === 'windows' && t.webExport === null && t.repo?.sha && t.gate === `node harness/engines/unity/unity.mjs gate ${rel}` && t.parity?.web === 'node web-side-247.mjs {seeds}' && JSON.stringify(t.portSource) === '["game/runway/src"]' && !fs.existsSync(path.join(port, 'engine.json')) && sim.status === 0 && /PASS sim purity/.test(out(sim)), `${out(link)}\n${JSON.stringify(t)}\n${out(sim)}`);

  // The build's default target comes from the track; without the editor it says so for the Windows build.
  const b = run(dir, 'node harness/engines/unity/unity.mjs build', { ...env, STUDIO_UNITY: path.join(tmpRoot, 'no-unity-247') });
  report('2.47.0: with the track\'s build target set to windows, npm run engine:build makes the Windows build by default (here: no editor, so it says so for Windows)', b.status !== 0 && /Windows build also needs that platform's module/.test(out(b)), out(b));

  // CI: every GitHub-hosted job is skipped when HARNESS_RUNNER is self-hosted, and one self-hosted job runs instead.
  // Windows checks out with CRLF line endings: compare on plain newlines.
  const ci = fs.readFileSync(path.join(dir, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n').split(/^jobs:\n/m)[1] || '';
  const jobs = [...ci.matchAll(/^ {2}([a-z0-9-]+):\n((?: {4}.*\n|\n)*)/gm)].map((m) => ({ name: m[1], body: m[2] }));
  const hosted = jobs.filter((j) => j.name !== 'self-hosted');
  const self = jobs.find((j) => j.name === 'self-hosted');
  report('2.47.0: CI switches to the owner\'s PC with one variable: every GitHub-hosted job is skipped when HARNESS_RUNNER is self-hosted, and a self-hosted Windows job runs the release checks and the Unity template instead', hosted.length >= 6 && hosted.every((j) => /if: .*vars\.HARNESS_RUNNER != 'self-hosted'/.test(j.body)) && self && /if: vars\.HARNESS_RUNNER == 'self-hosted'/.test(self.body) && /runs-on: \[self-hosted, Windows\]/.test(self.body) && /scripts\/release\.mjs/.test(self.body) && /check-unity-template\.mjs/.test(self.body), JSON.stringify(jobs.map((j) => [j.name, (j.body.match(/if: .*/) || [''])[0]])));
}
