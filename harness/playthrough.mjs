#!/usr/bin/env node
/**
 * harness/playthrough.mjs — the playthrough lane (docs/PLAYTHROUGH.md): a playtester agent plays the real build through
 * a file mailbox and the harness records, stamps, hashes and checks every step.
 *   npm run playthrough -- start --persona blue|red [--seed n] [--start <mode>] [--from-save <file>] [--soak] --by <agent>
 *   | do <id> <command> [--<field> <value> ...] [--expect "<what I expect>"] | note <id> "<what happened>"
 *   | finding <id> --kind <kind> --sev P0|P1|P2 --title "..." [--step n] [--next fix|investigate] [--ui-repro <step>]
 *   | end <id> | list | show <id> | scorecard | replay <id> [--to n] | watch <id> [--finding f] [--burst]
 *   | mark <id> --finding f | control <id> --finding f --drop <step[,step]> | parity <id> [--ticks n] | sweep <id> | judge <id>
 *   | perf [--minutes 10] [--scenario idle|script <file>|replay <id>] [--wait|--force] | perf list|show <id>|compare <a> <b>
 * Exit 0 done, 1 refused or failed, 2 a usage error or a command the harness would not send.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './event.mjs';
import { flagValueOf, positionalOf } from './helpers.mjs';
import { startRun, doStep, playerFinding, endRun, closeSession } from './playthrough-run.mjs';
import { fileWork, doneReport, scorecard } from './playthrough-work.mjs';
import { replayRun, controlRun, parityRun, sweepRun } from './playthrough-replay.mjs';
import { bundle, watch, markShot } from './playthrough-film.mjs';
import { judgeRun } from './playthrough-judge.mjs';
import { perfCli } from './playthrough-perf.mjs';
import * as R from './playthrough-record.mjs';

const NUM = /^-?\d+(\.\d+)?$/;
/** A wire command's fields from `--<field> <value>` pairs (numbers as numbers); --expect is the player's, not the wire's. */
function wireArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].match(/^--([\w-]+)$/)?.[1];
    if (!k || k === 'expect' || k === 'json') { if (k === 'expect') i++; continue; }
    const v = argv[i + 1];
    out[k] = v === undefined ? true : NUM.test(v) ? Number(v) : v;
    i++;
  }
  return out;
}

function endAll(id) {
  const e = endRun(id);
  if (e.code) return e;
  for (const f of R.readFindings(id)) bundle(e.m, f);
  const filed = fileWork(e.m);
  return { code: 0, lines: [...e.lines, ...doneReport(e.m, filed)] };
}

function markCmd(id, fid) {
  const m = R.readManifest(id);
  const f = m && R.readFindings(id).find((x) => x.fid === fid);
  if (!f) return { code: 1, lines: [`No finding ${fid} in ${id}.`] };
  const out = path.join(R.findingDir(id, fid), 'som-debug.png');
  const legend = markShot(R.shotFile(id, f.step), R.readDump(id, f.step), out);
  if (!legend) return { code: 1, lines: ['No shot or no entities with a screenRect at that step.'] };
  bundle(m, f);
  return { code: 0,
    lines: [`${path.relative(REPO_ROOT, out)}: ${legend.map((l) => `${l.n}=${l.id}`).join(', ') || 'no entity on screen'}`] };
}

/** One command line to { code, lines }. */
export async function cli(argv) {
  const flag = flagValueOf(argv);
  const [cmd, id, a2] = positionalOf(argv);
  const by = flag('by') || process.env.STUDIO_LOCK_OWNER || '';
  switch (cmd) {
    case 'start': return startRun({ persona: flag('persona'), seed: flag('seed'), start: flag('start'), fromSave: flag('from-save')
      || '', soak: argv.includes('--soak'), by });
    case 'do': return a2 ? doStep(id, a2, wireArgs(argv.slice(argv.indexOf(a2) + 1)), { expect: flag('expect')
      || '' }) : { code: 2, lines: ['do <id> <command> [--<field> <value> ...]'] };
    case 'note': {
      if (!R.readManifest(id) || !a2) return { code: 2, lines: ['note <id> "<what happened>"'] };
      R.addNote(id, R.readSteps(id).length, a2);
      return { code: 0, lines: [`Noted at step ${R.readSteps(id).length}.`] };
    }
    case 'finding': return playerFinding(id, { kind: flag('kind'), sev: flag('sev'), title: flag('title'), step: flag('step'),
      next: flag('next'), uiRepro: flag('ui-repro'), by: flag('by') });
    case 'end': return endAll(id);
    case 'list': return { code: 0,
      lines: R.listRuns().map((m) => `${m.id} ${m.persona} by ${m.by} build ${m.build}` +
        ` ${m.ended ? `ended, hash ${String(m.hash).slice(0, 12)}` : 'open'}`) };
    case 'show': { const s = R.showText(id); return { code: s.code, lines: [s.text] }; }
    case 'scorecard': return { code: 0,
      lines: scorecard().map((r) => `${r.verdict.padEnd(8)} ${r.name}: ${r.why}${r.run ? ` (${r.run})` : ''}`) };
    case 'replay': return replayRun(id, { to: flag('to') });
    case 'watch': {
      const w = watch(id, { finding: flag('finding'), burst: argv.includes('--burst') });
      return w.error ? { code: 1, lines: [w.error] } : { code: 0, lines: [w.file, ...w.paths] };
    }
    case 'mark': return markCmd(id, flag('finding'));
    case 'control': return controlRun(id, { finding: flag('finding'), drop: String(flag('drop')
      || '').split(',').filter(Boolean).map(Number) });
    case 'parity': return parityRun(id, { ticks: Number(flag('ticks') || 100) });
    case 'sweep': return sweepRun(id);
    case 'judge': return judgeRun(id);
    case 'perf': return perfCli(argv.slice(argv.indexOf('perf') + 1).filter((a) => a !== '--json'));
    case 'stop': { const m = R.readManifest(id); if (m) closeSession({ box: m.box, job: m.job }, m.caps, by); return { code: 0,
      lines: ['Stopped.'] }; }
    default: return { code: 2, lines: [fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(4,
      10).map((l) => l.replace(/^ \*\s?/, '')).join('\n')] };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const r = await cli(process.argv.slice(2));
  const json = process.argv.includes('--json');
  if (json) console.log(JSON.stringify({ code: r.code, id: r.id || null, lines: r.lines }));
  else for (const l of r.lines || []) (r.code ? console.error : console.log)(l);
  process.exit(r.code);
}
