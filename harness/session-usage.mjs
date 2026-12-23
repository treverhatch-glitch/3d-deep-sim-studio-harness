/** harness/session-usage.mjs — the tokens and dollars in an agent program's own output (Claude Code's stream-json, codex exec --json, or one usage object). */

/** Cache writes (already in tokensIn) and, when the usage gives it, their 5-minute and 1-hour split. */
function writeSplit(u) {
  const c = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
  const n = (x) => (x === null || x === undefined || !Number.isFinite(Number(x)) ? null : Number(x));
  return {
    cacheWrite: Number(u.cache_creation_input_tokens) || 0,
    cacheWrite5m: c ? n(c.ephemeral_5m_input_tokens) : null,
    cacheWrite1h: c ? n(c.ephemeral_1h_input_tokens) : null,
  };
}

/** What the program reported at its end; null when it reported nothing. */
export function tokensFrom(log) {
  const lines = String(log || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'));
  let claude = null;
  let cost = null;
  const codex = { seen: false, in: 0, cached: 0, out: 0 };
  let plain = null;
  for (const l of lines) {
    let o;
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    if (o.type === 'result' && o.usage) {
      const u = o.usage;
      claude = {
        in: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0),
        cacheRead: u.cache_read_input_tokens || 0,
        out: u.output_tokens || 0,
        turns: Number(o.num_turns) || null,
        ...writeSplit(u),
      };
      if (o.total_cost_usd != null) cost = Number(o.total_cost_usd);
    } else if (o.type === 'turn.completed' && o.usage) {
      const u = o.usage;
      codex.seen = true;
      codex.turns = (codex.turns || 0) + 1;
      codex.in += Math.max(0, (u.input_tokens || 0) - (u.cached_input_tokens || 0));
      codex.cached += u.cached_input_tokens || 0;
      codex.out += u.output_tokens || 0;
    } else if (o.usage && (o.usage.input_tokens != null || o.usage.prompt_tokens != null)) {
      // Another tool's (or a script's) single usage report: the last one counts. In OpenAI shapes cached tokens are part of
      // prompt_tokens / input_tokens, so they come off the input (as the Codex path does). In Anthropic's shape input_tokens
      // excludes cache reads, and cache writes are added as the Claude path adds them.
      const u = o.usage;
      if (u.cache_read_input_tokens != null || u.cache_creation_input_tokens != null) {
        plain = {
          in: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0),
          cacheRead: u.cache_read_input_tokens || 0,
          out: u.output_tokens || 0,
          ...writeSplit(u),
        };
      } else {
        const cached =
          Number(u.cached_input_tokens ?? u.input_tokens_details?.cached_tokens ?? u.prompt_tokens_details?.cached_tokens) || 0;
        plain = {
          in: Math.max(0, ((u.input_tokens ?? u.prompt_tokens) || 0) - cached),
          cacheRead: cached,
          out: (u.output_tokens ?? u.completion_tokens) || 0,
        };
      }
    }
  }
  const r = claude || (codex.seen ? { in: codex.in, cacheRead: codex.cached, out: codex.out, turns: codex.turns } : plain);
  return r
    ? {
        tokensIn: r.in,
        tokensOut: r.out,
        cacheRead: r.cacheRead,
        costUsd: cost,
        turns: r.turns || null,
        cacheWrite: r.cacheWrite || 0,
        cacheWrite5m: r.cacheWrite5m ?? null,
        cacheWrite1h: r.cacheWrite1h ?? null,
      }
    : { tokensIn: 0, tokensOut: 0, cacheRead: 0, costUsd: null, turns: null, cacheWrite: 0, cacheWrite5m: null, cacheWrite1h: null };
}

/** The same, added up from each message, for a session that never got to its end. */
export function streamUsage(log) {
  const seen = new Set();
  let n = 0;
  const r = { in: 0, cacheRead: 0, out: 0, cacheWrite: 0, cacheWrite5m: null, cacheWrite1h: null };
  for (const l of String(log).split(/\r?\n/)) {
    const t = l.trim();
    if (!t.startsWith('{') || !t.includes('usage')) continue;
    let o;
    try {
      o = JSON.parse(t);
    } catch {
      continue;
    }
    if (o.type === 'result') continue;
    const u = o.message?.usage;
    if (!u || typeof u !== 'object') continue;
    const id = o.message?.id;
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    n += 1;
    const w = writeSplit(u);
    r.in += (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
    r.cacheRead += Number(u.cache_read_input_tokens) || 0;
    r.out += Number(u.output_tokens) || 0;
    r.cacheWrite += w.cacheWrite;
    if (w.cacheWrite5m !== null) r.cacheWrite5m = (r.cacheWrite5m || 0) + w.cacheWrite5m;
    if (w.cacheWrite1h !== null) r.cacheWrite1h = (r.cacheWrite1h || 0) + w.cacheWrite1h;
  }
  return n
    ? {
        tokensIn: r.in,
        tokensOut: r.out,
        cacheRead: r.cacheRead,
        costUsd: null,
        turns: n,
        cacheWrite: r.cacheWrite,
        cacheWrite5m: r.cacheWrite5m,
        cacheWrite1h: r.cacheWrite1h,
        fromStream: true,
      }
    : null;
}

export const usageOf = (log) => {
  const said = tokensFrom(log);
  return said?.tokensIn || said?.tokensOut ? said : streamUsage(log);
};
