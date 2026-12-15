/**
 * qa/selftest-c4-headroom.mjs — the machine headroom gate: env overrides, the second-stage admit and keep rules, the session
 * floor on commit headroom, and an injected probe (a throwing one gives both sensors missing).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftestC4Headroom({ dir, report }) {
  const H = await import(pathToFileURL(path.join(dir, 'harness', 'machine-headroom.mjs')).href);
  const boom = () => { throw new Error('probe down'); };

  // (1) the harness's own test hook gives exact numbers; a figure it lacks is a missing sensor.
  {
    const mem = (o) => ({ STUDIO_TEST_LIVE_MEM: JSON.stringify(o) });
    const h = H.machineHeadroom({ env: mem({ freeGb: 40, commitUsedGb: 20, commitLimitGb: 50 }) });
    const ok = h.availRamGb === 40 && h.commitHeadroomGb === 30 && h.missing.length === 0;
    report('C4 headroom: env overrides give exact numbers', ok, JSON.stringify(h));
    const m = H.machineHeadroom({ env: mem({ freeGb: 40 }) });
    const f = H.machineHeadroom({ env: { STUDIO_TEST_LIVE_MEM: 'fail' } });
    report('C4 headroom: a missing override lists its sensor', m.availRamGb === 40 && m.commitHeadroomGb === null && m.missing.join() === 'commitHeadroomGb' && f.missing.length === 2, JSON.stringify({ m, f }));
  }

  // (2) secondStageAdmit rules.
  {
    const ok40 = H.secondStageAdmit({ headroom: { availRamGb: 40, commitHeadroomGb: 30, missing: [] }, peakGb: 20 });
    report('C4 headroom: admit passes when every rule holds', ok40.ok === true, JSON.stringify(ok40));
    const a11 = H.secondStageAdmit({ headroom: { availRamGb: 11, commitHeadroomGb: 30, missing: [] }, peakGb: 5 });
    report('C4 headroom: admit denies at 11 GB available', a11.ok === false, JSON.stringify(a11));
    const c15 = H.secondStageAdmit({ headroom: { availRamGb: 40, commitHeadroomGb: 15, missing: [] }, peakGb: 5 });
    report('C4 headroom: admit denies at 15 GB commit headroom', c15.ok === false, JSON.stringify(c15));
    const pk = H.secondStageAdmit({ headroom: { availRamGb: 22, commitHeadroomGb: 30, missing: [] }, peakGb: 20 });
    report('C4 headroom: admit denies when peak plus reserve exceeds available RAM', pk.ok === false, JSON.stringify(pk));
    const un = H.secondStageAdmit({ headroom: { availRamGb: 31, commitHeadroomGb: 30, missing: [] } });
    report('C4 headroom: an unmeasured stage counts as 28 GB', un.ok === false && /28 GB/.test(un.why), JSON.stringify(un));
    const un2 = H.secondStageAdmit({ headroom: { availRamGb: 32, commitHeadroomGb: 30, missing: [] } });
    report('C4 headroom: an unmeasured stage fits at 32 GB (28 + 4)', un2.ok === true, JSON.stringify(un2));
  }

  // (3) a missing sensor denies with MISSING TELEMETRY in why.
  {
    const r = H.secondStageAdmit({ headroom: { availRamGb: 40, commitHeadroomGb: null, missing: ['commitHeadroomGb'] }, peakGb: 20 });
    report('C4 headroom: a missing sensor denies a second stage', r.ok === false && r.why.includes('MISSING TELEMETRY') && r.why.includes('commitHeadroomGb'), JSON.stringify(r));
  }

  // (4) secondStageKeep thresholds.
  {
    const lowA = H.secondStageKeep({ headroom: { availRamGb: 5.9, commitHeadroomGb: 30, missing: [] } });
    const lowC = H.secondStageKeep({ headroom: { availRamGb: 40, commitHeadroomGb: 7.9, missing: [] } });
    const high = H.secondStageKeep({ headroom: { availRamGb: 6.5, commitHeadroomGb: 8.5, missing: [] } });
    report('C4 headroom: keep is false below 6 GB available or 8 GB commit', lowA.keep === false && lowC.keep === false, JSON.stringify([lowA, lowC]));
    report('C4 headroom: keep is true above both floors', high.keep === true, JSON.stringify(high));
  }

  // (5) sessionsAllowed floor and missing commit sensor.
  {
    const low = H.sessionsAllowed({ headroom: { availRamGb: 40, commitHeadroomGb: 7.9, missing: [] } });
    const at = H.sessionsAllowed({ headroom: { availRamGb: 40, commitHeadroomGb: 8, missing: [] } });
    const miss = H.sessionsAllowed({ headroom: { availRamGb: 40, commitHeadroomGb: null, missing: ['commitHeadroomGb'] } });
    report('C4 headroom: sessions denied at 7.9 GB commit headroom', low.ok === false, JSON.stringify(low));
    report('C4 headroom: sessions allowed at 8 GB commit headroom', at.ok === true, JSON.stringify(at));
    report('C4 headroom: sessions allowed with a note when commit is missing', miss.ok === true && miss.why.includes('MISSING TELEMETRY'), JSON.stringify(miss));
  }

  // (6) an injected probe is used; a throwing probe gives both sensors missing without throwing.
  {
    let calls = 0;
    const h = H.machineHeadroom({ probe: () => { calls += 1; return { availGb: 30, commitUsedGb: 40, commitLimitGb: 60, gpuFreeGb: 5 }; }, env: {} });
    report('C4 headroom: an injected probe gives its figures', calls === 1 && h.availRamGb === 30 && h.commitHeadroomGb === 20 && h.gpuFreeGb === 5 && h.missing.length === 0, JSON.stringify(h));
    let threw = false; let t;
    try { t = H.machineHeadroom({ probe: boom, env: {} }); } catch { threw = true; }
    report('C4 headroom: a throwing probe gives both sensors missing', !threw && t.missing.join() === 'availRamGb,commitHeadroomGb', threw ? 'threw' : JSON.stringify(t));
  }
  // (7) not run: sessionCapNow is not exported from supervisor.mjs and no selftest calls it (see the report).
}
