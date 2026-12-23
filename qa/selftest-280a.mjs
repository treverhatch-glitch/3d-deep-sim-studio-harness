/**
 * qa/selftest-280a.mjs — 2.80.0 (a): the crew's local patches folded in (HANDOFF field notes A1, 13).
 *
 * The launcher's claim step for an aider-run builder timed out at 120 s on a loaded PC (a first claim builds the lane
 * copy), and a claim that was recorded before the step died stayed with an agent that never ran. The allowlist lacked
 * dotnet, which a Unity studio's .NET sim tests need.
 */
import fs from 'node:fs';
import path from 'node:path';
import { guardCap2500Of, hrefInDirOf } from './kit.mjs';

export async function selftest280A({ dir, report }) {
  const u = hrefInDirOf(dir);
  const guard = guardCap2500Of(report);
  const { ALLOWED } = await import(u('harness/allowlist.mjs'));


  await guard('2.80 (a): dotnet is on the list of commands an agent may run without asking (a Unity studio\'s .NET tests), and no entry names one machine\'s install path (fails on 2.79.2: no dotnet)', () => [
    ALLOWED.some(([n, p]) => n === 'dotnet' && p === 'dotnet *') && ALLOWED.every(([, p]) => !/[A-Za-z]:[\\/]|\/usr\/|Program Files/.test(p)),
    JSON.stringify(ALLOWED)]);
}
