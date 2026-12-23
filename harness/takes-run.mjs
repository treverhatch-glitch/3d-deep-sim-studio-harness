/**
 * harness/takes-run.mjs — the work of a set of takes (harness/takes.mjs): the sessions side by side, then for each take, one
 * after the other, the rules' gates (.NET) and the pictures. Every take plays the same seed and the same shot list, so what
 * differs between two pictures is what the two sessions made.
 * A take's session writes its own number into the record: when this process is ended, whoever reads the set next ends them too
 * (reapSessions). When the sessions together have cost what the set may cost (set.maxUsd), all of them are ended.
 *   runTakes(set, { save, deps })   deps.session, deps.gates and deps.shoot replace a real session, .NET and Unity
 */
import fs from 'node:fs';
import path from 'node:path';
import { agentEnv } from './agent-env.mjs';
import { costOf } from './models.mjs';
import { spendStop } from './money.mjs';
import { usageOf } from './session-usage.mjs';
import { toolCommand } from './tool-adapters.mjs';
import { emitEvent } from './event.mjs';
import { cut, git, slash, walkFiles } from './helpers.mjs';
import { goldenEdits } from './land-kept.mjs';
import { killHolderTree } from './heavy.mjs';
import { spawnAgent } from './launch.mjs';
import { liveAs, spawnedIdentity } from './proc-identity.mjs';
import { JUDGES, simGate } from './sim-gates.mjs';
import { readStop } from './task.mjs';
import { editorOf } from './engines/editor.mjs';
import { playerOf } from './engines/player.mjs';
import { projectOf } from './engines/project.mjs';
import { readJson } from './fsafe.mjs';
import { packClip } from './clip-file.mjs';
import { saidTo } from './direction.mjs';

const SESSION_MAX_MS = 90 * 60000;
const STOP_LOOK_MS = 10000;

