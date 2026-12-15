/**
 * harness/stats/brief.mjs: renders the collected data as a plain-text brief of at most 3,000 characters.
 * Line order is fixed so the same data gives the same bytes. A figure with no rows prints MISSING TELEMETRY.
 * When the text is too long the longest lists lose whole lines (never a cut line) and the last line counts them.
 */

export const BRIEF_MAX = 3000;
const MISSING = 'MISSING TELEMETRY';
const LINE_W = 100;
const show = (x, unit = '') => (x === null || x === undefined ? MISSING : `${x}${unit}`);

/** Packs items into lines of at most LINE_W characters, each line starting with `indent`. */
function wrap(items, indent = '  ') {
  const lines = [];
  let cur = '';
  for (const it of items) {
    const next = cur ? `${cur}, ${it}` : `${indent}${it}`;
    if (cur && next.length > LINE_W) { lines.push(cur); cur = `${indent}${it}`; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };

function tokenLine(t) {
  const parts = ['client_base', 'tools', 'role', 'brief', 'task'];
  if (!t || parts.every((p) => t[p] === null || t[p] === undefined)) return `First-call token split (medians): ${MISSING}`;
  return `First-call token split (medians): ${parts.map((p) => `${p} ${show(t[p])}`).join(', ')}`;
}

function gateSections(g) {
  const g0 = g || {};
  const list = (title, items) => ({
    head: `${title}:`,
    lines: items === null || items === undefined ? [`  ${MISSING}`] : items.length ? wrap(items) : ['  none'],
  });
  return [
    list('Most-run gates (runs)', g0.runs ? g0.runs.slice(0, 8).map((x) => `${x.gate} ${x.runs}`) : null),
    list('Gates with zero hits', g0.zero),
    list('Gates that never blocked', g0.never_block),
  ];
}

/** Builds the sections: fixed head lines, plus lists whose lines may be dropped from the end. */
function sections(d) {
  const tr = d.trains || {};
  const out = [];
  out.push({ head: `Studio stats brief, last ${d.days} days (generated ${d.generated || MISSING})`, lines: [] });
  out.push({ head: `Trains: ${show(tr.count)}; end-to-end minutes median ${show(tr.median_min)}, p90 ${show(tr.p90_min)}; `
    + `trains/day ${show(tr.per_day)}, lanes/day ${show(tr.lanes_per_day)}`, lines: [] });
  const st = d.stages || [];
  const stageItems = st.slice(0, 10).map((s) => `${s.stage} ${s.median_s}`);
  out.push({ head: 'Slowest stages (median seconds):', lines: st.length ? wrap(stageItems) : [`  ${MISSING}`] });
  const rb = d.reds?.by || [];
  const redItems = rb.map((r) => `${r.category} ${r.n}`);
  out.push({ head: `Reds: ${show(d.reds?.total)} by fail_category:`, lines: rb.length ? wrap(redItems) : ['  none'] });
  out.push({ head: `Builder idle waiting on a train: ${show(d.builder_idle_waiting_on_train_min, ' min')}`, lines: [] });
  out.push({ head: tokenLine(d.first_call_tokens), lines: [] });
  out.push({ head: `Peak commit: ${show(d.peak_commit_gb, ' GB')}; disk low-water mark: ${show(d.disk_low_water_gb, ' GB')}`,
    lines: [] });
  out.push(...gateSections(d.gates));
  const an = d.annotations || [];
  const noteLines = an.slice(0, 3).map((a) => `  [${a.tag}] ${a.target_kind}:${a.target_id} ${clip(a.text, 110)}`);
  out.push({ head: 'Newest annotations:', lines: an.length ? noteLines : ['  none'] });
  return out;
}

const flat = (secs) => secs.flatMap((s) => [s.head, ...s.lines]);

/** The brief text; always at most BRIEF_MAX characters. */
export function renderBrief(data) {
  const secs = sections(data || { days: MISSING });
  let dropped = 0;
  const size = () => flat(secs).join('\n').length + (dropped ? `\n(${dropped} lines left out)`.length + 4 : 0);
  while (size() > BRIEF_MAX) {
    let best = null;
    for (const s of secs) if (s.lines.length > 1 && (!best || s.lines.length >= best.lines.length)) best = s;
    if (!best) break;
    best.lines.pop();
    dropped += 1;
  }
  const lines = flat(secs);
  if (dropped) lines.push(`(${dropped} lines left out)`);
  return lines.join('\n');
}
