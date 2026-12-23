/**
 * harness/ask-model.mjs — one question to a model, one answer, no tools: a judge's look at pictures, a brief's wording. It runs the
 * person's own `claude -p` (or STUDIO_ASK_CMD, which reads the prompt on stdin), so it needs no key of its own. Counted as a session.
 *   askModel({ prompt, model, images: [files], what, cmd }) -> { ok, text, costUsd } or { ok: false, why }
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitEvent } from './event.mjs';
import { agentEnv } from './agent-env.mjs';
import { spawnAgentSync } from './launch.mjs';
import { costOf, SMALL } from './models.mjs';
import { noteRunOut, spendStop } from './money.mjs';

export function askModel({ prompt, model = SMALL, images = [], what = 'a question', cmd = '', timeoutMs = 600000, env = process.env }) {
  const stop = spendStop(['claude']);
  if (stop) return { ok: false, why: stop };
  const input = images.length
    ? `${prompt}\n\nLook at these pictures with the Read tool first:\n${images.map((f) => path.resolve(f)).join('\n')}`
    : prompt;
  const opts = {
    input,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env: agentEnv({ tool: 'claude', role: 'judge', model, agent: 'ask-model' }),
  };
  const own = cmd || env.STUDIO_ASK_CMD;
  const dirs = [...new Set(images.map((f) => path.dirname(path.resolve(f))))].flatMap((d) => ['--add-dir', d]);
  const r = own
    ? spawnSync(own, { ...opts, shell: true })
    : spawnAgentSync(
        [
          'claude',
          '-p',
          '--output-format',
          'json',
          '--model',
          model,
          '--tools',
          images.length ? 'Read' : '',
          ...(images.length ? ['--allowedTools', 'Read', ...dirs] : []),
        ],
        opts,
      );
  const text = String(r.stdout || '');
  if (r.error || r.status !== 0) {
    const why =
      r.error?.message ||
      String(r.stderr || text)
        .trim()
        .split('\n')
        .pop()
        ?.slice(0, 300) ||
      `exit ${r.status}`;
    if (!own) noteRunOut('claude', `${r.stderr || ''}\n${text}`);
    return { ok: false, why };
  }
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* plain text, from an own command */
  }
  if (j?.is_error) return { ok: false, why: String(j.result || 'the model gave an error').slice(0, 300) };
  const u = j?.usage || {};
  const usage = {
    tokensIn: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0),
    tokensOut: u.output_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
    costUsd: j?.total_cost_usd ?? null,
  };
  const costUsd = costOf(usage, { model });
  emitEvent({
    type: 'agent.session.end',
    agent: 'ask-model',
    model,
    status: 'ok',
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    msg: `Asked ${model}: ${what}`,
    meta: { tool: 'claude', costUsd, cacheRead: usage.cacheRead, oneShot: true },
  });
  const said = String(j ? (j.result ?? '') : text).trim();
  return said ? { ok: true, text: said, costUsd } : { ok: false, why: 'the model answered nothing' };
}
