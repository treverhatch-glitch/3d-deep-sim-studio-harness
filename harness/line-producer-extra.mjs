/**
 * harness/line-producer-extra.mjs: a step of the Line Producer pass split out of harness/line-producer.mjs: asking the
 * Director for the next ranked slice of research and expansion tasks.
 */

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
    } catch { /* asked again next pass */ }
  }
  return slice;
}
