#!/usr/bin/env node
// Patch 2026-11-10 (Hatch: "give me a % of the game code translated and landed into the Unity version").
// Numerator: lines of the web game's rule code whose system is ported to C# AND landed on unity/main
//   (each tools/rules-port/<system>/vectors.json on unity/main names its web source in meta.source; a folder source
//   counts every non-test .ts file in it), plus the dice (game/simRng.ts), moved before the migration.
// Denominator: every non-test .ts file under game/hatchfield/src, without the browser-only UI and render code
//   (.tsx files, src/ui/, src/render/), which the Unity build replaces rather than translates.
// Lines are counted at the studio's current main. Usage: node scripts/csharp-progress.mjs [--json]
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const STUDIO = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const WEB = path.join(STUDIO, 'game', 'hatchfield')
const UNITY_REPO = process.env.HATCHFIELD_UNITY_REPO || 'C:/Users/HatchTag/hatchfield-unity-harness'
const TARGET = process.env.HATCHFIELD_UNITY_TARGET || 'unity/main'
const ALWAYS = ['src/game/simRng.ts'] // moved to C# before the migration started

const isRule = (rel) => rel.endsWith('.ts') && !/\.(test|spec|e2e)\.ts$/.test(rel) && !/^src\/(ui|render)\//.test(rel) && !rel.includes('/__')
const lines = (abs) => { try { return fs.readFileSync(abs, 'utf8').split('\n').length } catch { return 0 } }
function walk(dirRel, out = []) {
  const abs = path.join(WEB, dirRel)
  if (!fs.existsSync(abs)) return out
  if (fs.statSync(abs).isFile()) { if (isRule(dirRel.replace(/\\/g, '/'))) out.push(dirRel.replace(/\\/g, '/')); return out }
  for (const e of fs.readdirSync(abs)) walk(path.join(dirRel, e), out)
  return out
}

const all = walk('src')
const total = all.reduce((s, f) => s + lines(path.join(WEB, f)), 0)

const git = (...a) => execFileSync('git', ['-C', UNITY_REPO, ...a], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
const vecs = git('ls-tree', '-r', '--name-only', TARGET, 'tools/rules-port').split('\n').filter((p) => /\/vectors\.json$/.test(p))
const systems = []
const counted = new Set()
for (const v of vecs) {
  const head = git('show', `${TARGET}:${v}`).slice(0, 2000)
  const m = head.match(/"source"\s*:\s*"([^"]+)"/)
  if (!m) continue
  // A source may list several files or folders ("src/pax/index.ts, src/pax/showup.ts"); a folder's index.ts counts the folder.
  const srcs = m[1].split(/[,+]/).map((s) => s.trim().replace(/^\.\//, '')).filter(Boolean)
  const files = []
  for (const s of srcs) for (const f of walk(s.endsWith('/index.ts') ? path.posix.dirname(s) : s)) if (!counted.has(f)) { counted.add(f); files.push(f) }
  systems.push({ system: v.split('/')[2], source: srcs.join(', '), lines: files.reduce((s, f) => s + lines(path.join(WEB, f)), 0) })
}
for (const f of ALWAYS) if (!counted.has(f)) { counted.add(f); systems.push({ system: 'dice', source: f, lines: lines(path.join(WEB, f)) }) }
const done = systems.reduce((s, x) => s + x.lines, 0)
const pct = total ? (100 * done) / total : 0
const out = { at: new Date().toISOString(), target: TARGET, translatedLines: done, totalRuleLines: total, percent: Number(pct.toFixed(2)), systems }
if (process.argv.includes('--json')) console.log(JSON.stringify(out))
else {
  console.log(`C# translated and landed on ${TARGET}: ${done.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} rule lines = ${pct.toFixed(2)}%`)
  for (const s of systems) console.log(`  ${s.system.padEnd(10)} ${String(s.lines).padStart(6)}  ${s.source}`)
}
