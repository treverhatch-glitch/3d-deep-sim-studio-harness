/**
 * qa/units/warm-land.mjs — a land with an editor that stays open (harness/land-warm.mjs, harness/engines/unity/warm-tests.mjs): when it may be
 * asked, that its green counts, that its red is judged by a cold one, and that a disagreement makes every land cold for a day. The
 * editor is a stand-in that speaks the service's file protocol (qa/fixtures/fake-editor.mjs): no real editor is proven here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export default async function unit({ dir, report, tmpRoot }) {
  const { plan, settle } = await import(pathToFileURL(path.join(dir, 'harness', 'land-warm.mjs')).href);
  const root = path.join(tmpRoot, 'warm-root');
  const on = { landWarm: true };
  const day = 24 * 3600000;
  const now = Date.parse('2026-12-01T08:00:00Z');
  report('a studio that did not ask for it never has a warm land', !plan(root, 'unity', {}, now).warm);
  report(
    'the first land is cold: nothing has been controlled yet',
    /control/.test(plan(root, 'unity', on, now).why) && !plan(root, 'unity', on, now).warm,
  );
  settle(root, 'unity', { cold: true }, now);
  report(
    'after a cold land the open editor is asked, for a day',
    plan(root, 'unity', on, now + day - 1000).warm && !plan(root, 'unity', on, now + day + 1000).warm,
  );
  settle(root, 'unity', { cold: true }, now + day);
  settle(root, 'unity', { apart: 'EditMode red' }, now + day + 1000);
  report(
    'when the two disagree every land is cold for a day, and it says why',
    /disagreed/.test(plan(root, 'unity', on, now + day + 2000).why) && !plan(root, 'unity', on, now + day + 2000).warm,
  );

  const game = path.join(tmpRoot, 'warm-game');
  fs.mkdirSync(path.join(game, 'ProjectSettings'), { recursive: true });
  fs.writeFileSync(path.join(game, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.26f1\n');
  fs.writeFileSync(
    path.join(dir, 'studio/game.json'),
    JSON.stringify({
      game: 'quiet',
      engines: {
        unity: {
          folder: game,
          target: 'main',
          service: { heartbeatSec: 0.1, requestTimeoutMin: 0.1, startTimeoutMin: 0.3, graceSec: 0.5 },
        },
      },
    }),
  );
  const script = path.join(tmpRoot, 'warm.mjs');
  fs.writeFileSync(
    script,
    `import fs from 'node:fs';
const { warmEditor } = await import(${JSON.stringify(pathToFileURL(path.join(dir, 'harness/engines/unity/warm-tests.mjs')).href)});
const { STAGES } = await import(${JSON.stringify(pathToFileURL(path.join(dir, 'harness/land-stages.mjs')).href)});
const [dir, root, env] = [${JSON.stringify(game)}, ${JSON.stringify(dir)}, process.env];
const said = [];
const at = { dir, root, env, engine: 'unity', cfg: {}, counts: {}, quarantine: '', warm: true, log: (l) => said.push(l), base: 'x', head: 'x', project: '' };
const open = warmEditor.open({ dir, root, env });
const green = open.ok ? STAGES.edit(at) : open;
fs.writeFileSync(dir + '/.fake-editor.json', '{"testRed":true}');
const w = warmEditor.tests({ dir, platform: 'EditMode', root, env });
const red = STAGES.edit(at);
console.log(JSON.stringify({ open, green, w, red, warm: at.warm, said, left: fs.readdirSync(dir).filter((f) => f.startsWith('TestResults-warm')) }));
warmEditor.close({ root, env });
`,
  );
  const r = spawnSync(process.execPath, [script], {
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
    env: {
      ...process.env,
      STUDIO_UNITY: path.join(dir, 'qa/fixtures/fake-editor.mjs'),
      STUDIO_UNITY_MIN_FREE_GB: '0',
      STUDIO_HEAVY_WAIT_MIN: '0.1',
    },
  });
  let got = {};
  try {
    got = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('{')));
  } catch {
    /* said below */
  }
  const seen = `${r.stdout}${r.stderr}`.slice(-1500);
  report(
    'the open editor runs the tests of the land and its green counts, with nothing left behind',
    got.green?.ok && got.green.total === 1 && !got.left?.length,
    seen,
  );
  report('its red names the test', got.w?.ran && !got.w.ok && /Tests\.Works/.test(got.w.problems.join()), seen);
  report(
    'its red is no verdict: it is closed and a cold editor is asked',
    got.warm === false && got.said?.some((l) => /a cold one judges/.test(l)),
    seen,
  );
}
