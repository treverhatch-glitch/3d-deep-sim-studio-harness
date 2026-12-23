/**
 * qa/units/editor-service.mjs — an editor that stays open (harness/engines/unity/editor-service.mjs), against a stand-in that speaks the same
 * file protocol (qa/fixtures/fake-editor.mjs): one start serves many checks, a hung or dead one is replaced, and it is never two on a project.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { out } from './kit.mjs';

export default async function unit({ dir, run, report, tmpRoot }) {
  // The two sides name the same fields and kinds.
  const cs = fs.readFileSync(path.join(dir, 'engine/_unity/Assets/Editor/StudioService/StudioEditorService.cs'), 'utf8');
  const client = fs.readFileSync(path.join(dir, 'harness/engines/unity/editor-client.mjs'), 'utf8');
  const kinds = /KINDS = \[([^\]]*)\]/.exec(client)[1].match(/[\w-]+/g);
  report(
    'the template answers every kind of request the harness sends, only when it is started as a service',
    kinds.every((k) => cs.includes(`case "${k}"`)) && /if \(string\.IsNullOrEmpty\(Folder\)\) return;/.test(cs),
    kinds.filter((k) => !cs.includes(`case "${k}"`)).join(),
  );

  // A game's repository with two branches: one compiles, one carries an error (compile-error.txt is the stand-in's way to say so).
  const game = path.join(tmpRoot, 'game');
  fs.mkdirSync(path.join(game, 'Assets'), { recursive: true });
  fs.mkdirSync(path.join(game, 'ProjectSettings'));
  fs.writeFileSync(path.join(game, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.26f1\n');
  fs.writeFileSync(path.join(game, '.gitignore'), 'Temp/\n.fake-editor*\n');
  const git = (...a) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...a], {
      cwd: game,
      encoding: 'utf8',
      windowsHide: true,
    });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'game');
  git('branch', 'good');
  git('checkout', '-q', '-b', 'broken');
  fs.writeFileSync(path.join(game, 'compile-error.txt'), 'no such name');
  git('add', '-A');
  git('commit', '-qm', 'broken');
  git('checkout', '-q', 'main');
  const service = { heartbeatSec: 0.1, requestTimeoutMin: 0.05, startTimeoutMin: 0.3, graceSec: 0.5 };
  fs.writeFileSync(
    path.join(dir, 'studio/game.json'),
    JSON.stringify({ game: 'quiet', engines: { unity: { gateWorktree: game, target: 'main', service } } }),
  );
  const env = { STUDIO_UNITY: path.join(dir, 'qa/fixtures/fake-editor.mjs'), STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_WAIT_MIN: '0.1' };
  const editor = (args, more = {}) => {
    const r = run(dir, `node harness/engines/unity/editor-service.mjs ${args}`, { ...env, ...more });
    return { code: r.status, text: out(r) };
  };
  const tree = path.join(dir, '.studio/editor-service/unity-tree');
  const starts = () => {
    try {
      return fs.readFileSync(path.join(tree, '.fake-editor-starts'), 'utf8').trim().split('\n').length;
    } catch {
      return 0;
    }
  };
  const tell = (v) => fs.writeFileSync(path.join(tree, '.fake-editor.json'), JSON.stringify(v));
  try {
    const off = editor('check --branch good', { STUDIO_EDITOR_SERVICE: 'off' });
    report(
      'switched off, a check is NOT RUN (exit 3) and no editor starts',
      off.code === 3 && /NOT RUN/.test(off.text) && starts() === 0,
      off.text,
    );
    const good = editor('check --branch good --capture Assets/Main.unity');
    report(
      'a branch that compiles passes, with a picture',
      good.code === 0 && /PASS good/.test(good.text) && /picture: .*Main\.png/.test(good.text),
      good.text,
    );
    const bad = editor('check --branch broken');
    report('one that does not says the file, the line and the error', bad.code === 1 && /Broken\.cs\(3\): CS0103/.test(bad.text), bad.text);
    report('both in the same editor: it started once', starts() === 1, starts());
    report('it is left open, and status says so', /check: open and well/.test(editor('status').text), editor('status').text);
    const none = editor('check --branch no-such');
    report('a branch that is not there is said', none.code === 1 && /has no branch no-such/.test(none.text), none.text);
    tell({ dieOnce: 'compile' });
    const died = editor('check --branch good');
    const after = editor('check --branch good');
    report(
      'an editor that dies on a request: that check is NOT RUN, never green; the next starts a new one and passes',
      died.code === 3 && after.code === 0 && starts() === 2,
      `${died.text}\n${after.text}\n${starts()}`,
    );
    tell({ hangOnce: 'compile' });
    const hung = editor('check --branch good');
    report(
      'one that hangs is ended after its time',
      hung.code === 3 && /NOT RUN/.test(hung.text) && editor('check --branch good').code === 0 && starts() === 3,
      hung.text,
    );
    editor('stop');
    report(
      'stop ends it and frees the project',
      !fs.existsSync(path.join(tree, 'Temp/UnityLockfile')) || !/open and well/.test(editor('status').text),
      editor('status').text,
    );
    fs.mkdirSync(path.join(game, 'Temp'), { recursive: true });
    fs.writeFileSync(path.join(game, 'Temp/UnityLockfile'), '');
    const second = editor(`start --instance land --project "${game}"`);
    report('a project a person has open is refused (exit 3)', second.code === 3 && /another editor has/.test(second.text), second.text);
  } finally {
    for (const i of ['check', 'land']) editor(`stop --instance ${i}`);
  }
}
