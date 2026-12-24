/**
 * harness/lane-release.mjs — the owner's say on a queued lane of the studio's own repository: a tier-C lane is held in the queue
 * until a person releases it (`npm run task -- train release <ID> --by <name>`). A release is for the lane's content: a new
 * head with the same content keeps it, any other change needs a new one.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { emitEvent } from './event.mjs';
import { standInMay, recordStandInUse } from './beta-mode.mjs';
import { laneProposal, proposalNever } from './config-proposal.mjs';
import { ROLE, decided, isOverseer, refusal } from './overseer.mjs';
import { standInNeverPath, standInNeverWhy } from './owner-acts.mjs';
import { agentOnPermission, permissionText, WORKER_NAME, AGENT_SHELL } from './permission.mjs';
import { agentLikeName, launchedSession } from './agent-env.mjs';
import { logDecision } from './decisions-log.mjs';
import { mainBranch } from './main-root.mjs';
import { laneFiles } from './lane-tier.mjs';
import { editQueue, readQueue } from './train-queue.mjs';
import { writeAtomic, readJsonObj } from './fsafe.mjs';
import { actId, stdoutOf as out, git } from './helpers.mjs';

const STUDIO = 'studio';
const relFile = (root) => path.join(root, '.studio', 'train', 'releases.json');
const readRels = (root) => readJsonObj(relFile(root));
const writeRels = (root, j) => {
  try {
    const f = relFile(root);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    writeAtomic(f, `${JSON.stringify(j, null, 2)}\n`);
  } catch {}
};

/** Keep a release by task and head (the newest 5 per task). */
export function keepRelease(root, task, rel) {
  if (!task || !rel?.head) return;
  const j = readRels(root);
  j[task] = [...(j[task] || []).filter((r) => r.head !== rel.head), rel].slice(-5);
  writeRels(root, j);
}

