#!/usr/bin/env node
/**
 * scripts/check-system-ownership.mjs — PR-07 ownership, autoReferenced, acyclicity, and purity validator.
 * Checks: 0 unowned .cs files under Assets/Core, Assets/Sim, Assets/Systems; autoReferenced: false on runtime
 * assemblies; acyclic .asmdef graph; recursive sim purity on pure assemblies; advisory warnings on giant classes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeAsmGraph, checkPurity, owningAsmdefOf, scanAsmdefs } from '../harness/unity-modularity.mjs';
import { SIM_BANNED, stripCs } from '../harness/unity.mjs';
import { slash } from '../harness/helpers.mjs';

const OWNED_ROOTS = ['Assets/Core', 'Assets/Sim', 'Assets/Systems'];
const NO_AUTOREF_ROOTS = ['Assets/Core', 'Assets/Sim', 'Assets/Systems', 'Assets/Game'];

function walkCs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkCs(p, out);
    else if (e.name.endsWith('.cs')) out.push(p);
  }
  return out;
}

/** Validate Unity project modularity and ownership invariants. Returns { ok, problems, warnings, assemblies }. */
export function checkSystemOwnership(unityDir) {
  const problems = [];
  const warnings = [];
  const nodes = scanAsmdefs(unityDir);
  const graph = analyzeAsmGraph(nodes);
  if (!graph.ok) {
    for (const c of graph.cycles) problems.push(`circular .asmdef dependency: ${c.join(' -> ')}`);
  }
  for (const n of nodes) {
    if (!n.valid) problems.push(`${n.file}: invalid JSON`);
    const mustNoAuto = NO_AUTOREF_ROOTS.some((r) => n.dir === r || n.dir.startsWith(`${r}/`));
    if (mustNoAuto && n.autoReferenced !== false) {
      problems.push(`${n.file}: runtime assembly "${n.name}" must set "autoReferenced": false`);
    }
  }
  const partials = new Map();
  for (const sub of OWNED_ROOTS) {
    const absSub = path.join(unityDir, sub);
    if (!fs.existsSync(absSub)) continue;
    for (const f of walkCs(absSub)) {
      const rel = slash(path.relative(unityDir, f));
      const owner = owningAsmdefOf(rel, nodes);
      const inside = owner && (owner.dir === sub || owner.dir.startsWith(`${sub}/`));
      if (!inside) problems.push(`unowned C# file outside any .asmdef under ${sub}: ${rel}`);
      const text = fs.readFileSync(f, 'utf8');
      const lines = text.split(/\r?\n/).length;
      if (lines > 600) warnings.push(`${rel}: monolithic file (${lines} lines > 600)`);
      for (const m of text.matchAll(/\bpartial\s+(?:class|struct)\s+([A-Za-z_]\w*)/g)) {
        partials.set(m[1], (partials.get(m[1]) || 0) + 1);
      }
    }
  }
  for (const [cls, count] of partials.entries()) {
    if (count > 4) warnings.push(`excessive partial files for ${cls}: ${count} files`);
  }
  const purity = checkPurity(unityDir, 'Assets/Sim', {
    stripCs, banned: SIM_BANNED, relFn: (f) => slash(path.relative(unityDir, f)),
  });
  if (!purity.ok) problems.push(...purity.problems);
  return { ok: problems.length === 0, problems, warnings, assemblies: nodes.length };
}

function main() {
  const args = process.argv.slice(2);
  const dirArg = args.find((a) => !a.startsWith('-'));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const unityDir = path.resolve(dirArg || path.join(root, 'engine', '_unity'));
  const r = checkSystemOwnership(unityDir);
  if (args.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    for (const w of r.warnings) console.warn(`[system-ownership] WARN ${w}`);
    for (const p of r.problems) console.error(`[system-ownership] FAIL ${p}`);
    if (r.ok) console.log(`[system-ownership] PASS (${r.assemblies} assemblies)`);
  }
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
