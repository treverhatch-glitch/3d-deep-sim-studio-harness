/**
 * harness/checkpoints.mjs — NGS-8c versioned playthrough checkpoints (day 0/7/14/30/60, seeds 1-3) (PR-09).
 * Layout: .studio/checkpoints/<schemaVersion>/<rulesHash>/seed-<seed>-day-<day>.json
 * A checkpoint is valid ONLY when BOTH schemaVersion and rulesHash match the current tree.
 * Also defines the nightly tick-0 cold-start + dedicated start-midgame plan and migration round-trip validator.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson, writeJson } from './fsafe.mjs';
import { slash } from './helpers.mjs';

export const CHECKPOINT_DAYS = Object.freeze([0, 7, 14, 30, 60]);
export const CHECKPOINT_SEEDS = Object.freeze([1, 2, 3]);
export const CHECKPOINTS_ROOT = '.studio/checkpoints';

function walkSimFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (/^\.|^(?:bin|obj|TestResults)$/.test(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkSimFiles(full, out);
    else if (/\.(cs|asmdef)$/i.test(e.name)) out.push(full);
  }
  return out;
}

/** Deterministic SHA-256 hash of all .cs and .asmdef files under simDir. */
export function computeRulesHash(simDir) {
  const files = walkSimFiles(simDir).sort();
  const h = crypto.createHash('sha256');
  for (const f of files) {
    const rel = slash(path.relative(simDir, f));
    const buf = fs.readFileSync(f);
    const blob = crypto.createHash('sha256').update(buf).digest('hex');
    h.update(`${rel}\0${blob}\n`);
  }
  return h.digest('hex');
}

/** Directory for checkpoints of a specific (schemaVersion, rulesHash). */
export function checkpointDir(root, schemaVersion, rulesHash) {
  return path.join(root, CHECKPOINTS_ROOT, String(schemaVersion), String(rulesHash));
}

/** File path for a specific checkpoint (schemaVersion, rulesHash, seed, day). */
export function checkpointPath(root, { schemaVersion, rulesHash, seed, day }) {
  return path.join(checkpointDir(root, schemaVersion, rulesHash), `seed-${seed}-day-${day}.json`);
}

/** Validate that a checkpoint matches BOTH expectedSchemaVersion and expectedRulesHash. */
export function validateCheckpoint(cp, { expectedSchemaVersion, expectedRulesHash } = {}) {
  if (!cp || typeof cp !== 'object') return { ok: false, reason: 'checkpoint_missing' };
  const sv = Number(cp.schemaVersion ?? cp.SchemaVersion);
  const rh = String(cp.rulesHash ?? cp.RulesHash ?? '');
  if (!Number.isInteger(sv) || sv !== Number(expectedSchemaVersion)) {
    return { ok: false, reason: `schema_version_mismatch: checkpoint=${sv} expected=${expectedSchemaVersion}` };
  }
  if (!rh || rh !== String(expectedRulesHash || '')) {
    const got = rh.slice(0, 12);
    const exp = String(expectedRulesHash || '').slice(0, 12);
    return { ok: false, reason: `rules_hash_mismatch: checkpoint=${got} expected=${exp}` };
  }
  const sh = String(cp.stateHash ?? cp.StateHash ?? '');
  if (!sh) return { ok: false, reason: 'state_hash_missing' };
  return { ok: true, reason: '' };
}

/** Write a checkpoint JSON file under .studio/checkpoints/<schemaVersion>/<rulesHash>/. */
export function writeCheckpoint(root, cp) {
  const schemaVersion = Number(cp.schemaVersion ?? cp.SchemaVersion);
  const rulesHash = String(cp.rulesHash ?? cp.RulesHash ?? '');
  const seed = Number(cp.seed ?? cp.Seed);
  const day = Number(cp.day ?? cp.Day);
  if (!Number.isInteger(schemaVersion) || !rulesHash || !Number.isInteger(seed) || !Number.isInteger(day)) {
    throw new Error('checkpoint requires integer schemaVersion, non-empty rulesHash, integer seed, and integer day');
  }
  const file = checkpointPath(root, { schemaVersion, rulesHash, seed, day });
  const normalized = {
    ...cp,
    schemaVersion,
    rulesHash,
    seed,
    day,
    tick: Number(cp.tick ?? cp.Tick ?? 0),
    stateHash: String(cp.stateHash ?? cp.StateHash ?? ''),
    at: cp.at || new Date().toISOString(),
  };
  writeJson(file, normalized);
  return { file, checkpoint: normalized };
}

/** Read and validate a checkpoint from disk. */
export function readCheckpoint(file, expected = null) {
  const cp = readJson(file, null);
  if (!cp) return { ok: false, reason: 'not_found', file, checkpoint: null };
  if (expected) {
    const v = validateCheckpoint(cp, expected);
    if (!v.ok) return { ok: false, reason: v.reason, file, checkpoint: cp };
  }
  return { ok: true, reason: '', file, checkpoint: cp };
}

