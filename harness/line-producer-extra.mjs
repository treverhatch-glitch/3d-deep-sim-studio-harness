/**
 * harness/line-producer-extra.mjs: a step of the Line Producer pass split out of harness/line-producer.mjs: asking the
 * Director for the next ranked slice of research and expansion tasks; the dispatch guard's parked_laneless signal.
 */
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_STATE_DIR } from './event.mjs';
import { readJson, writeAtomic } from './fsafe.mjs';
import { signal } from './signals.mjs';
export { planGuard } from './dispatch-guard.mjs';

/** At most one Director slice: asks for the next ranked slice of research and expansion tasks. Returns its task id or null.
 * The agent name, phase label and action log come from harness/line-producer.mjs (which imports this module). */
export async function askRankedSlice(p, acting, { agent: LINE_AGENT, phaseLabel, logAction }) {
  let slice = null;
  if (p.expansion.askSlice && acting) {
    const ph = p.expansion.askSlice;
    try {
      const { addTask } = await import('./task.mjs');
      const title = `Director: next ranked slice for phase ${ph} (${phaseLabel(ph)} game): rank and size the next research and `
        + `expansion tasks it needs (titles "Research: …" or "Expansion: …", each with --phase ${ph} --size 1-5)`;
      const meta = { origin: LINE_AGENT, promoted: true, infra: true, phase: ph, lineSlice: true };
      const r = addTask({ title, role: 'director', priority: 'P2', agent: LINE_AGENT, meta });
      if (r?.id && !r.error) {
        slice = r.id;
        const what = `asked the Director for the next ranked slice for phase ${ph} (${phaseLabel(ph)} game): `
          + `${p.expansion.open} research/expansion task(s) open, under STUDIO_LINE_EXPANSION_MIN`;
        logAction({ kind: 'slice', task: r.id, what, meta: { phase: ph } });
      }
    } catch (e) { process.stderr.write(`[line-producer] the Director slice was not filed (${e.message}): asked again next pass\n`); }
  }
  return slice;
}

/**
 * One parked_laneless signal per task each time it becomes parked (not every pass): the parked set is kept in
 * .studio/line/dispatch-guard.json, and a task that leaves it and comes back is said again. p: the plan (skipWhy).
 */
export function guardSignals(p, { file = path.join(STUDIO_STATE_DIR, 'line', 'dispatch-guard.json'), signal: sig = signal } = {}) {
  const now = Object.entries(p?.skipWhy || {}).filter(([, why]) => why === 'parked_laneless').map(([id]) => id).sort();
  const before = new Set(readJson(file, {})?.parked || []);
  const fresh = now.filter((id) => !before.has(id));
  const msg = (id) => `${id} has no lane: parked from dispatch until it has one`;
  for (const id of fresh) sig('parked_laneless', { task: id }, { task: id, agent: 'line-producer', msg: msg(id) });
  if (!fresh.length && now.length === before.size) return fresh;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomic(file, `${JSON.stringify({ parked: now })}\n`);
  } catch (e) { process.stderr.write(`[line-producer] ${file} not written (${e.message}): parked tasks may be said again\n`); }
  return fresh;
}
