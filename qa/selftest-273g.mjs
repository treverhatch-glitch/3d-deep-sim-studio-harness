/**
 * qa/selftest-273g.mjs — signed verify records.
 *   1. A hand-written verify record AND a matching hand-written run log are not reused ("not reused: unsigned
 *     record").
 *   2. A real verify makes the studio's verify key outside the checkout (mode 600), never prints it, signs its run
 *     log; an edited signature, or another studio's key, is not reused.
 *   3. A key folder inside the checkout is refused (the record isn't signed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf, gateRecOf, out, writeInDirOf } from './kit.mjs';

export async function selftest273G({ dir, run, report, tmpRoot }) {
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=.no-hooks', ...a], { windowsHide: true, cwd: dir, encoding: 'utf8' });
  const writeIn = writeInDirOf(dir);
  const KEYS = path.join(tmpRoot, 'vk-273g');
  const env = { STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VISUAL_GATE: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, 'no-owner-key-273g.pem'), STUDIO_MAIN_ROOT: '', STUDIO_PROTECT_BASE: '', STUDIO_PROTECT_ROOT: '', GITHUB_BASE_REF: '',
    STUDIO_LOCK_OWNER: '', STUDIO_VERIFY_RUN: '', STUDIO_GATE_CHANGED: '', STUDIO_GATE_PATHS: '', STUDIO_ROLE: '', STUDIO_AGENT: '', CI: '', GITHUB_ACTIONS: '',
    CLAUDECODE: '', AI_AGENT: '', CODEX_SANDBOX: '', GEMINI_CLI: '', STUDIO_VERIFY_KEY_DIR: KEYS };
  const json = (r) => { try { return JSON.parse(String(r.stdout).trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { return { _raw: out(r).slice(-2000) }; } };
  const guard = async (name, fn) => { try { const [ok, detail] = await fn(); report(name, ok, detail); } catch (e) { report(name, false, e.stack || e.message); } };
  const probe = (name, code, extra = {}) => {
    const f = path.join(tmpRoot, `probe-273g-${name}-${process.pid}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, { ...env, ...extra });
    fs.rmSync(f, { force: true });
    return { ...json(r), _out: out(r).slice(-1500) };
  };
  const u = fileUrlOf(dir);
  const keyFiles = () => { try { return fs.readdirSync(KEYS).filter((n) => n.endsWith('.key')); } catch { return []; } };

  // ---- a made-up studio: a one-check verify, git on main ----
  for (const f of ['studio/delegation.json', 'studio/policy.json', 'studio/keys/owner-ed25519.pub.pem', '.studio/decisions.jsonl', '.studio/train', '.studio/gates', '.studio/gates-last-full.json', '.studio/gates-last.json']) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  writeIn('studio/gates.json', `${JSON.stringify({ gates: [{ id: 'game', command: 'node -e "process.exit(0)"', required: true, lite: true }] }, null, 2)}\n`);
  if (!fs.existsSync(path.join(dir, '.git'))) g('init', '-q', '-b', 'main');
  g('checkout', '-q', '-B', 'main');
  g('add', '-A'); g('commit', '-q', '--no-verify', '-m', 'studio 273g');
  const tree = g('rev-parse', 'HEAD^{tree}').stdout.trim();
  const headSha = g('rev-parse', 'HEAD').stdout.trim();
  const gatesDir = path.join(dir, '.studio', 'gates');
  const fresh = () => { for (const d of [gatesDir, path.join(dir, '.studio', 'train'), path.join(dir, '.studio', 'gates-last-full.json'), path.join(dir, '.studio', 'gates-last.json')]) fs.rmSync(d, { recursive: true, force: true }); };
  const verify = (owner, extra = {}) => run(dir, 'node scripts/run-gates.mjs --no-detach', { ...env, STUDIO_LOCK_OWNER: owner, ...extra });
  const recOf = gateRecOf(gatesDir);
  const train = (name, extra = {}) => probe(`vt-${name}`, `import { verifyTree } from ${u('harness/train.mjs')};
import { recordTrust } from ${u('harness/gate-trust.mjs')};
import fs from 'node:fs'; import path from 'node:path';
const logs = [];
const r = verifyTree({ root: process.cwd(), dir: process.cwd() }, { id: 'tt-${name}', n: 1, tree: ${JSON.stringify(tree)}, changed: [], all: false, seen: new Map(), log: (m) => logs.push(m) });
let trust = null;
try { const g = path.join(process.cwd(), '.studio', 'gates'); const f = fs.readdirSync(g).find((n) => n.endsWith('-full.json')); if (f) trust = recordTrust(JSON.parse(fs.readFileSync(path.join(g, f), 'utf8')), [path.join(process.cwd(), '.studio')]); } catch {}
console.log(JSON.stringify({ reused: Boolean(r.reused), ok: r.ok, logs, trust }));
`, extra);

  // ---- 1. a hand-written record and a hand-written run log that matches it ----
  await guard('2.73.0 (g)(1): a hand-written verify record AND a hand-written run log with the matching digest are not reused: the train and recordTrust (task done\'s check) say "not reused: unsigned record (hand-written or from an older harness)" and the verify runs (fails on 2.72.0: the pair was reused)', () => {
    fresh();
    const p = probe('forge', `import { recordDigest } from ${u('harness/gate-trust.mjs')};
import fs from 'node:fs'; import path from 'node:path';
const g = path.join(process.cwd(), '.studio', 'gates');
const rec = { runId: 'f0f0f0f0f0f0f0f0', at: new Date().toISOString(), head: ${JSON.stringify(headSha)}, tree: ${JSON.stringify(tree)}, dirty: false, partial: false, scope: 'lite', tier: null, rows: [{ id: 'game', ok: true, required: true }] };
fs.mkdirSync(path.join(g, 'runs'), { recursive: true });
fs.writeFileSync(path.join(g, 'forger-full.json'), JSON.stringify(rec));
fs.writeFileSync(path.join(g, 'runs', rec.runId + '.json'), JSON.stringify({ runId: rec.runId, at: rec.at, head: rec.head, tree: rec.tree, dirty: false, digest: recordDigest(rec), by: 'scripts/run-gates.mjs' }));
console.log(JSON.stringify({ ok: true }));`);
    const t = train('forged');
    fresh();
    return [p.ok && !t.reused && t.logs?.some((l) => /not reused: unsigned record \(hand-written or from an older harness\)/.test(l)) && t.trust && !t.trust.ok && /unsigned record/.test(t.trust.why), JSON.stringify({ p, t }).slice(0, 2500)];
  });

  // ---- 2. an honest verify: the key, the signature, reuse; an edited signature or another studio's key ----
  await guard('2.73.0 (g)(2): a real verify makes the studio\'s verify key in STUDIO_VERIFY_KEY_DIR (outside the checkout, mode 600), never prints it, signs its run log (hmac-sha256 + key id), and the train reuses that record; the same run log with its signature edited, or checked with another studio\'s key folder, is not reused ("not signed by this studio\'s harness") (fails on 2.72.0: no key, no signature)', () => {
    fresh();
    fs.rmSync(KEYS, { recursive: true, force: true });
    const v = verify('ok-1');
    const rec = recOf('ok-1');
    const keys = keyFiles();
    const keyText = keys.length ? fs.readFileSync(path.join(KEYS, keys[0]), 'utf8').trim() : '';
    const mode = keys.length && process.platform !== 'win32' ? (fs.statSync(path.join(KEYS, keys[0])).mode & 0o777) : 0o600;
    const logFile = rec ? path.join(gatesDir, 'runs', `${rec.runId}.json`) : '';
    const log = rec ? JSON.parse(fs.readFileSync(logFile, 'utf8')) : null;
    const leaked = keyText && (out(v).includes(keyText) || JSON.stringify(rec).includes(keyText) || JSON.stringify(log).includes(keyText));
    const honest = train('honest');
    const other = train('other-key', { STUDIO_VERIFY_KEY_DIR: path.join(tmpRoot, 'vk-273g-other') });
    const flipped = { ...log, sig: { ...log.sig, value: `${log.sig.value[0] === '0' ? '1' : '0'}${log.sig.value.slice(1)}` } };
    fs.writeFileSync(logFile, JSON.stringify(flipped));
    const edited = train('edited');
    fresh();
    fs.rmSync(path.join(tmpRoot, 'vk-273g-other'), { recursive: true, force: true });
    const ok = v.status === 0 && keys.length === 1 && /^[0-9a-f]{64}$/.test(keyText) && mode === 0o600 && !leaked
      && log?.sig?.alg === 'hmac-sha256' && /^[0-9a-f]{12}$/.test(log.sig.keyId) && honest.reused
      && !other.reused && other.logs?.some((l) => /not signed by this studio's harness/.test(l))
      && !edited.reused && edited.logs?.some((l) => /not signed by this studio's harness \(bad signature/.test(l));
    return [ok, JSON.stringify({ v: out(v).slice(-600), keys, mode, leaked, sig: log?.sig ? { alg: log.sig.alg, keyId: log.sig.keyId } : null, honest: honest.logs, other: other.logs, edited: edited.logs }).slice(0, 3000)];
  });

  // ---- 3. a key folder inside the checkout ----
  await guard('2.73.0 (g)(3): STUDIO_VERIFY_KEY_DIR inside the checkout is refused: no key is made there, the verify says its record is not signed, and the train doesn\'t reuse it (fails on 2.72.0: the record was reused, nothing said)', () => {
    fresh();
    const inside = path.join(dir, '.studio', 'keys-273g');
    const v = verify('in-1', { STUDIO_VERIFY_KEY_DIR: inside });
    const t = train('inside', { STUDIO_VERIFY_KEY_DIR: inside });
    const made = fs.existsSync(inside) && fs.readdirSync(inside).length > 0;
    fs.rmSync(inside, { recursive: true, force: true });
    fresh();
    return [v.status === 0 && /record is not signed \(the verify key folder .* is inside a checkout of this studio/.test(out(v)) && !made && !t.reused, `${out(v).slice(-700)}\n${JSON.stringify(t).slice(0, 900)}`];
  });

  fs.rmSync(KEYS, { recursive: true, force: true });
}
