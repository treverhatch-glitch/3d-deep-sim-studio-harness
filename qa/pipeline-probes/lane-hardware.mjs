/**
 * qa/pipeline-probes/lane-hardware.mjs — R9 of the admission row, through both of its gates in a temp studio whose
 * game.json sets nothing but disk.hardFloorGb. Bad: a floor this volume cannot meet: the start gate refuses the session and
 * machine:heavy gives no slot, each with a record that says fail. Good: a floor of 0.1 GB: both let it in, and write nothing.
 */
import { kickoffStudio } from './config-kickoff.mjs';

const HEAVY = `import { acquireHeavy } from './harness/heavy.mjs';
let out;
try { const l = acquireHeavy(process.cwd(), 'probe-job', { kind: 'heavy', waitMin: 0, ramGb: 0.1 }); out = { held: l.held }; l.release(); }
catch (e) { out = { code: e.code, area: e.area, msg: e.message }; }
console.log('HEAVY' + JSON.stringify(out));`;

/** One studio with this hard disk floor: { gate, heavy, records }. */
function runWith(root, hardFloorGb) {
  const s = kickoffStudio(root, { disk: { hardFloorGb } });
  try {
    const env = { STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_POLL_MS: '50', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
      STUDIO_DISK_MIN_FREE_GB: '' };
    const [gate] = s.gate([{ role: 'builder', task: null }], env);
    const r = s.node(['--input-type=module', '-e', HEAVY], env);
    const line = r.text.split('\n').find((l) => l.startsWith('HEAVY'));
    const verdicts = ['session-builder', 'heavy-probe-job'].map((k) => s.record('lane-hardware', k)?.verdict || 'no record');
    return { gate, heavy: line ? JSON.parse(line.slice(5)) : { raw: r.text.slice(-600) }, verdicts };
  } finally {
    s.end();
  }
}

export async function probe({ root }) {
  const bad = runWith(root, 9000000);
  const good = runWith(root, 0.1);
  return {
    bad: { ok: !bad.gate.allow && /disk_below_hard_floor/.test(bad.gate.reasons.join()) && bad.heavy.code === 'HEAVY_BUSY' && bad.heavy.area === 'disk'
      && bad.verdicts.every((v) => v === 'fail'), detail: JSON.stringify(bad).slice(0, 1500) },
    good: { ok: good.gate.allow && Boolean(good.heavy.held) && good.verdicts.every((v) => v === 'no record'), detail: JSON.stringify(good).slice(0, 1500) },
  };
}
