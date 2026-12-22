/**
 * qa/pipeline-probes/asset.mjs — R9 of the asset row: a real `task done` in a temp studio whose game.json has no assets
 * block, for a task that is not on the asset track. Bad: a PNG with no ledger row. Good: a PNG whose row says where it
 * came from. mediaStudio is the temp studio (also the audio probe's and qa/verify-pipe-media.mjs's).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** What a done runs besides the media gates and this check is not about: other gates, budgets, the watchdog, wakes. */
const ENV = { STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_TRAIN: 'off',
  STUDIO_DONE_GAME_GATES: 'skip', STUDIO_VISUAL_GATE: 'off', STUDIO_DONE_NOOP: 'allow', STUDIO_REACHABILITY: 'off',
  STUDIO_HOOKS_CHECK: 'off', STUDIO_WEAKENED_TESTS: 'off', STUDIO_DONE_UNITY_GATE: 'skip' };
const COPIED = ['harness', 'scripts', '.claude', 'studio', 'package.json', 'AGENTS.md', 'AGENTS.lite.md'];

/** The shell's own studio settings would point the copy at another studio's board. */
function cleanEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(STUDIO_|AGENT_EVENTS_FILE|CLAUDE|npm_lifecycle)/.test(k)));
  return { ...env, ...ENV };
}

/** An image header of w x h pixels: all the asset checks read. */
export function png(w, h) {
  const b = Buffer.alloc(45);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = 6;
  b.write('IEND', 37, 'latin1');
  return b;
}

/**
 * A temp studio with the harness of the checkout at root: { dir, env, write, json, commit, node, add, done, record, end }.
 * qa/ is copied without the self-tests; the asset ledger is empty and game.json holds only `game`.
 */
export function mediaStudio(root, game = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-media-'));
  for (const rel of COPIED) if (fs.existsSync(path.join(root, rel))) fs.cpSync(path.join(root, rel), path.join(dir, rel), { recursive: true });
  const noTests = (f) => !/[\\/](selftest[^\\/]*|verify-[^\\/]*|fixtures|golden)$/.test(f);
  fs.cpSync(path.join(root, 'qa'), path.join(dir, 'qa'), { recursive: true, filter: noTests });
  const env = cleanEnv();
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
    return rel;
  };
  const json = (rel, v) => write(rel, JSON.stringify(v, null, 2));
  const run = (cmd, args, more = {}) => spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...env, ...more } });
  const git = (...a) => {
    const r = run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a]);
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr || r.error?.message}`);
    return r;
  };
  const node = (args, more) => { const r = run(process.execPath, args, more); return { code: r.status, text: `${r.stdout}${r.stderr}` }; };
  const commit = (msg) => { git('add', '-A'); git('commit', '-qm', msg, '--no-verify', '--allow-empty'); };
  json('studio/game.json', game);
  json('studio/assets/manifest.json', { assets: [] });
  write('.gitignore', 'node_modules\n.studio/\n');
  git('init', '-q', '-b', 'main');
  commit('start');
  /** A started task of `who`, not on the asset track. */
  const add = (title, who) => {
    const r = node(['harness/task.mjs', 'add', `Plan ${title}`, '--role', 'asset-3d', '--prototype']);
    const id = (r.text.match(/"id":\s*"(T-\d+)"/) || [])[1];
    if (!id) throw new Error(`no task was added: ${r.text.slice(-400)}`);
    const s = node(['harness/task.mjs', 'start', id, '--agent', who]);
    if (s.code !== 0) throw new Error(`${id} did not start: ${s.text.slice(-400)}`);
    return id;
  };
  const done = (id, who, ...more) => node(['harness/task.mjs', 'done', id, '--agent', who, ...more]);
  const record = (domain, id) => {
    const f = path.join(dir, '.studio', 'records', domain, `${id}.json`);
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  };
  return { dir, env, write, json, commit, node, add, done, record, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** A real done of one task that changed one file: { out, verdict, detail }. */
export function closeWith(s, domain, who, prepare) {
  const id = s.add(`${domain} probe of ${who}`, who);
  prepare();
  s.commit(`${id}: ${domain} probe`);
  const out = s.done(id, who);
  const verdict = s.record(domain, id)?.verdict || 'no record';
  return { out, verdict, detail: `exit ${out.code}, record: ${verdict}, ${out.text.trim().slice(-500)}` };
}

export async function probe({ root }) {
  const s = mediaStudio(root);
  try {
    const bad = closeWith(s, 'asset', 'probe-a', () => s.write('assets/tex/loose.png', png(64, 64)));
    const good = closeWith(s, 'asset', 'probe-b', () => {
      const file = s.write('assets/tex/wall.png', png(128, 64));
      const intake = { status: 'passed', rules: [] };
      s.json('studio/assets/manifest.json', { assets: [{ id: 'A-1', file, use: 'game', licence: 'own work', source: 'made by probe-b', intake }] });
    });
    return {
      bad: { ok: bad.out.code !== 0 && /FAIL licence assets\/tex\/loose\.png/.test(bad.out.text) && bad.verdict === 'fail', detail: bad.detail },
      good: { ok: good.out.code === 0 && good.verdict === 'pass', detail: good.detail },
    };
  } finally {
    s.end();
  }
}