/**
 * Resolve the nearest valid checkpoint with day <= targetDay for (schemaVersion, rulesHash, seed).
 * Rejects any checkpoint whose schemaVersion or rulesHash does not match.
 */
export function resolveNearestCheckpoint(root, { schemaVersion, rulesHash, seed, targetDay = 0 } = {}) {
  const dir = checkpointDir(root, schemaVersion, rulesHash);
  if (!fs.existsSync(dir)) {
    return { ok: false, reason: 'no_matching_checkpoint_dir', file: null, checkpoint: null };
  }
  const candidates = CHECKPOINT_DAYS.filter((d) => d <= Number(targetDay)).sort((a, b) => b - a);
  for (const day of candidates) {
    const file = checkpointPath(root, { schemaVersion, rulesHash, seed, day });
    if (!fs.existsSync(file)) continue;
    const res = readCheckpoint(file, { expectedSchemaVersion: schemaVersion, expectedRulesHash: rulesHash });
    if (res.ok) return res;
  }
  return { ok: false, reason: 'no_valid_checkpoint_for_day', file: null, checkpoint: null };
}

function defaultSimCliRunner({ unityDir, seed, day, rulesHash }) {
  const dotnet = process.env.STUDIO_DOTNET || 'dotnet';
  const proj = path.join(unityDir, 'tools', 'SimCli', 'SimCli.csproj');
  const r = spawnSync(
    dotnet,
    ['run', '--no-build', '--project', proj, '--', 'checkpoint', '--seed', String(seed), '--day', String(day), '--rules-hash', rulesHash],
    {
      cwd: unityDir, encoding: 'utf8', windowsHide: true, timeout: 120000,
      env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
    },
  );
  if (r.status !== 0) {
    throw new Error(`SimCli checkpoint failed (exit ${r.status}): ${String(r.stderr || r.stdout || '').trim()}`);
  }
  const line = String(r.stdout || '').trim().split(/\r?\n/).pop();
  return JSON.parse(line);
}

/** Generate day 0/7/14/30/60 checkpoints for seeds 1..3 under .studio/checkpoints/<schemaVersion>/<rulesHash>/. */
export function generateCheckpoints({
  root,
  unityDir,
  schemaVersion = 2,
  rulesHash = null,
  seeds = CHECKPOINT_SEEDS,
  days = CHECKPOINT_DAYS,
  runner = defaultSimCliRunner,
} = {}) {
  const rh = rulesHash || computeRulesHash(path.join(unityDir, 'Assets', 'Sim'));
  const written = [];
  for (const seed of seeds) {
    for (const day of days) {
      const payload = runner({ unityDir, seed, day, rulesHash: rh, schemaVersion });
      const res = writeCheckpoint(root, { ...payload, schemaVersion, rulesHash: rh, seed, day });
      written.push({ seed, day, file: res.file, stateHash: res.checkpoint.stateHash });
    }
  }
  return { ok: true, schemaVersion, rulesHash: rh, written };
}

/** Nightly CI plan: full tick-0 cold run per seed (1..3) + dedicated start-midgame entry test. */
export function buildNightlyPlan({ schemaVersion = 2, rulesHash = '', seeds = CHECKPOINT_SEEDS, targetTick = 600, midgameDay = 14 } = {}) {
  return {
    schemaVersion,
    rulesHash,
    tick0Runs: [...seeds].map((seed) => ({ seed, startTick: 0, targetTick, mode: 'cold-start' })),
    midgameTest: { entryPoint: 'start-midgame', seed: seeds[0] ?? 1, startDay: midgameDay, ticks: 20 },
  };
}

/** Verify load v(n-1) -> migrate -> save v(n) -> load v(n) round-trip; fails if any migration step is missing. */
export function verifySchemaMigrationRoundTrip({ fromVersion = 1, toVersion = 2, migrators = {}, samplePayload = {} } = {}) {
  let state = JSON.parse(JSON.stringify({ ...samplePayload, schemaVersion: fromVersion }));
  for (let v = fromVersion; v < toVersion; v += 1) {
    const fn = migrators[`${v}->${v + 1}`];
    if (typeof fn !== 'function') {
      return { ok: false, error: `missing migration from schemaVersion ${v} to ${v + 1}` };
    }
    state = fn(state);
    state.schemaVersion = v + 1;
  }
  const saved = JSON.stringify(state);
  const reloaded = JSON.parse(saved);
  if (reloaded.schemaVersion !== toVersion) {
    return { ok: false, error: `reloaded schemaVersion ${reloaded.schemaVersion} != ${toVersion}` };
  }
  return { ok: true, fromVersion, toVersion, state: reloaded };
}
