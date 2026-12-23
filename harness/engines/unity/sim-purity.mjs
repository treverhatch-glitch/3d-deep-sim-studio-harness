/**
 * harness/engines/unity/sim-purity.mjs — what the rules of a Unity game (Assets/Sim) may not use: the engine, the clock, an unseeded
 * random,
 * threads, files, and maths that differs between machines. It reads the text of the C#.
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripCs } from '../../cs-strip.mjs';
import { REPO_ROOT } from '../../event.mjs';
import { readTextOrNull as read, slash } from '../../helpers.mjs';
import { hashOrderRule } from '../../sim-iteration.mjs';
import { checkPurity } from './modularity.mjs';

const rel = (f) => slash(path.relative(REPO_ROOT, f));

// What the sim may not touch, matched on code with comments and strings removed.
export const SIM_BANNED = [
  { re: /\busing\s+UnityEngine\b|\bUnityEngine\./, why: 'UnityEngine (the sim is pure C#: the engine draws it, it never asks the engine)' },
  { re: /\busing\s+UnityEditor\b|\bUnityEditor\./, why: 'UnityEditor' },
  {
    re: /\bTime\s*\.\s*(?:deltaTime|time|fixedDeltaTime|unscaledDeltaTime|realtimeSinceStartup|frameCount|timeSinceLevelLoad)\b/,
    why: 'Unity time (the sim counts ticks; FixedUpdate calls Step once per tick)',
  },
  {
    re: /\bnew\s+(?:System\s*\.\s*)?Random\s*\(\s*\)/,
    why: "an unseeded System.Random (seed it from the state, or use the sim's Mulberry32)",
  },
  {
    re: /\bRandom\s*\.\s*(?:Shared|value|Range|insideUnitCircle|insideUnitSphere|onUnitSphere|rotation)\b/,
    why: 'a shared or engine random (seeded RNG in the state only)',
  },
  {
    re: /\b(?:System\s*\.\s*)?Math\s*\.\s*(?:Sin|Cos|Tan|Asin|Acos|Atan|Atan2|Sinh|Cosh|Tanh|Pow|Exp|Log|Log10|Log2|Cbrt)\s*\(/,
    why: 'platform-dependent Math transcendental (use deterministic fixed/LUT math)',
  },
  { re: /\b(?:System\s*\.\s*)?MathF\s*\./, why: 'platform-dependent MathF (use deterministic fixed/LUT math)' },
  { re: /\.GetHashCode\s*\(/, why: 'non-deterministic GetHashCode() (randomized per process in .NET)' },
  { re: /\bDateTime(?:Offset)?\s*\.\s*(?:Now|UtcNow|Today)\b/, why: 'the wall clock' },
  { re: /\bEnvironment\s*\.\s*TickCount|\bStopwatch\b/, why: 'a timer' },
  { re: /\bGuid\s*\.\s*NewGuid\s*\(/, why: 'a random Guid (ids come from the state: tick and a counter)' },
  {
    re: /\bTask\s*\.\s*(?:Run|Delay)\b|\bnew\s+Thread\s*\(|\bThreadPool\b|\bParallel\s*\./,
    why: 'threads or tasks (the order of a step must not depend on scheduling)',
  },
  { re: /\bFile\s*\.|\bDirectory\s*\.|\bHttpClient\b|\bWebRequest\b/, why: 'files or the network' },
  {
    re: /\busing\s+(?:Jint|Jurassic|Microsoft\.ClearScript)\b|\bJint\s*\.|\bV8ScriptEngine\b/,
    why: 'shadow JS/Jint engine inside C# Sim (one pure-C# rules engine only)',
  },
];

function csFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...csFiles(f));
    else if (e.name.endsWith('.cs')) out.push(f);
  }
  return out;
}

/** The sim stays pure: Assets/Sim's asmdefs (and Assets/Core + pure Assets/Systems) stay pure C#. { ok, problems, files }. */
export function simPurity(dir, simRel = 'Assets/Sim', { relFn = rel } = {}) {
  const sources = [simRel, 'Assets/Core', 'Assets/Systems'].flatMap((d) => csFiles(path.join(dir, d))).map((f) => read(f) || '');
  const order = hashOrderRule(stripCs, sources);
  return checkPurity(dir, simRel, { stripCs: order.stripCs, banned: [...SIM_BANNED, order.rule], relFn });
}
