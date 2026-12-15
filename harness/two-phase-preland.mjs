/**
 * harness/two-phase-preland.mjs — the pre-land gate of two-phase landing (harness/two-phase.mjs re-exports it).
 * The playthrough (engines.<x>.preLand.playthrough, about 2 minutes) runs first, then compile, rules and the batch's own
 * tests; a lane the playthrough convicts is handed back before any long stage.
 */

export const PRE_LAND_STAGES = ['playthrough', 'compile', 'rules', 'own-tests'];
const PLAYTHROUGH_MIN = 2;

/** engines.<x>.preLand.playthrough, checked: { command, minutes, fail, noVerdict } or null when no command is set.
 * noVerdict: exit codes that judge nobody. */
export function playthroughOf(cfg = {}) {
  const p = cfg?.preLand?.playthrough;
  const command = typeof p?.command === 'string' ? p.command.trim() : '';
  if (!command) return null;
  return {
    command,
    minutes: Number(p.minutes) > 0 ? Number(p.minutes) : PLAYTHROUGH_MIN,
    fail: typeof p.fail === 'string' ? p.fail : '',
    noVerdict: (Array.isArray(p.noVerdict) ? p.noVerdict : []).map(Number).filter(Number.isInteger),
  };
}

/**
 * The next step of the pre-land gate. done: [{ stage, status: pass|red, redLanes?, each? }] in the order they ran;
 * lanes: the batch's task ids. { stage } (run next) | { step: 'land' } | { step: 'eject', lanes, byName: true } (the
 * lanes a red stage names) | { step: 'each', of } (red playthrough naming no lane: run each lane alone, ask again with
 * each: true) | { step: 'red', of } (the land run's own red). No stage runs after a red one.
 */
export function preLandStep({ cfg = {}, done = [], lanes = [] } = {}) {
  const red = done.find((d) => d?.status === 'red');
  if (red) {
    const redLanes = Array.isArray(red.redLanes) ? red.redLanes : [];
    const named = [...new Set(redLanes.filter((t) => !lanes.length || lanes.includes(t)))];
    const out = named.length ? named : lanes.length === 1 ? lanes.slice() : [];
    if (out.length) return { step: 'eject', lanes: out, byName: true, of: red.stage };
    if (red.stage !== 'playthrough') return { step: 'red', of: red.stage };
    // Red together, green each alone: no lane is convicted by the playthrough, and the land run judges the batch.
    return red.each
      ? { step: 'land', why: 'the playthrough is red only with the lanes together' }
      : { step: 'each', of: 'playthrough' };
  }
  const passed = new Set(done.filter((d) => d?.status === 'pass').map((d) => d.stage));
  const next = PRE_LAND_STAGES.find((x) => !passed.has(x) && (x !== 'playthrough' || playthroughOf(cfg)));
  return next ? { stage: next } : { step: 'land' };
}

/** The lanes a playthrough's output names as broken ("[playthrough] lane <task>" lines) and its failed checks
 * ("[playthrough] FAIL <name>", or the command's own `fail` regex, group 1). */
export function playthroughSays(text = '', { fail = '' } = {}) {
  const t = String(text || '');
  const lanes = [...t.matchAll(/^\[playthrough\][ \t]+lane[ \t]+(\S+)/gm)].map((m) => m[1]);
  let re = null;
  try { re = fail ? new RegExp(fail, 'gm') : null; } catch { re = null; }
  const names = [...t.matchAll(/^\[playthrough\][ \t]+FAIL[ \t]+(.+?)[ \t]*$/gm), ...(re ? t.matchAll(re) : [])]
    .map((m) => String(m[1] || '').trim())
    .filter(Boolean);
  return { lanes: [...new Set(lanes)], failures: [...new Set(names)].slice(0, 20) };
}

const noRun = (status, seconds, why) => ({ status, failures: [], redLanes: [], seconds, why });

/**
 * Run the pre-land playthrough of `branch`: the studio's command (preLand.playthrough.command; {branch}, {target},
 * {folder}, {dir} are filled in), told STUDIO_LAND_ONLY=playthrough, STUDIO_LAND_PROBE=1 and the batch's task ids.
 * Exit 0 green, a noVerdict code "could not judge", any other red; cut at its minutes: no verdict.
 * { status: pass|red|none|timeout|error, failures, redLanes, seconds, why }.
 */
export function runPlaythrough({ cfg = {}, branch, target = '', folder = '', dir = '', cwd, lanes = [], env = process.env, run }) {
  const pt = playthroughOf(cfg);
  if (!pt) return noRun('none', 0, 'no preLand.playthrough command is set');
  if (!/^[A-Za-z0-9._/-]+$/.test(String(branch || ''))) {
    return noRun('error', 0, `"${String(branch).slice(0, 80)}" is not a plain branch name`);
  }
  const cmd = pt.command.replaceAll('{branch}', branch).replaceAll('{target}', target)
    .replaceAll('{folder}', folder).replaceAll('{dir}', dir);
  const t0 = Date.now();
  let r;
  try {
    const tune = JSON.stringify({ run: { lanes } });
    const penv = { ...env, STUDIO_LAND_ONLY: 'playthrough', STUDIO_LAND_PROBE: '1', STUDIO_ENGINE_TUNE: tune };
    r = run(cmd, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeoutMs: pt.minutes * 60000, env: penv });
  } catch (e) { r = { error: e }; }
  const seconds = Math.round((Date.now() - t0) / 1000);
  const text = `${r.stdout || ''}${r.stderr || ''}`.replace(/\r\n?/g, '\n');
  if (r.error?.code === 'ETIMEDOUT' || r.timedOut) {
    return noRun('timeout', seconds, `cut at its ${pt.minutes} min (preLand.playthrough.minutes)`);
  }
  if (r.error) return noRun('error', seconds, String(r.error.code || r.error.message).slice(0, 200));
  if (r.status === 0) return noRun('pass', seconds, '');
  if (pt.noVerdict.includes(Number(r.status))) {
    return noRun('none', seconds, `it could not judge (exit ${r.status}): ${text.trimEnd().split('\n').pop() || ''}`.slice(0, 300));
  }
  const said = playthroughSays(text, pt);
  const why = text.trimEnd().split('\n').slice(-6).join('\n').slice(0, 600) || `exit ${r.status ?? r.signal ?? '?'}`;
  return { status: 'red', failures: said.failures, redLanes: said.lanes, seconds, why };
}