/** The lane's content against main's tip: { key, files, base } or null (unreadable). Never throws. */
export function laneContent(root, { head, tip }) {
  try {
    if (!head || !tip) return null;
    const base = out(git(root, 'merge-base', tip, head));
    if (!base) return null;
    const d = git(root, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '-z', base, head);
    if (d.status !== 0) return null;
    const files = String(d.stdout || '')
      .split('\0')
      .filter(Boolean)
      .sort();
    const blobs = (rev) => {
      const m = new Map();
      if (!files.length) return m;
      const r = git(root, '-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', rev, '--', ...files);
      for (const line of String(r.stdout || '')
        .split('\0')
        .filter(Boolean)) {
        const tab = line.indexOf('\t');
        if (tab > 0) m.set(line.slice(tab + 1), line.slice(0, tab).split(' ')[2]);
      }
      return m;
    };
    const b = blobs(base);
    const h = blobs(head);
    const rows = files.map((f) => [f, b.get(f) || '-', h.get(f) || '-']);
    return { key: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'), files, base };
  } catch {
    return null;
  }
}

/** Does release `rel` (made at rel.head, with rel.content) still cover the lane at `head`? */
export function releaseCovers(root, rel, { head, tip }) {
  if (!rel || !head) return false;
  if (rel.head === head) return true;
  if (!rel.content?.key || !tip) return false;
  const c = laneContent(root, { head, tip });
  return Boolean(c && c.key === rel.content.key);
}

/** The release carried to `head` (same content), or null: { ...rel, head, carriedFrom: [older heads] }. */
export function carriedRelease(root, rel, { head, tip }) {
  if (!rel) return null;
  if (rel.head === head) return rel;
  if (!releaseCovers(root, rel, { head, tip })) return null;
  return { ...rel, head, carriedFrom: [...new Set([...(rel.carriedFrom || []), rel.head])].slice(-5) };
}

export const mainTip = (root) => out(git(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${mainBranch(root)}`)) || null;

/** Put a lane in the queue as "needs the owner" (or mark its entry so), with its tier and why. */
export function holdForOwner(root, lane, { tier, why }) {
  return editQueue(root, STUDIO, (q) => {
    let e = q.find((x) => x.task === lane.task);
    if (!e) {
      e = {
        task: lane.task,
        agent: lane.agent,
        dir: lane.dir,
        branch: lane.branch,
        head: lane.head,
        note: lane.note || '',
        at: new Date().toISOString(),
      };
      q.push(e);
    }
    const fresh = !e.held || e.held.head !== lane.head || e.held.why !== why;
    Object.assign(e, {
      head: lane.head,
      branch: lane.branch || e.branch,
      dir: lane.dir || e.dir,
      held: { tier, why, head: lane.head, at: fresh ? new Date().toISOString() : e.held.at },
    });
    // A release made at another head still covers a lane whose content is the same (carried to this head).
    if (e.released && e.released.head !== lane.head) {
      const c = carriedRelease(root, e.released, { head: lane.head, tip: mainTip(root) });
      if (c) e.released = c;
      else delete e.released;
    }
    return { entry: { ...e }, fresh };
  });
}

/**
 * Why this caller may not release a held lane, or '' (a person, or an agent recording a person's permission).
 * The rule of harness/permission.mjs: a person in their own terminal; with --permission a Producer or Director session
 * or an agent outside the harness, for the person named in --by; a worker never. With an owner key a permission line
 * isn't a signature: only the owner's own terminal releases.
 */
export function releaseRefusal({ by, permission, env = process.env, ownerKey = false, stateDir } = {}) {
  const who = String(by || '').trim();
  const tail =
    'Landing a tier-C lane is the owner\'s decision: the owner runs npm run task -- train release <ID> --by <name> in their own terminal, or a Producer or Director session (or an agent outside the harness) records the owner\'s direct permission with --permission "<their words or a link>". A worker hands the task back and asks.';
  if (!who) return `Say who decides: --by <the person's name>. ${tail}`;
  if (agentLikeName(who, stateDir ? { stateDir } : undefined))
    return `"${who}" is an agent's name; --by names the person who decides. ${tail}`;
  const perm = permissionText(permission);
  if (perm) {
    const p = agentOnPermission({ permission: perm, env });
    if (!p.ok) return `Refused: ${p.why}. ${tail}`;
    if (ownerKey && p.via !== 'person')
      return `This studio has an owner key: a permission line isn't a signature, so only the owner's own terminal releases a held lane. ${tail}`;
    return '';
  }
  const inSession = launchedSession(env);
  if (inSession) return `Refused: ${inSession}. ${tail}`;
  const marker = AGENT_SHELL.find((k) => String(env[k] || '').trim());
  if (marker) return `Refused: this shell is run by a coding agent (${marker} is set). ${tail}`;
  const owner = String(env.STUDIO_LOCK_OWNER || '').trim();
  if (owner && WORKER_NAME.test(owner)) return `Refused: ${owner} is a worker agent. ${tail}`;
  return '';
}

/** The first never-list path or config key (owner-acts.mjs) the queued lane `task` changes against main, or null. */
function laneNever(root, task) {
  const e = readQueue(root, STUDIO).find((x) => x.task === task);
  const tip = mainTip(root);
  if (!e?.head || !tip) return null;
  const base = out(git(root, 'merge-base', tip, e.head)) || tip;
  const hit = standInNeverPath(laneFiles(root, base, e.head).map((f) => f.path));
  if (hit) return hit;
  const cp = laneProposal(root, { task, head: e.head, tip });
  return cp?.changes?.length ? proposalNever(root, cp.changes, tip) : null;
}

/** A stand-in the owner named, in its own shell: beta mode or an outside signer (beta-mode.mjs). */
function standIn(root, by, env) {
  const si = standInMay('release', { by, env, root });
  if (si.ok) return { as: 'beta', owner: String(si.doc.by), agent: si.who, words: si.words.slice(0, 500), si };
  return null;
}

/** The overseer, for a lane it was given: never one that changes what judges, its own leash or a setting of the owner's. */
function overseerRelease(root, task, why, env) {
  const e = readQueue(root, STUDIO).find((x) => x.task === task);
  const tip = mainTip(root);
  if (!e?.head || !tip) return { refused: `${task} waits for no train.` };
  const cp = laneProposal(root, { task, head: e.head, tip });
  const files = laneFiles(root, out(git(root, 'merge-base', tip, e.head)) || tip, e.head).map((f) => f.path);
  const refused = refusal(task, { why, files: [...files, ...(cp?.changes || []).map((c) => c.file).filter(Boolean)], root, env });
  const agent = env.STUDIO_LOCK_OWNER;
  return refused ? { refused } : { as: ROLE, owner: agent, agent, words: `nobody answered in time; ${why}`.slice(0, 500) };
}

/**
 * Release a held lane for the content it has now. A person in their own terminal, or an agent that records a person's permission
 * (not in a studio with an owner key), or a stand-in the owner named; never a stand-in for a file on the owner's never-list.
 */
export function releaseLane(root, task, { by, permission = '', why = '', env = process.env } = {}) {
  const no = (message) => ({ ok: false, message: `${message} Nothing was released.` });
  const ownerKey = /BEGIN PUBLIC KEY/.test(out(git(root, 'show', `refs/heads/${mainBranch(root)}:studio/keys/owner-ed25519.pub.pem`)));
  const dep = isOverseer(env) ? overseerRelease(root, task, why, env) : standIn(root, by, env);
  if (dep?.refused) return no(dep.refused);
  if (!dep) {
    const refusal = releaseRefusal({ by, permission, env, ownerKey, stateDir: path.join(root, '.studio') });
    if (refusal) return no(refusal);
  }
  const words = dep ? dep.words : permissionText(permission);
  const agent = dep?.agent || (words ? agentOnPermission({ permission: words, env }) : null);
  const recordedBy = dep ? dep.agent : agent && agent.via !== 'person' ? agent.recordedBy : '';
  if (recordedBy) {
    const hit = dep?.as === ROLE ? '' : laneNever(root, task);
    if (hit) return no(`Refused: ${standInNeverWhy(hit)}.`);
  }
  const r = editQueue(root, STUDIO, (q) => {
    const e = q.find((x) => x.task === task);
    if (!e?.held) return no(e ? `${task} is queued and not held: it needs no release.` : `${task} waits for no train.`);
    const content = laneContent(root, { head: e.head, tip: mainTip(root) });
    e.released = {
      by: String(dep?.owner || by)
        .trim()
        .slice(0, 60),
      at: new Date().toISOString(),
      head: e.head,
      tier: e.held.tier,
      why: e.held.why,
      ...(content ? { content: { key: content.key, files: content.files.slice(0, 200) } } : {}),
      ...(recordedBy ? { recordedBy, permission: words } : {}),
    };
    return { ok: true, entry: { ...e } };
  });
  if (!r.ok) return r;
  const { held, released, head, agent: owner } = r.entry;
  keepRelease(root, task, released); // it survives the lane leaving the queue and coming back with this content
  const act = actId();
  if (dep?.si)
    recordStandInUse(dep.si, {
      act,
      kind: 'release',
      task,
      msg: `${dep.agent} released ${task} (tier ${held.tier}) in beta mode, at ${String(head).slice(0, 8)}`,
      why: held.why,
    });
  emitEvent({
    type: 'task.train.released',
    agent: recordedBy || released.by,
    task,
    to: owner,
    status: 'ok',
    msg: `${task} (tier ${held.tier}: ${String(held.why).slice(0, 200)}) released by ${released.by}`,
    meta: { act, head, tier: held.tier },
  });
  logDecision({
    action: 'train-release',
    subject: task,
    by: recordedBy || released.by,
    as: dep?.as || (recordedBy ? 'permission' : 'person'),
    why: `tier ${held.tier}: ${held.why}`,
    evidence: `at ${String(head).slice(0, 8)}`,
    act,
    root,
  });
  decided('train-release', task, { why, undo: 'revert its merge on main', root, env });
  return {
    ok: true,
    entry: r.entry,
    message: `${task} is released (tier ${held.tier}: ${held.why}) by ${released.by}${recordedBy ? `, recorded by ${recordedBy}` : ''}, at ${String(head).slice(0, 8)}. It lands with the next train.`,
  };
}
