/**
 * qa/pipeline-probes/config-kickoff.mjs — R9 of the kickoff row: the real startGate, as harness/agent.mjs calls it (a
 * task id, no root), in a temp studio whose game.json sets nothing. Bad: a build task while the version 2 Bible is
 * unsigned: refused, record fail. Good: the same task once the real interview command wrote the rest and a person signed:
 * it starts, and an allow writes nothing (the guard is asked many times a minute).
 * kickoffStudio is also qa/verify-pipe-start.mjs's temp studio.
 */
import fs from 'node:fs';
import path from 'node:path';
import { mediaStudio } from './asset.mjs';

/** A complete interview round for the intake example's game. */
export const ROUND = Object.freeze({
  checklist: { direction: 'A calm garden game', audience: 'Cozy players on a desktop PC', success: 'A demo ten people finish', visual: 'Soft low-poly, wet greens',
    feel: 'Slow and tidy', coreLoop: 'Plant, water, watch, place', playtime: 'Twenty minutes', progression: 'Three terraces, one festival',
    systemMap: 'Core and Garden', constraints: { reason: 'the budget is set after the demo' } },
  systemMap: [{ id: 'Core', name: 'Game.Core', scope: 'M1', deps: [] }, { id: 'Garden', name: 'Game.Garden', scope: 'M1', deps: ['Game.Core'] }],
  techProfile: { engine: 'unity', unityVersion: '6000.0.1f1', renderPipeline: 'URP', colorSpace: 'Linear', targetPlatform: 'Windows Desktop',
    targetFps: 60, minSpecGpu: 'RTX 2060' },
  majorDecisions: ['audience', 'visual', 'systemMap'].map((item) => ({ item, decision: `The ${item} as written`,
    alternatives: [{ option: 'a larger one', tradeoff: 'twice the work before the first playable' }] })),
});

/** The rest of the machine and the plan, held still: this is about the kickoff. */
const CALM = { STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_DISK_MIN_FREE_GB: '0' };

/** mediaStudio with the interview's commands: { ...studio, bible(...args), gate(calls, env), round(name, json), records(), refusals() }. */
export function kickoffStudio(root, game = {}) {
  const s = mediaStudio(root, game);
  const bible = (args, env = {}) => s.node(['harness/bible.mjs', ...args], env);
  const gate = (calls, env = {}) => {
    const body = `import { startGate } from './harness/start-gate.mjs';
      const base = { tool: 'claude', model: 'm', caller: 'launcher', byHand: true, pool: false, overBudget: false, why: '' };
      console.log('GATE' + JSON.stringify(${JSON.stringify(calls)}.map((c) => startGate({ ...base, ...c }))));`;
    const r = s.node(['--input-type=module', '-e', body], { ...CALM, ...env });
    const line = r.text.split('\n').find((l) => l.startsWith('GATE'));
    if (!line) throw new Error(`the start gate gave no answer: ${r.text.slice(-800)}`);
    return JSON.parse(line.slice(4));
  };
  const file = (rel) => path.join(s.dir, rel);
  const events = () => (fs.existsSync(file('.studio/events.jsonl')) ? fs.readFileSync(file('.studio/events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const records = (domain = 'config-kickoff') => (fs.existsSync(file(`.studio/records/${domain}`)) ? fs.readdirSync(file(`.studio/records/${domain}`)).sort() : []);
  const queued = (event) => events().filter((e) => e.type === 'task.added' && event(e)).map((e) => e.task);
  /** A build task on the board, as the Producer queues one; its id. */
  const build = (title = 'Watering can fills from the rain barrel') => {
    const r = s.node(['harness/task.mjs', 'add', title, '--role', 'builder', '--prototype'], CALM);
    const id = (r.text.match(/"id":\s*"(T-\d+)"/) || [])[1];
    if (!id) throw new Error(`no task was added: ${r.text.slice(-500)}`);
    return id;
  };
  const round = (name, json) => s.json(`.studio/${name}.json`, json);
  return { ...s, bible, gate, events, records, queued, build, round, file };
}

export async function probe({ root }) {
  const s = kickoffStudio(root);
  try {
    const intake = s.node(['harness/intake.mjs', '--answers', 'studio/templates/intake-example.json'], CALM);
    const task = s.build();
    const part = s.bible(['interview', '--answers', s.round('one', ROUND), '--by', 'Robin'], CALM);
    const [bad] = s.gate([{ role: 'builder', task }]);
    const verdict = s.record('config-kickoff', task)?.verdict || 'no record';
    const sign = s.bible(['interview', '--sign', '--by', 'Robin'], CALM);
    const before = fs.readFileSync(s.file(`.studio/records/config-kickoff/${task}.json`), 'utf8');
    const [good] = s.gate([{ role: 'builder', task }]);
    const quiet = fs.readFileSync(s.file(`.studio/records/config-kickoff/${task}.json`), 'utf8') === before && s.records().length === 1;
    return {
      bad: { ok: !bad.allow && bad.reasons.some((r) => /^bible_unsigned_or_incomplete/.test(r)) && verdict === 'fail',
        detail: JSON.stringify({ bad, verdict, intake: intake.text.slice(-300), part: part.text.slice(-400) }) },
      good: { ok: good.allow && sign.code === 0 && quiet, detail: JSON.stringify({ good, quiet, sign: sign.text.slice(-400) }) },
    };
  } finally {
    s.end();
  }
}
