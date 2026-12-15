/**
 * harness/compile-residue.mjs — the .NET compile stage's leftovers: the VBCSCompiler and MSBuild build servers that a build
 * or test starts and that outlive it (they hold gigabytes of RAM). compileEnv and compileArgs make a .NET stage start none
 * (shared compilation and node reuse off). residueOf and endResidue end, after the stage, only the servers that stage
 * started: started at or after the stage began, and named by its work copy in their command line or in an ancestor's.
 * Nothing is ended by name alone. Engine- and game-agnostic: the caller passes the work copy's folder.
 * Lists with proc-identity's listProcesses and processArgs; a kill is process.kill(pid) in a try per process.
 */
import { listProcesses, processArgs } from './proc-identity.mjs';

const SERVER_NAME = /^(VBCSCompiler|MSBuild|dotnet)(\.exe)?$/i;
const BUILD_VERB = /\bdotnet\s+(?:build|test|msbuild|publish)\b/i;
const ONE_BUILD = /^\s*dotnet\s+(?:build|msbuild|publish)\b[^&|;<>]*$/i;
const SHARED = /-p:UseSharedCompilation/i;
const FLAGS = '-p:UseSharedCompilation=false';
const COMPILE_ENV = { MSBUILDDISABLENODEREUSE: '1', DOTNET_CLI_USE_MSBUILD_SERVER: '0', UseSharedCompilation: 'false' };
const MAX_HOPS = 20;
const norm = (s) => String(s ?? '').replace(/\\/g, '/').toLowerCase();
let warnedMissing = false;

/** A command line runs a .NET build, test, msbuild or publish (the word dotnet, then one of those verbs). */
export const isCompileCommand = (command) => typeof command === 'string' && BUILD_VERB.test(command);

/** env with the stage's settings added; a value the caller set is kept. */
export function compileEnv(env = process.env) {
  const out = { ...env };
  for (const [k, v] of Object.entries(COMPILE_ENV)) if (out[k] === undefined) out[k] = v;
  return out;
}

/**
 * One plain `dotnet build|msbuild|publish` command gets -p:UseSharedCompilation=false, once. A test command, a command with
 * a shell operator (&&, |, ;) and any other command are returned as they are: compileEnv says the same through the
 * environment (MSBuild reads UseSharedCompilation and MSBUILDDISABLENODEREUSE from it), with no change to their arguments.
 */
export function compileArgs(command) {
  if (typeof command !== 'string' || !ONE_BUILD.test(command) || SHARED.test(command)) return command;
  return `${command} ${FLAGS}`;
}

/**
 * A build server: VBCSCompiler, MSBuild, or a dotnet process whose command line is one (MSBuild.dll node or
 * VBCSCompiler.dll).
 */
function isServer(p) {
  if (!SERVER_NAME.test(String(p.name || ''))) return false;
  if (!/^dotnet(\.exe)?$/i.test(String(p.name))) return true;
  const cmd = String(p.cmd || '');
  return /VBCSCompiler\.dll|build-server/i.test(cmd) || (/MSBuild\.dll/i.test(cmd) && /[/-]nodemode/i.test(cmd));
}

/**
 * The processes to end: build servers (isServer) started at or after `since`, and named by `workDir` in their command line
 * or in an ancestor's (ppid chain, at most 20 steps, a cycle stops it). A process with no startMs is never returned.
 * An empty or missing workDir returns []. Pure: table is [{ pid, ppid, name, cmd, startMs }].
 */
export function residueOf({ table = [], since, workDir } = {}) {
  const wd = norm(workDir).replace(/\/+$/, '');
  const t = Number(since);
  if (!wd || !Array.isArray(table) || !Number.isFinite(t)) return [];
  const byPid = new Map();
  for (const p of table) if (p && Number.isFinite(Number(p.pid))) byPid.set(Number(p.pid), p);
  const named = (p) => norm(p.cmd).includes(wd);
  const chainNames = (p) => {
    const seen = new Set([Number(p.pid)]);
    let cur = byPid.get(Number(p.ppid));
    for (let i = 0; cur && i < MAX_HOPS; i += 1) {
      if (seen.has(Number(cur.pid))) return false;
      if (named(cur)) return true;
      seen.add(Number(cur.pid));
      cur = byPid.get(Number(cur.ppid));
    }
    return false;
  };
  return table.filter((p) => p && typeof p.startMs === 'number' && Number.isFinite(p.startMs) && p.startMs >= t
    && isServer(p) && (named(p) || chainNames(p)));
}

/**
 * The OS process table now: [{ pid, ppid, name, cmd, startMs }], cmd the full command line (the program's name where it
 * can't be read). { rows, missing }: missing when no process gives both a start time and a command line; rows are then [].
 */
export function processTable() {
  let procs;
  try { procs = listProcesses(); } catch { return { rows: [], missing: true }; }
  let args = {};
  try { args = processArgs(procs.map((p) => p.pid)); } catch { args = {}; }
  const rows = procs.map((p) => ({
    pid: p.pid, ppid: p.ppid, name: p.cmd || '', cmd: args[p.pid] || p.cmd || '',
    startMs: Number.isFinite(p.start) ? p.start : null,
  }));
  const missing = !rows.some((r) => r.startMs !== null && args[r.pid]);
  return { rows: missing ? [] : rows, missing };
}

/**
 * After a .NET stage: ends residueOf's processes. list: the table (default processTable); kill(pid) (default process.kill).
 * Returns { ended: [{ pid, name }], kept: build servers left alive, missing }. Never throws.
 */
export function endResidue({ since, workDir, list = null, kill = (pid) => process.kill(pid), log = () => {} } = {}) {
  const res = { ended: [], kept: 0, missing: false };
  try {
    let table = [];
    if (list) {
      try { table = list() || []; } catch { res.missing = true; }
    } else {
      const t = processTable();
      table = t.rows;
      res.missing = t.missing;
    }
    if (res.missing && !warnedMissing) {
      warnedMissing = true;
      log('[compile-residue] MISSING TELEMETRY: no process start times and command lines on this platform; '
        + 'a .NET stage\'s build servers are not ended');
    }
    for (const p of residueOf({ table, since, workDir })) {
      try { kill(p.pid); res.ended.push({ pid: p.pid, name: p.name }); } catch { /* gone already, or not ours to end */ }
    }
    res.kept = Math.max(0, (Array.isArray(table) ? table.filter(isServer).length : 0) - res.ended.length);
    if (res.ended.length) {
      log(`[compile-residue] ended ${res.ended.length} build server(s) the compile stage started `
        + `(${res.ended.map((e) => e.name).join(', ')})`);
    }
  } catch (err) {
    log(`[compile-residue] could not end the compile stage's build servers: ${String(err?.message || err).slice(0, 120)}`);
  }
  return res;
}

/**
 * Runs one stage: run(command, env) with the build-server-free command and env when it is a .NET one, then ends
 * the build servers it started. Returns what run returns.
 */
export function runCompiled(command, env, { workDir, log = () => {} } = {}, run) {
  const dotnet = isCompileCommand(command);
  const since = Date.now();
  const r = run(dotnet ? compileArgs(command) : command, dotnet ? compileEnv(env) : env);
  if (dotnet) endResidue({ since, workDir, log });
  return r;
}
