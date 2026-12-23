/**
 * qa/selftest-350c.mjs — 3.50 (c): the switches of 3.4.0 to 3.4.2 are on by default (STUDIO_X unset = on; off, 0, false or no = off).
 * c1 one table: for each switch its one predicate is true unset, false for every off word, true for on; c2 STUDIO_AGENT_CLEAN
 * unset gives the clean claude launch (argv and env), off gives the old one; c3 no switch is parsed at two places in
 * harness/ or scripts/ (one reading site each, the rest call it); c4 STUDIO_PROVE_TEST (the 19th switch) is a mode: unset is
 * report, block is block, off/0/false/no is off.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

// [switch, module that holds its predicate, the predicate's name]. STUDIO_PROVE_TEST (modes report/block) is not in the table.
export const SWITCHES_350C = [
  ['STUDIO_SESSION_SCHEMA', 'harness/helpers.mjs', 'sessionSchemaOn'],
  ['STUDIO_INTERVENTIONS', 'harness/digest.mjs', 'interventionsOn'],
  ['STUDIO_AGENT_CLEAN', 'harness/agent-env.mjs', 'agentClean'],
  ['STUDIO_BRIEF_CEILINGS', 'harness/helpers.mjs', 'briefCeilingsOn'],
  ['STUDIO_DOOR_V2', 'harness/helpers.mjs', 'doorV2'],
  ['STUDIO_RETRY_SAME_TREE', 'harness/helpers.mjs', 'retrySameTreeOn'],
  ['STUDIO_BASE_RED', 'harness/helpers.mjs', 'baseRedOn'],
  ['STUDIO_STORM_GUARD', 'harness/helpers.mjs', 'stormGuardOn'],
  ['STUDIO_DONE_GATE', 'harness/done-check.mjs', 'doneGateOn'],
  ['STUDIO_FAILURE_CLASS', 'harness/helpers.mjs', 'failureClassOn'],
  ['STUDIO_CLAIM_WIDTH', 'harness/helpers.mjs', 'claimWidthOn'],
  ['STUDIO_OPS_BASICS', 'harness/helpers.mjs', 'opsBasicsOn'],
  ['STUDIO_EARLY_RED', 'harness/helpers.mjs', 'earlyRedOn'],
  ['STUDIO_GUILTY_LANE', 'harness/helpers.mjs', 'guiltyLaneOn'],
  ['STUDIO_RIG_LIVE', 'harness/heavy-budget.mjs', 'rigLive'],
  ['STUDIO_PLAY_MAP_FILL', 'harness/helpers.mjs', 'playMapFillOn'],
  ['STUDIO_FULL_RED_LANES', 'harness/helpers.mjs', 'fullRedLanesOn'],
  ['STUDIO_DEV_SPEED', 'harness/helpers.mjs', 'devSpeedOn'],
];

const OFF_WORDS = ['off', '0', 'false', 'no', 'OFF', ' off '];

export async function selftest350C({ dir, report }) {
  const guard = guardCap3000Of(report);
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);

  await guard('3.50 (c1) each of the 18 switches: unset is on, off/0/false/no is off, on is on (one predicate each)', async () => {
    const bad = [];
    for (const [name, rel, fn] of SWITCHES_350C) {
      const f = (await imp(rel))[fn];
      if (typeof f !== 'function') { bad.push(`${name}: ${rel} has no ${fn}`); continue; }
      const unset = f({});
      const offs = OFF_WORDS.filter((w) => f({ [name]: w }));
      const ons = ['on', '1', 'true', 'yes'].filter((w) => !f({ [name]: w }));
      if (!unset) bad.push(`${name}: unset is off`);
      if (offs.length) bad.push(`${name}: still on with ${offs.join(',')}`);
      if (ons.length) bad.push(`${name}: off with ${ons.join(',')}`);
    }
    return [!bad.length, bad.join('; ')];
  });

  await guard('3.50 (c2) STUDIO_AGENT_CLEAN unset: the claude argv has --strict-mcp-config and the env has ENABLE_CLAUDEAI_MCP_SERVERS=false; off: neither; strict stays strict', async () => {
    const u = (rel) => pathToFileURL(path.join(dir, rel)).href;
    const run = (extra) => {
      const env = { ...process.env, STUDIO_MAIN_ROOT: '', STUDIO_TEST_MACHINE: 'none' };
      delete env.STUDIO_AGENT_CLEAN;
      delete env.ENABLE_CLAUDEAI_MCP_SERVERS;
      Object.assign(env, extra);
      const src = `import { toolCommand } from ${JSON.stringify(u('harness/tool-adapters.mjs'))}; import { agentEnv, agentClean } from ${JSON.stringify(u('harness/agent-env.mjs'))};
const c = toolCommand('claude', { model: 'claude-test', prompt: 'P', role: 'builder' });
const e = agentEnv({ tool: 'claude', role: 'builder', model: 'm', agent: 'a' });
console.log(JSON.stringify({ argv: c.argv, mcp: e.ENABLE_CLAUDEAI_MCP_SERVERS ?? null, mode: agentClean() }));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
      try { return JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { return { err: String(r.stderr || r.stdout).slice(-600) }; }
    };
    const unset = run({});
    const off = run({ STUDIO_AGENT_CLEAN: 'off' });
    const strict = run({ STUDIO_AGENT_CLEAN: 'strict' });
    const has = (x) => (x.argv || []).includes('--strict-mcp-config') && (x.argv || []).includes('--mcp-config');
    const ok = has(unset) && unset.mcp === 'false' && unset.mode === 'on' && !has(off) && off.mcp === null && off.mode === null && has(strict) && strict.mode === 'strict';
    return [ok, JSON.stringify({ unset: unset.err || [has(unset), unset.mcp, unset.mode], off: off.err || [has(off), off.mcp, off.mode], strict: strict.err || [has(strict), strict.mode] })];
  });

  await guard('3.50 (c3) each of the 18 switches is parsed at one place in harness/ and scripts/: no second regex, the other sites call the predicate', async () => {
    const files = [];
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(r); } else if (/\.mjs$/.test(e.name)) files.push(r);
      }
    };
    walk('harness');
    walk('scripts');
    const lines = files.flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').split('\n')
      .map((l, i) => ({ f, i: i + 1, l: l.replace(/\s\/\/ .*$/, '') })).filter((x) => !/^\s*(\/\/|\*|\/\*)/.test(x.l)));
    const bad = [];
    for (const [name] of SWITCHES_350C) {
      const re = new RegExp(`(?:env\\??\\.|env\\[['"])${name}\\b|switchOf\\(['"]${name}['"]\\)`, 'g');
      const hits = lines.flatMap((x) => (x.l.match(re) || []).map(() => `${x.f}:${x.i}`));
      if (hits.length !== 1) bad.push(`${name} read at ${hits.length} places: ${hits.slice(0, 4).join(' ')}`);
    }
    return [!bad.length, bad.join('; ')];
  });

  await guard('3.50 (c4) STUDIO_PROVE_TEST is a mode: unset is report, block is block, report is report, off/0/false/no is off', async () => {
    const { proveMode } = await imp('harness/queue-compile.mjs');
    const got = { unset: proveMode({}), off: ['off', '0', 'false', 'no'].map((w) => proveMode({ STUDIO_PROVE_TEST: w })), block: proveMode({ STUDIO_PROVE_TEST: 'block' }), report: proveMode({ STUDIO_PROVE_TEST: 'report' }) };
    return [got.unset === 'report' && got.off.every((x) => x === 'off') && got.block === 'block' && got.report === 'report', JSON.stringify(got)];
  });
}