/** What one session is told. Short: the same words are paid for again with every step it takes. */
export function promptFor(set, v) {
  const scripts = walkFiles(path.join(v.dir, set.project, 'Assets'), (f) => f.endsWith('.cs'))
    .map((f) => slash(path.relative(v.dir, f)))
    .filter((f) => !/\/(Tests|Editor)\//.test(f));
  return [
    'You are making one take of a change to a game. Others make the same change in other ways, and a person picks one.',
    '',
    saidTo(set.root),
    '',
    `The change: ${set.prompt}`,
    '',
    `Your direction: ${v.direction}`,
    '',
    `Work only in this folder (a Unity project, branch ${v.branch}). Unity does not run here; "dotnet test" in tools/SimTests does.`,
    'The rules are plain C# in Assets/Sim: no UnityEngine, no clock, no random but the seeded one. Numbers a person may tune are',
    'fields of Tuning with [Knob]. When the rules change, the recorded games in golden.json are made again for you afterwards.',
    'Give every new file under Assets no .meta: they are written for you. Finish the change, then commit it with one line that',
    'says what a player will notice. Ask nothing: decide, and stay in your direction.',
    '',
    `Its code: ${scripts.slice(0, 60).join(', ')}`,
  ].join('\n');
}

/** Why no session may start now, or ''. */
export function startRefusal({ tool, model }) {
  if (readStop()) return 'the studio is stopped (npm run task -- resume --by <name>)';
  return spendStop([tool, model]);
}

const usageIn = usageOf;
const usdOf = (set, u) => (u?.tokensIn || u?.tokensOut || u?.costUsd != null ? costOf(u, { model: set.model, tool: set.tool }) : null);
const logOf = (set, v) => {
  try {
    return fs.readFileSync(path.join(set.home, `${v.key}.log`), 'utf8');
  } catch {
    return '';
  }
};

/** Dollars a million tokens, for a model nobody wrote a price down for: dear, so that a cap errs by stopping early. */
const UNPRICED_USD = 15;
/** What the set has cost by now, from the logs of its sessions. */
export function spentOnSet(set) {
  return set.takes.reduce((sum, v) => {
    const u = usageIn(logOf(set, v)) || {};
    return sum + (usdOf(set, u) ?? (((u.tokensIn || 0) + (u.tokensOut || 0)) / 1e6) * UNPRICED_USD);
  }, 0);
}

/** Ends the sessions of a set whose own process is gone, and writes down what they cost: the keys of the takes it ended. */
export function reapSessions(set, { kill = killHolderTree } = {}) {
  const ended = set.takes.filter((v) => v.pid && liveAs(v.pid, v.identity));
  for (const v of ended) kill({ pid: v.pid, identity: v.identity });
  for (const v of set.takes.filter((x) => x.status === 'working')) {
    recordUsage(set, v, { code: 137, usage: usageIn(logOf(set, v)) });
    Object.assign(v, { status: 'empty', why: 'its session was cut off', pid: null });
  }
  if (ended.length)
    emitEvent({
      type: 'takes.reaped',
      agent: 'launcher',
      to: 'human',
      status: 'warn',
      msg: `${set.id}: ${ended.length} session(s) still ran after the process that started them was gone; they are ended`,
    });
  return ended.map((v) => v.key);
}

/** One real session in a take's folder: { code, usage }. */
async function session(set, v, { save = () => {} } = {}) {
  const promptFile = path.join(set.home, `${v.key}.prompt.md`);
  const prompt = promptFor(set, v);
  fs.writeFileSync(promptFile, prompt);
  const cmd = toolCommand(set.tool, { model: set.model, prompt, engineDir: v.dir, role: 'builder' });
  if (!cmd) return { code: 1, why: `no command is known for the tool ${set.tool}` };
  const env = agentEnv({
    tool: set.tool,
    role: 'builder',
    model: set.model,
    agent: v.agent,
    extra: { STUDIO_LOCK_OWNER: v.agent, STUDIO_ROLE: 'builder', STUDIO_AGENT_MODEL: set.model },
  });
  const logFile = path.join(set.home, `${v.key}.log`);
  const out = fs.openSync(logFile, 'w');
  const code = await new Promise((resolve) => {
    const { child } = spawnAgent(cmd.argv, {
      cwd: v.dir,
      env,
      promptAt: cmd.promptAt,
      promptFile,
      stdio: [cmd.stdin ? 'pipe' : 'ignore', out, out],
    });
    const identity = spawnedIdentity(child.pid, cmd.argv[0]);
    Object.assign(v, { pid: child.pid || null, identity });
    save(set);
    const end = () => killHolderTree({ pid: child.pid, identity });
    const from = Date.now();
    const timer = setInterval(() => {
      if (!set.over && spentOnSet(set) >= set.maxUsd) set.over = true;
      if (set.over || readStop() || Date.now() - from > SESSION_MAX_MS) {
        clearInterval(timer);
        end();
      }
    }, set.lookMs || STOP_LOOK_MS);
    child.on('error', () => {
      clearInterval(timer);
      resolve(127);
    });
    child.on('exit', (c) => {
      clearInterval(timer);
      resolve(c ?? 1);
    });
    if (cmd.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(cmd.stdin);
    }
  });
  fs.closeSync(out);
  v.pid = null;
  return {
    code,
    usage: usageIn(fs.readFileSync(logFile, 'utf8')),
    ...(set.over ? { why: `the set reached its limit of $${set.maxUsd}: every session was ended` } : {}),
  };
}

/** The usage in the studio's own record, as any session's is: budgets and the console count it. */
function recordUsage(set, v, r) {
  const u = r.usage || {};
  const own = Number.isFinite(u.costUsd) ? u.costUsd : null;
  const costUsd = usdOf(set, u);
  Object.assign(v, { tokens: (u.tokensIn || 0) + (u.tokensOut || 0), costUsd });
  emitEvent({
    type: 'agent.session.end',
    agent: v.agent,
    model: set.model,
    status: r.code === 0 ? 'ok' : 'error',
    tokensIn: u.tokensIn || 0,
    tokensOut: u.tokensOut || 0,
    msg: `${v.agent} ended (exit ${r.code})`,
    meta: {
      role: 'builder',
      tool: set.tool,
      code: r.code,
      costUsd,
      take: set.id,
      ...(own === null && costUsd !== null ? { costEstimated: true } : {}),
    },
  });
}

const WHO = ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local'];
const commit = (dir, message) => {
  git(dir, 'add', '-A');
  return git(dir, 'diff', '--cached', '--quiet').status === 0 ? null : git(dir, ...WHO, 'commit', '-q', '-m', message);
};

/** What the take changed against the base, in numbers; false when that is nothing. */
function measure(set, v) {
  v.commit = String(git(v.dir, 'rev-parse', 'HEAD').stdout).trim();
  const rows = String(git(v.dir, 'diff', '--numstat', set.base, 'HEAD').stdout)
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'));
  v.changed = {
    files: rows.length,
    added: rows.reduce((n, r) => n + (Number(r[0]) || 0), 0),
    removed: rows.reduce((n, r) => n + (Number(r[1]) || 0), 0),
  };
  v.says = cut(String(git(v.dir, 'log', '--format=%s', `${set.base}..HEAD`, '--reverse').stdout).split('\n')[0], 200);
  return rows.length > 0;
}

/** The rules: played again, recorded, and judged. A take whose rules are broken stays, marked red. The recording is not a verdict:
 *  which games a take changed is said beside it (runTakes, from the two commits), whoever recorded them. */
async function gates(set, v) {
  projectOf().writeIds(path.join(v.dir, set.project));
  const project = path.join(v.dir, set.project);
  const why = [];
  for (const g of Object.keys(JUDGES)) {
    const r = simGate(g, project, { update: g === 'golden' });
    if (!r.ok) why.push(`${g}: ${r.problems[0]}`);
  }
  return { ok: !why.length, why };
}

/** Ten seconds of the set's seed as one file, for the page to lay beside the others: a changed rule or number needs no editor. */
const CLIP = { from: 5, seconds: 10, fps: 12 };
function film(set, name, dir) {
  const project = path.join(dir, set.project);
  const frames = path.join(set.home, 'clips', name);
  const r = playerOf().fast.clip({
    project,
    out: frames,
    root: set.root,
    seed: set.seed,
    from: CLIP.from * (kitTicks(project) || 30),
    seconds: CLIP.seconds,
    fps: CLIP.fps,
  });
  if (r.ok)
    fs.writeFileSync(
      `${frames}.clip`,
      packClip(
        r.files.map((f) => path.join(frames, f)),
        CLIP.fps,
      ),
    );
  fs.rmSync(frames, { recursive: true, force: true });
  return r.ok ? { ok: true, clip: { took: r.took, built: r.built, ...r.facts } } : { ok: false, why: r.why };
}
const kitTicks = (project) => Number(readJson(path.join(project, 'kit.json'), {})?.play?.ticks) || 0;

/** The pictures: a player built from the take, then the shot tour with the set's seed. */
async function shoot(set, v) {
  const project = path.join(v.dir, set.project);
  if (playerOf().fast?.can(project)) return film(set, v.key, v.dir);
  const b = editorOf().build(project, 'windows', { heavyRoot: set.root, log: () => {} });
  if (!b.ok) return { ok: false, why: b.problems.join('; ') };
  const outDir = path.join(set.home, 'shots', v.key);
  const exe = path.join(project, 'Build', 'Windows', 'Game.exe');
  const r = playerOf().capture.run({ root: set.root, outDir, exe, shotList: set.shotList, commit: v.commit, seed: set.seed });
  return { ok: r.ok, why: (r.problems || []).join('; '), dir: outDir };
}

/** The game as it is, filmed beside its takes: from the commit they all started at. */
async function today(set) {
  const dir = path.join(set.home, 'today');
  if (git(set.repo, 'worktree', 'add', '-q', '--detach', dir, set.base).status !== 0) return null;
  try {
    return playerOf().fast?.can(path.join(dir, set.project)) ? film(set, 'today', dir) : null;
  } finally {
    git(set.repo, 'worktree', 'remove', '--force', dir);
  }
}

export async function runTakes(set, { save, deps = {} }) {
  const doing = { session, gates, shoot, today: deps.shoot ? async () => null : today, ...deps };
  await Promise.all(
    set.takes.map(async (v) => {
      const r = await doing.session(set, v, { save });
      recordUsage(set, v, r);
      commit(v.dir, `Take ${v.key} of ${set.id}`);
      const has = measure(set, v);
      v.status = has ? 'made' : 'empty';
      if (r.code !== 0 || !has) v.why = r.why || (r.code !== 0 ? `the session ended with exit ${r.code}` : 'the session changed nothing');
      save(set);
    }),
  );
  const base = set.takes.some((x) => x.status === 'made') ? await doing.today(set) : null;
  if (base?.ok) set.today = base.clip;
  for (const v of set.takes.filter((x) => x.status === 'made')) {
    v.gates = await doing.gates(set, v);
    commit(
      v.dir,
      `Take ${v.key} of ${set.id}: the recorded games and .meta files\n\nGolden-Reason: take ${v.key} of ${set.id}, ` +
        `for a person to pick: ${cut(set.prompt, 120)}`,
    );
    measure(set, v);
    v.rulesChanged = goldenEdits({ dir: v.dir, project: set.project, base: set.base, head: v.commit });
    const s = await doing.shoot(set, v);
    v.shots =
      s.dir && fs.existsSync(s.dir)
        ? fs
            .readdirSync(s.dir)
            .filter((f) => f.endsWith('.png'))
            .sort()
        : [];
    if (s.clip) v.clip = s.clip;
    if (!s.ok) v.shotsWhy = cut(s.why, 300);
    save(set);
  }
  set.status = set.takes.some((v) => v.status === 'made') ? 'ready' : 'failed';
  save(set);
  const made = set.takes.filter((v) => v.status === 'made').length;
  emitEvent({
    type: 'takes.ready',
    agent: 'launcher',
    to: 'human',
    status: made ? 'ok' : 'warn',
    msg: `${set.id}: ${made} of ${set.takes.length} takes of "${cut(set.prompt, 80)}" are ready to compare`,
  });
}
