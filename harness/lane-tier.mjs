/**
 * harness/lane-tier.mjs — what a lane of the studio's own repository changes and how risky that is (harness/tiers.mjs): the tier
 * its own diff and its own commits' trailers give it, judged by the lists main has. Code only, no model.
 */
import fs from 'node:fs';
import path from 'node:path';
import { classifyLane } from './tiers.mjs';
import { matchAny } from './globs.mjs';
import { mainBranch } from './main-root.mjs';
import { gameFolder } from './game.mjs';
import { isProposalPath, proposalTargets, parseProposal, protectedGlobsAt } from './config-proposal.mjs';
import { stdoutOf as out, strList as strs, git } from './helpers.mjs';

/**
 * The train's part of a game manifest (pure; see docs/ENGINE.md "Pins and union files"):
 *   "pins": { "tests", "report": "<cmd with {out}>", "refresh": "<cmd with {in}>", "invariants" }, "unionFiles":
 *     [paths]
 * Also: pins.files, "simPaths", "shared", "registry", "ui", "irreversible", "tiers", "runAlone" ({ maxFiles, paths }).
 */
export function readTrainSettings(j = {}) {
  const notes = [];
  // What the landing tiers (harness/tiers.mjs) and the batching rules read from the manifest.
  const extra = {};
  for (const k of ['simPaths', 'shared', 'registry', 'ui', 'irreversible']) if (j && j[k] !== undefined) extra[k] = strs(j[k]);
  if (j && j.tiers !== undefined) {
    if (j.tiers && typeof j.tiers === 'object' && !Array.isArray(j.tiers)) extra.tiers = j.tiers;
    else notes.push('tiers must be an object ({ "rules": [...], "set": {...}, "default": "B" })');
  }
  return { notes, ...extra };
}

/** The game's landing settings, from the tip of main: the manifest is protected, so a lane cannot change what judges it. */
export function trainManifest(root, tip) {
  const dir = gameFolder(root);
  const rel = `${dir}/studio.gates.json`;
  if (!dir) return { notes: [] };
  try {
    return readTrainSettings(JSON.parse(out(git(root, 'show', `${tip}:${rel}`)) || '{}'));
  } catch {
    return { notes: [`${rel} is not valid JSON on main: its landing settings are not read`] };
  }
}

/** The trailers of a lane's own commits (base..head): { key: [values] }. */
export function laneTrailers(root, base, head) {
  const r = git(root, 'log', '--format=%(trailers:only,unfold)%x00', `${base}..${head}`);
  const t = {};
  for (const l of out(r).split(/[\n\0]/)) {
    const m = l.match(/^([A-Za-z][\w-]*):\s*(.*\S)\s*$/);
    if (m) (t[m[1]] = t[m[1]] || []).push(m[2]);
  }
  return t;
}

/** The lane's own diff (merge-base with main's tip .. its head) as [{ status, path }]; a rename gives both paths. */
export function laneFiles(root, base, head) {
  const r = git(root, '-c', 'core.quotePath=false', 'diff', '--name-status', '-M', `${base}..${head}`);
  const files = [];
  for (const l of out(r).split('\n').filter(Boolean)) {
    const [st, a, b] = l.split('\t');
    if (b) {
      files.push({ status: st, path: a }, { status: st, path: b });
    } else if (a) files.push({ status: st, path: a });
  }
  return files;
}

/** The protected list (globs, addOnly) as main's tip has it: a lane can't shrink the list that judges it. */
function protectedAt(root, tip) {
  try {
    const j = JSON.parse(out(git(root, 'show', `${tip}:studio/protected.json`)));
    return {
      globs: Array.isArray(j.globs) ? j.globs.map(String) : [],
      addOnly: Array.isArray(j.addOnly) ? j.addOnly.map(String) : ['qa/regressions/**'],
    };
  } catch {
    return { globs: [], addOnly: ['qa/regressions/**'] };
  }
}

/**
 * The landing tier of a lane at `head` against main's `tip` (harness/tiers.mjs classifyLane on its own diff and its
 * own commits' trailers, with the game's manifest as main has it). Code only. Never throws.
 */
/** laneTier, or a tier C that says why none could be worked out: a tier nobody knows is never taken for a low one. */
export async function safeTier(root, lane, more, judge = laneTier) {
  try {
    return await judge(root, lane, more);
  } catch (e) {
    return {
      tier: 'C',
      why: [`its tier could not be worked out (${String(e.message).split('\n')[0]})`],
      needs: { goldenReason: [], pinMoves: [] },
    };
  }
}

export async function laneTier(root, { head, agent = null, dir = null }, { tip = null, settings = null } = {}) {
  const t = tip || out(git(root, 'rev-parse', `refs/heads/${mainBranch(root)}`));
  const s = settings || trainManifest(root, t);
  const base = out(git(root, 'merge-base', t, head)) || t;
  const prot = protectedAt(root, t);
  const files = laneFiles(root, base, head);
  // The files each config proposal of the lane names (a protected one makes the lane tier C).
  const proposals = Object.fromEntries(
    files
      .filter((f) => isProposalPath(f.path) && !String(f.status).startsWith('D'))
      .map((f) => {
        const r = git(root, 'show', `${head}:${f.path}`);
        return [f.path, r.status === 0 ? proposalTargets(r.stdout) : null];
      }),
  );
  const c = classifyLane({
    files: files,
    trailers: laneTrailers(root, base, head),
    settings: s,
    protectedGlobs: prot.globs,
    addOnly: prot.addOnly,
    proposals,
  });
  // A held lane's reason names the protected config it would change, so a release is an informed answer.
  if (c.rules.includes('config-proposal-protected')) {
    const globs = protectedGlobsAt(root, t);
    const said = [];
    for (const rel of Object.keys(proposals)) {
      const r = git(root, 'show', `${head}:${rel}`);
      const p = parseProposal(r.status === 0 ? r.stdout : '');
      for (const x of p.changes.filter((y) => matchAny(y.file, globs)))
        said.push(
          `${x.file}: ${Object.entries(x.set)
            .map(([k, v]) => `${k} = ${JSON.stringify(v)}`.slice(0, 80))
            .join(', ')}`,
        );
      if (!p.ok) said.push(`${rel} can't be read (${p.errors.slice(0, 2).join('; ')})`);
    }
    if (said.length && c.tier === 'C') c.why = [...c.why, `it proposes ${said.join('; ').slice(0, 400)}`];
  }
  return c;
}
