/**
 * harness/playthrough-work.mjs — a playthrough's findings become work. At `end` each finding is matched against the
 * open tasks (the same kind and a close title); a new one is filed through the
 * board's own addTask with its bundle's path: `fix` a bug task for a builder, `investigate` a task for a red playtester
 * to reproduce it with a control run. Then the run's report and the playthrough.done event. `scorecard` rates each
 * configured milestone from the newest run that decided it: PLAYABLE, ROUGH or BROKEN.
 */
import { emitEvent, REPO_ROOT } from './event.mjs';
import { addTask, parseNextQueue } from './task.mjs';
import { relPosix } from './helpers.mjs';
import * as R from './playthrough-record.mjs';
import { playthroughConfig } from './playthrough-wire.mjs';

/** Shared words over the longer title's words, 0 to 1. */
function titleOverlap(a, b) {
  const words = (t) =>
    new Set(
      String(t || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2 && !/^(the|and|for|with|from|its)$/.test(w)),
    );
  const [A, B] = [words(a), words(b)];
  return A.size && B.size ? [...A].filter((w) => B.has(w)).length / Math.max(A.size, B.size) : 0;
}
const TITLE_MIN = 0.7;
const TITLE_RE = /playthrough (\w+): (.*?)(?: \(bundle [^)]*\))?$/i;
export const taskTitle = (f, bundle) =>
  `${f.next === 'investigate' ? 'Playtest: reproduce' : 'Bug:'} playthrough ${f.kind}: ${f.title} (bundle ${bundle})`;

/** Every recorded finding that was filed, by its task id (a harness check's findings match on check and object). */
const filedFindings = () =>
  new Map(
    R.listRuns()
      .flatMap((m) => R.readFindings(m.id))
      .filter((x) => x.task && !x.matched)
      .map((x) => [x.task, x]),
  );

/** The open task a finding matches (same kind, close title; for a harness check the same check and object), or null. */
export function matchOpen(f, board = parseNextQueue(), filed = filedFindings()) {
  for (const t of [...board.inProgress, ...board.backlog]) {
    const m = String(t.title || '').match(TITLE_RE);
    if (!m || m[1].toLowerCase() !== f.kind) continue;
    const from = filed.get(t.id);
    if (from?.check && f.check) {
      if (from.check === f.check && from.object === f.object) return t;
      continue;
    }
    if (titleOverlap(m[2], f.title) >= TITLE_MIN) return t;
  }
  return null;
}

/** File the run's findings: [{ fid, task, matched? , error? }]. Each finding keeps its task id. */
export function fileWork(m) {
  const out = [];
  for (const f of R.readFindings(m.id)) {
    if (f.task) {
      out.push({ fid: f.fid, task: f.task, already: true });
      continue;
    }
    const same = matchOpen(f);
    if (same) {
      R.writeFinding(m.id, { ...f, task: same.id, matched: true });
      out.push({ fid: f.fid, task: same.id, matched: true });
      continue;
    }
    const bundle = relPosix(REPO_ROOT, R.findingDir(m.id, f.fid));
    const role = f.next === 'investigate' ? 'playtester' : 'builder';
    const t = addTask({
      title: taskTitle(f, bundle),
      role,
      priority: f.sev,
      agent: 'playthrough',
      meta: {
        type: f.next === 'investigate' ? 'playtest' : 'bug',
        promoted: true,
        origin: 'harness',
        playthrough: { run: m.id, finding: f.fid, bundle, step: f.step },
      },
    });
    if (t?.id) R.writeFinding(m.id, { ...f, task: t.id });
    out.push({ fid: f.fid, task: t?.id || null, ...(t?.id ? {} : { error: t?.message || 'not filed' }) });
  }
  return out;
}

/** The end-of-run report and the playthrough.done event: lines. */
export function doneReport(m, filed) {
  const fs0 = R.readFindings(m.id);
  const count = (k) => fs0.filter((f) => f.sev === k).length;
  const lines = [
    `Playthrough ${m.id} ended. Hash ${m.hash || 'none'} over ${R.readSteps(m.id).length}` +
      ` steps${m.chainOk === false ? ' (CHAIN BROKEN)' : ''}.`,
  ];
  lines.push(`Findings: ${fs0.length} (P0 ${count('P0')}, P1 ${count('P1')}, P2 ${count('P2')}).`);
  for (const r of filed)
    lines.push(
      `  ${r.fid}:` +
        ` ${r.matched ? `matches open task ${r.task}` : r.task ? `${r.already ? 'filed earlier as' : 'filed as'} ${r.task}` : `NOT FILED: ${r.error}`}`,
    );
  const cfg = playthroughConfig();
  if (m.persona === 'blue' && m.start === 'new') {
    for (const ms of cfg.milestones) {
      const t = m.milestones?.[ms.name];
      lines.push(
        `  milestone ${ms.name}:` +
          ` ${t ? `reached at step ${t.step}, tick ${t.tick}${t.clock !== null ? `, clock ${t.clock}` : ''}` : 'not reached'}`,
      );
    }
  }
  if (m.persona === 'blue' && m.popups?.length) lines.push(`Popups the player met and answered: ${m.popups.join(', ')}.`);
  emitEvent({
    type: 'playthrough.done',
    agent: m.by,
    msg: `Playthrough ${m.id} ended: hash ${m.hash}, ${fs0.length} findings (P0 ${count('P0')}, P1 ${count('P1')}, P2 ${count('P2')})`,
    meta: {
      id: m.id,
      hash: m.hash,
      steps: R.readSteps(m.id).length,
      findings: fs0.length,
      p0: count('P0'),
      p1: count('P1'),
      p2: count('P2'),
      tasks: filed.map((r) => r.task).filter(Boolean),
    },
  });
  return lines;
}

/** Per configured milestone, from the newest run that decided it: [{ name, verdict, run, why }]. */
export function scorecard() {
  const cfg = playthroughConfig();
  const runs = R.listRuns().filter((m) => m.ended);
  return cfg.milestones.map((ms) => {
    for (const m of runs) {
      const fs0 = R.readFindings(m.id);
      const missed = fs0.find((f) => f.check === 'milestone' && f.object === ms.name);
      const t = m.milestones?.[ms.name];
      if (!t && !missed) continue;
      const upTo = fs0.filter((f) => !t || (f.step ?? 0) <= t.step);
      if (!t) return { name: ms.name, verdict: 'BROKEN', run: m.id, why: 'not reached inside its budget' };
      if (upTo.some((f) => f.sev === 'P0')) return { name: ms.name, verdict: 'BROKEN', run: m.id, why: 'a P0 on the way' };
      if (upTo.some((f) => f.sev === 'P1')) return { name: ms.name, verdict: 'ROUGH', run: m.id, why: 'reached with a P1 on the way' };
      return { name: ms.name, verdict: 'PLAYABLE', run: m.id, why: `reached at step ${t.step}, no P0 or P1 on the way` };
    }
    return { name: ms.name, verdict: 'UNKNOWN', run: null, why: 'no ended run reached it or ran past its budget' };
  });
}
