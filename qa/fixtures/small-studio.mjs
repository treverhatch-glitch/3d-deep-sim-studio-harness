/**
 * qa/fixtures/small-studio.mjs — a studio in a temp folder made of this checkout's files: a git repository with one commit, the hooks on, a
 * signed-Bible waiver, no game. { dir, env, run(cmd…), node(file…), task(…), git(…), write, read, json, events, board, commit, end }.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from '../../harness/helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILES = [
  'harness',
  'scripts',
  '.claude',
  'studio',
  'engine/_unity',
  'engine/_threejs',
  'docs',
  'tools',
  'package.json',
  'package-lock.json',
  'README.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  'AGENTS.md',
  'AGENTS.lite.md',
  'CLAUDE.md',
  '.gitignore',
  '.gitattributes',
  '.env.example',
  'qa/controls-check.mjs',
  'qa/protected-check.mjs',
  'qa/regressions',
  'qa/fixtures/agents',
];

export function smallStudio(name, more = {}) {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `studio-${name}-`)));
  const dir = path.join(top, 'studio');
  const skip = /(^|[\\/])(node_modules|\.studio|obj|bin|Library)([\\/]|$)/;
  for (const f of FILES)
    if (fs.existsSync(path.join(ROOT, f)))
      fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true, filter: (x) => !skip.test(path.relative(ROOT, x)) });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const env = {
    ...Object.fromEntries(
      Object.entries(cleanEnv()).filter(
        ([k]) => !/^(STUDIO_(?!DOTNET)|AGENT_|CLAUDE|CODEX|CURSOR|ANTHROPIC|OPENAI|GEMINI|GITHUB_|CI$)/i.test(k),
      ),
    ),
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 64 }),
    STUDIO_RESERVE_RAM_GB: '0',
    STUDIO_DISK_MIN_FREE_GB: '1',
    STUDIO_HEAVY_POLL_MS: '50',
    STUDIO_TRAIN_DETACH: 'off',
    STUDIO_OWNER_KEY: path.join(top, 'owner.pem'),
    ...more,
  };
  const run = (cmd, args, o = {}) => {
    const r = spawnSync(cmd, args, {
      cwd: o.cwd || dir,
      env: { ...env, ...o.env },
      input: o.input,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 300000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ok: r.status === 0, code: r.status, text: `${r.stdout || ''}${r.stderr || ''}${r.error?.message || ''}` };
  };
  const git = (...a) => {
    const r = run('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a]);
    if (!r.ok) throw new Error(`git ${a.join(' ')}: ${r.text}`);
    return r.text.trim();
  };
  const at = (rel) => path.join(dir, rel);
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);
    return rel;
  };
  const read = (rel) => {
    try {
      return fs.readFileSync(at(rel), 'utf8');
    } catch {
      return '';
    }
  };
  const node = (file, ...a) => run(process.execPath, [file, ...a]);
  write('studio/game.json', { game: 'quiet', gates: {}, kickoff: { requireSignedV2: false } });
  fs.appendFileSync(at('.gitignore'), '\nnode_modules\n.studio/\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'The studio');
  node('scripts/install-hooks.mjs');
  return {
    top,
    dir,
    env,
    run,
    node,
    git,
    write,
    read,
    at,
    json: (rel) => JSON.parse(read(rel)),
    task: (...a) => node('harness/task.mjs', ...a),
    add: (title, ...a) => {
      const r = node('harness/task.mjs', 'add', title, ...a);
      const id = /"id":\s*"(T-\d+)"/.exec(r.text)?.[1];
      if (!id) throw new Error(`task add "${title}": ${r.text}`);
      return id;
    },
    commit: (msg, ...a) => {
      git('add', '-A');
      return git('commit', '-qm', msg, ...a);
    },
    events: () =>
      read('.studio/events.jsonl')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    done: (id) => read('studio/DONE.md').includes(`**${id}**`),
    open: (id) => read('studio/NEXT.md').includes(`**${id}**`),
    hold: (id) => {
      try {
        return JSON.parse(read('studio/task-holds.json')).tasks?.[id] || {};
      } catch {
        return {};
      }
    },
    end: () => fs.rmSync(top, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }),
  };
}

/** ok(what, good, seen) and end(name): one line a check, and a summary that sets the exit code. */
export function checks() {
  let passed = 0;
  let total = 0;
  return {
    ok(what, good, seen = '') {
      total += 1;
      if (good) passed += 1;
      console.log(
        good
          ? `PASS ${what}`
          : `FAIL ${what} -> ${String(typeof seen === 'string' ? seen : JSON.stringify(seen))
              .trim()
              .slice(-900)}`,
      );
    },
    end(name) {
      console.log(`${name} verify summary: ${passed}/${total} PASS`);
      process.exitCode = passed === total && total ? 0 : 1;
    },
  };
}
