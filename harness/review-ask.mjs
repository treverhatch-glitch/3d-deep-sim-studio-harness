/**
 * harness/review-ask.mjs — a review the HARNESS asks for, with no agent session.
 *   npm run review -- ask <TASK_ID> --model <id> [--tool <tool>] [--for <review task>] [--no-commit]
 * The harness collects the task's title and spec (harness/review.mjs gather and prompt), the done-check summary and the
 * lane's diff against its base, split by file into at most review.maxParts requests of STUDIO_REVIEW_DIFF_KB (200) each
 * (harness/review-parts.mjs). Each goes to Vertex's OpenAI-compatible endpoint with the .env key (harness/vertex.mjs), or
 * for claude, codex or agy to their CLI (harness/review.mjs reviewArgv, prompt on stdin). The worst part's verdict counts.
 * An answer must carry VERDICT: APPROVE or VERDICT: CHANGES; it is recorded as `review record` does
 * (studio/reviews/<date>-<ID>-asked-<model>.md, review.recorded event, `via: harness-asked`). No verdict: saved as
 * <date>-<ID>-asked-<model>.rejected.txt, nothing recorded. A network, quota or tool failure: exit 1, a
 * review.ask_failed event, nothing recorded.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, STUDIO_STATE_DIR, emitEvent, readRecentEvents } from './event.mjs';
import { toolForModel } from './model-tool.mjs';
import { modelFamily } from './families.mjs';
import { scrub } from './secrets.mjs';
import { vertexConfigured } from './vertex.mjs';
import { git, relPosix, isoDay } from './helpers.mjs';
import { readGameJson } from './tester-config.mjs';
import { reviewMaxParts } from './config-schemas/review.mjs';
import { coverageLine, harnessFacts, joinAnswers, namesIn, planParts, worstVerdict } from './review-parts.mjs';

const HARNESS = path.dirname(fileURLToPath(import.meta.url));
export const REVIEW_DIFF_KB_DEFAULT = 200;
/**
 * 2.85 (e): the output limit a review call asks for (STUDIO_REVIEW_MAX_TOKENS, 4000). A Gemini model counts its thinking
 * against it, so 2000 cut a crew's review before its VERDICT line and the review became a draft.
 */
export const REVIEW_MAX_TOKENS_DEFAULT = 4000;
export const reviewMaxTokens = (env = process.env) => { const t = String(env.STUDIO_REVIEW_MAX_TOKENS ?? '').trim(); const n = Number(t); return t !== '' && Number.isFinite(n) && n >= 256 ? Math.round(n) : REVIEW_MAX_TOKENS_DEFAULT; };
/** 2.85 (e): the verdict line `review record` reads (harness/review.mjs recordOutsideReview), or unsure: 'approve'|'changes'|'unsure'|null. */
export function verdictOf(text) {
  const m = [...String(text || '').replace(/\r\n/g, '\n').matchAll(/^[ \t>*_#-]*verdict\**\s*:\**\s*(approve[sd]?|lgtm|changes|request(?:ed)? changes|changes requested|reject(?:ed)?|unsure)\b/gim)].map((x) => x[1].toLowerCase());
  if (!m.length) return null;
  const v = m.at(-1);
  return v === 'unsure' ? 'unsure' : /^(approve|lgtm)/.test(v) ? 'approve' : 'changes';
}
export const VERDICT_ONLY_ASK = 'Give only the verdict line for the review above, nothing else: VERDICT: approve, VERDICT: changes or VERDICT: unsure.';
export const reviewDiffKb = (env = process.env) => { const n = Number(String(env.STUDIO_REVIEW_DIFF_KB ?? '').trim()); return String(env.STUDIO_REVIEW_DIFF_KB ?? '').trim() !== '' && Number.isFinite(n) && n > 0 ? n : REVIEW_DIFF_KB_DEFAULT; };
const INFLIGHT_DIR = () => path.join(STUDIO_STATE_DIR, 'review-ask');
const INFLIGHT_MAX_MS = 20 * 60000;
const label = (m) => String(m || 'model').replace(/[^a-z0-9.-]+/gi, '-');
/** One line, with the given secrets and anything secrets.mjs knows of removed. */
const clean = (s, secrets = []) => { let t = String(s ?? ''); for (const k of secrets) if (k && k.length >= 6) t = t.split(k).join('<key>'); return scrub(t).text.replace(/\s+/g, ' ').trim(); };

// Plain patches whatever the user's git config says: harness/review-parts.mjs reads them.
const PATCH = ['--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/'];
/** One commit's patch, without its message (the builder's words); `files`: only these. '' when git could not read it. */
export function commitDiff(hash, { root = REPO_ROOT, files = ['.'] } = {}) {
  const r = git(root, 'show', '--format=', '--patch', ...PATCH, hash, '--', ...files);
  return r.status === 0 ? r.stdout : '';
}
/** A diff as review requests: its secrets removed, under `cap` bytes each, held against the files of the task's commits. */
export const planDiff = (diff, commits, cap) => planParts(diff, {
  cap, maxParts: reviewMaxParts(readGameJson()), files: commits.flatMap((c) => c.files || []), clean: (t) => scrub(t).text,
});
/** The commits' own patches of the files `diff` lacks (landed before, or changed and changed back). */
function restOf(diff, commits, root) {
  const have = new Set(namesIn(diff));
  return commits.map((c) => ({ c, files: (c.files || []).filter((f) => !have.has(f)).slice(0, 200) })).filter((x) => x.files.length)
    .map(({ c, files }) => commitDiff(c.hash, { root, files })).join('\n');
}

/**
 * The diff a reviewer session reads: { diff, from }. An engine task: its engine branch against the engine target, in the
 * engine repo. Else the lane branch (registry, train queue, or a branch holding the Studio-Task commits) against the main
 * checkout's HEAD (three dots: from their merge base). Else the task's tagged commits.
 */
export async function taskDiff(taskId, { root = REPO_ROOT, commits = [] } = {}) {
  try {
    const et = await import('./engine-tracks.mjs');
    const rec = et.engineTask(taskId, { root });
    if (rec?.engine && rec.branch) {
      const repo = et.engineRepo(rec.engine, { root });
      const target = et.engineTarget(rec.engine, { root })?.cfg?.target;
      if (repo && target) {
        const d = git(repo, 'diff', ...PATCH, `${target}...${rec.branch}`);
        if (d.status === 0) return { diff: d.stdout, from: `the engine branch ${rec.branch} against ${target}` };
      }
    }
  } catch { /* not an engine task */ }
  let branch = null;
  try { const b = JSON.parse(fs.readFileSync(path.join(STUDIO_STATE_DIR, 'lane-branches.json'), 'utf8'))[taskId]; if (typeof b === 'string') branch = b; } catch {}
  if (!branch) { try { branch = (await import('./review.mjs')).taskBranchCommits(taskId, { root })?.branch || null; } catch { branch = null; } }
  if (branch && git(root, 'rev-parse', '--verify', '-q', branch).status === 0) {
    const d = git(root, 'diff', ...PATCH, `HEAD...${branch}`);
    if (d.status === 0 && d.stdout.trim()) return { diff: d.stdout, from: `the lane branch ${branch} against its base` };
  }
  const parts = commits.map((c) => commitDiff(c.hash, { root }));
  return { diff: parts.join('\n'), from: `${commits.length} commit${commits.length === 1 ? '' : 's'} tagged with ${taskId}` };
}

/** The done-check's summary of the task, as a reviewer session would read it (`node harness/done-check.mjs <ID>`). */
export function doneSummary(taskId, { root = REPO_ROOT, type = '' } = {}) {
  // A bug's done-check replays its regression on the code before the fix, which can take minutes.
  const timeout = (type === 'bug' ? 10 : 2) * 60000;
  const argv = [path.join(HARNESS, 'done-check.mjs'), taskId];
  const r = spawnSync(process.execPath, argv, { windowsHide: true, cwd: root, encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  const late = r.error?.code === 'ETIMEDOUT' ? `(the done-check did not finish in ${timeout / 60000} min)` : '';
  return [scrub(out).text, late].filter(Boolean).join('\n') || '(the done-check printed nothing)';
}

/**
 * The Vertex transport: one chat completion, sent as the Vertex proxy sends it (the key from the main checkout's .env as
 * x-goog-api-key, never logged). { ok, text } or { ok: false, why } (why scrubbed). fetchImpl for tests.
 */
export async function vertexAsk({ model, messages, task = null, root = null, fetchImpl = globalThis.fetch, maxTokens = reviewMaxTokens() } = {}) {
  const vx = await import('./vertex.mjs');
  const r0 = root || vx.studioRoot();
  const vals = vx.mainEnv(r0);
  const key = String(vals[vx.VERTEX_KEY_ENV] || '').trim();
  const up = vx.vertexUpstream(vals);
  if (!key || !up.base) return { ok: false, why: `Vertex is paused or not configured: ${!key ? `${vx.VERTEX_KEY_ENV} is not set` : up.why} in the studio's .env` };
  const id = vx.vertexId(model);
  let res; let text = '';
  try {
    const sent = messages.map((m) => ({ ...m, content: partsFor(m.content, 'vertex') }));
    res = await fetchImpl(`${up.base}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ model: id, messages: sent, max_tokens: maxTokens }) });
    text = await res.text();
  } catch (e) { return { ok: false, why: `the request to Vertex failed: ${clean(e?.message || e, [key]).slice(0, 200)}` }; }
  if (!res.ok) {
    let msg = text;
    try { const j = JSON.parse(text); msg = (Array.isArray(j) ? j[0] : j)?.error?.message || text; } catch {}
    return { ok: false, status: res.status, why: `Vertex answered ${res.status}${res.status === 429 ? ' (quota)' : ''}: ${clean(msg, [key]).slice(0, 200)}` };
  }
  let j = null;
  try { j = JSON.parse(text); } catch { return { ok: false, why: 'Vertex answered with something that is not JSON' }; }
  try {
    const px = await import('./vertex-proxy.mjs');
    const u = px.usageOf(text);
    if (u) {
      const c = px.countsOf(u.usage);
      const m = vx.vertexId(u.model || id);
      const line = { ts: new Date().toISOString(), session: 'review-ask', task, tool: 'vertex', model: m, in: c.in, out: c.out, total: c.total, usd: px.usdOf(r0, m, c) };
      fs.mkdirSync(path.dirname(vx.usageFile(r0)), { recursive: true });
      fs.appendFileSync(vx.usageFile(r0), `${JSON.stringify(line)}\n`);
    }
  } catch { /* usage is reported, never a blocker */ }
  const content = j?.choices?.[0]?.message?.content;
  const out = Array.isArray(content) ? content.map((p) => p?.text || '').join('') : String(content || '');
  return out.trim() ? { ok: true, text: out } : { ok: false, why: 'Vertex answered with no text' };
}

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
/**
 * 3.20 (j): a message's content may be a list of { type: 'text', text } and { type: 'image', path } parts. Vertex gets
 * each picture inline (OpenAI image_url, a data URI); a CLI gets its path to open. A plain string passes as it is.
 */
function partsFor(content, to) {
  if (!Array.isArray(content)) return content;
  const img = (p) => (to === 'vertex' ? { type: 'image_url', image_url: { url: `data:${MIME[path.extname(p.path).toLowerCase()] || 'image/png'};base64,${fs.readFileSync(p.path).toString('base64')}` } } : `[picture: ${p.path} (open this image file and look at it)]`);
  const out = content.map((p) => (p?.type === 'image' ? img(p) : to === 'vertex' ? { type: 'text', text: String(p?.text ?? '') } : String(p?.text ?? '')));
  return to === 'vertex' ? out : out.join('\n');
}

/** One request on a review tool's road: Vertex over HTTP (its .env from vertexRoot, else the studio's), else the tool's read-only CLI. */
export async function askTool({ tool, model, messages, task = null, root = REPO_ROOT, vertexRoot = null, maxTokens = reviewMaxTokens(), fetchImpl = globalThis.fetch, judge = false, tier = null }) {
  try { return tool === 'vertex' ? await vertexAsk({ model, messages, task, root: vertexRoot, maxTokens, fetchImpl }) : await cliAsk({ tool, model, messages, root, judge, tier }); }
  catch (e) { return { ok: false, why: clean(e?.message || e).slice(0, 200) }; }
}

/**
 * The claude review command for a model (none named: the judge tier's for a judge, else the model of `tier`), at the
 * effort policy's level for that tier. judge: the final judge or a release review, the only work on T5.
 */
export async function claudeAskArgv({ model = null, text = '', judge = false, tier = null } = {}) {
  const { TIERS, effortFor } = await import('./model-tiers.mjs');
  const m = model || (judge ? TIERS.T5.model : TIERS[tier]?.model || null);
  const { effort } = m ? effortFor({ model: m, role: 'reviewer', judge, tier, channel: 'cli' }) : { effort: null };
  return (await import('./review.mjs')).reviewArgv('claude', m, text, effort);
}

/** A CLI transport (claude, codex, agy): the read-only review command, the prompt on stdin. */
export async function cliAsk({ tool, model, messages, root = REPO_ROOT, judge = false, tier = null } = {}) {
  const text = messages.map((m) => `${m.role === 'system' ? 'Instructions' : 'Review this'}:\n${partsFor(m.content, 'cli')}`).join('\n\n');
  let argv;
  if (tool === 'agy') { const { agyOptions } = await import('./agent.mjs'); argv = ['agy', ...agyOptions(model, { ...process.env, STUDIO_AGY_PRINT_TIMEOUT: '900s', STUDIO_AGY_MODE: 'off' })]; }
  else if (tool === 'claude') argv = await claudeAskArgv({ model, text, judge, tier });
  else if (tool === 'codex') argv = (await import('./review.mjs')).reviewArgv(tool, model, text);
  else return { ok: false, why: `the harness has no transport to ask ${tool} for a review (vertex, claude, codex, agy)` };
  const { spawnAgentSync } = await import('./launch.mjs');
  const r = spawnAgentSync(argv, { cwd: root, encoding: 'utf8', input: text, timeout: 15 * 60000, maxBuffer: 32 * 1024 * 1024 });
  const out = String(r.stdout || '').trim();
  if (r.status === 0 && out) return { ok: true, text: out };
  return { ok: false, why: `${tool} exited ${r.status ?? 'without a code'}${r.stderr ? `: ${clean(String(r.stderr).trim().split('\n').pop()).slice(0, 160)}` : ''}` };
}

const VERDICT_FIRST = 'Answer with the text of the review only. Your FIRST line, before any finding, must be exactly one of: VERDICT: approve | VERDICT: changes | VERDICT: unsure. Then WHY and ISSUES, as asked.';
/**
 * One request and its verdict: { ok, text, verdict, followUp } or { ok: false, why, status }. The verdict is asked for
 * FIRST, so an answer cut at the output limit still carries it; one with findings but no verdict line gets one more
 * request, for that line only.
 */
async function askPart(call, messages, note) {
  messages[1].content += `\n\n${note}\n\n${VERDICT_FIRST}`;
  const r = await call(messages);
  if (!r?.ok) return { ok: false, why: r?.why || 'the model gave no answer', status: r?.status };
  const text = String(r.text || '');
  const verdict = verdictOf(text);
  if (verdict || !text.trim()) return { ok: true, text, verdict, followUp: false };
  const r2 = await call([...messages, { role: 'assistant', content: text }, { role: 'user', content: VERDICT_ONLY_ASK }]);
  const line = r2?.ok ? String(r2.text).replace(/\r\n/g, '\n').split('\n').find((l) => verdictOf(l)) : null;
  if (!line) return { ok: true, text, verdict: null, followUp: true };
  const said = '(The verdict line came from a second, verdict-only request: the first answer had none.)';
  return { ok: true, text: `${line.trim()}\n${text}\n\n${said}`, verdict: verdictOf(line), followUp: true };
}

/**
 * Ask one model for a review of taskId and record its answer. { ok, code, line, file?, verdict?, draft? }.
 * deps: { transport({ tool, model, messages, task }) -> { ok, text } | { ok: false, why }, fetchImpl, doneSummary(taskId) }.
 */
export async function askReview(taskId, { model, tool = null, forTask = null, noCommit = false, env = process.env, root = REPO_ROOT, deps = {} } = {}) {
  const fail = (line, extra = {}) => {
    const why = clean(line).slice(0, 400);
    emitEvent({ type: 'review.ask_failed', agent: 'review-ask', to: 'producer', task: taskId, status: 'warn', msg: `${taskId}: the harness-asked review did not happen: ${why}`.slice(0, 600), meta: { model: model || null, tool: tool || null, ...(forTask ? { forTask } : {}), why, ...extra } });
    return { ok: false, code: 1, line: `${taskId}: no review recorded: ${why}` };
  };
  if (!model) return fail('say which model: --model <id>');
  const need = toolForModel(model, { env, root });
  if (!tool) tool = need.tool;
  if (!tool) return fail(need.why);
  if (need.tool && need.tool !== tool) return fail(`${model} runs on the ${need.tool} tool, not ${tool} (${need.why})`);
  if (tool === 'vertex' && !deps.transport) { const c = (await import('./vertex.mjs')).vertexConfigured(); if (!c.ok) return fail(c.why); }
  const rv = await import('./review.mjs');
  const no = rv.recordRefusal('review-ask', env);
  if (no) return fail(no);
  const g = rv.gather(taskId);
  if (g.error) return fail(g.error);
  const d = await taskDiff(taskId, { root, commits: g.commits });
  const plan = planDiff([d.diff, restOf(d.diff, g.commits, root)].join('\n'), g.commits, Math.round(reviewDiffKb(env) * 1024));
  const facts = harnessFacts((deps.doneSummary || doneSummary)(taskId, { root, type: g.type }), g.type);
  const maxTokens = reviewMaxTokens(env);
  const call = async (msgs) => {
    if (!deps.transport) return askTool({ tool, model, messages: msgs, task: taskId, maxTokens, fetchImpl: deps.fetchImpl || globalThis.fetch, root });
    try { return await deps.transport({ tool, model, messages: msgs, task: taskId, maxTokens }); } catch (e) { return { ok: false, why: String(e?.message || e) }; }
  };
  const answers = [];
  for (let i = 0; i < plan.parts.length; i += 1) {
    const r = await askPart(call, rv.prompt({ ...g, plan }, { i, facts }), `The diff above is ${d.from}.`);
    if (!r.ok) return fail(`${plan.parts.length > 1 ? `part ${i + 1} of ${plan.parts.length}: ` : ''}${r.why}`, r.status ? { status: r.status } : {});
    answers.push(r);
  }
  const verdict = worstVerdict(answers.map((a) => a.verdict));
  const followUp = answers.some((a) => a.followUp);
  const answer = joinAnswers(plan, answers);
  // An unsure verdict is no verdict: the answer is kept as a draft and nothing is recorded (a person or another model decides).
  if (verdict === 'unsure') {
    const date = isoDay();
    const draft = path.join(REPO_ROOT, 'studio', 'reviews', `${date}-${taskId}-asked-${label(model)}.rejected.txt`);
    try { fs.mkdirSync(path.dirname(draft), { recursive: true }); fs.writeFileSync(draft, `Unsure: ${model} answered VERDICT: unsure. Asked on ${tool} for ${taskId}. Nothing was recorded.\n\n${scrub(answer).text}\n`); } catch {}
    const rel = relPosix(REPO_ROOT, draft);
    const out = fail(`${model} answered VERDICT: unsure; the answer is saved as ${rel}`, { draft: rel, unsure: true });
    return { ...out, draft: rel };
  }
  // 2.84 (r): the review task `--for` names is started first (as the harness's own "review-ask"), so the review note written
  // below is newer than its start: the done-check for a review task reads "a review note since the task started".
  const closer = forTask ? startForClose(forTask, { root }) : null;
  const rec = rv.recordOutsideReview(taskId, { by: model, family: modelFamily(model), text: answer, model, implementer: g.builder, noCommit, env, asked: { tool, forTask, by: 'review-ask', coverage: coverageLine(plan.coverage) } });
  if (!rec.ok) {
    const date = isoDay();
    const draft = path.join(REPO_ROOT, 'studio', 'reviews', `${date}-${taskId}-asked-${label(model)}.rejected.txt`);
    try { fs.mkdirSync(path.dirname(draft), { recursive: true }); fs.writeFileSync(draft, `Rejected draft: ${clean(rec.error)}\nAsked: ${model} on ${tool} for ${taskId}. Nothing was recorded.\n\n${scrub(answer).text}\n`); } catch {}
    const rel = relPosix(REPO_ROOT, draft);
    if (closer?.started) runTask(['pause', forTask, '--note', `the harness-asked review of ${taskId} recorded nothing; ${forTask} is handed back`], { root });
    const out = fail(`${rec.noVerdict ? `the answer has no VERDICT line${followUp ? ' (and a second, verdict-only request gave none)' : ''}` : rec.error}; the answer is saved as ${rel}`, { draft: rel });
    return { ...out, draft: rel };
  }
  const base = `${taskId}: ${rec.verdict} from ${model} (${tool}, asked by the harness). ${coverageLine(plan.coverage)}${plan.coverage.partial ? ' (a review in part is no approval)' : ''}. Written to ${rec.file}${rec.committed ? ' and committed' : rec.warn ? `; ${rec.warn}` : ''}`;
  if (!forTask) return { ok: true, code: 0, file: rec.file, verdict: rec.verdict, line: base };
  const closed = closeReviewTask(forTask, closer, { reviewed: taskId, file: rec.file, model, root });
  return { ok: true, code: 0, file: rec.file, verdict: rec.verdict, closed: closed.ok, line: `${base}. ${closed.ok ? `${forTask} was closed by the harness.` : `${forTask} was not closed: ${closed.why}; to close it: ${closed.fix}`}` };
}

/**
 * 2.84 (r): run one `task` command the way a harness step does: node harness/task.mjs <args> --agent review-ask, from the
 * checkout it works in. The name matches no worker name (permission.mjs WORKER_NAME). { ok, out }; never throws.
 */
const CLOSER = 'review-ask';
function runTask(args, { root = REPO_ROOT } = {}) {
  try {
    const r = spawnSync(process.execPath, [path.join(root, 'harness', 'task.mjs'), ...args, '--agent', CLOSER], { windowsHide: true, cwd: root, encoding: 'utf8', timeout: 20 * 60000, maxBuffer: 16 * 1024 * 1024 });
    const out = `${r.stderr || ''}\n${r.stdout || ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
    return { ok: r.status === 0, out: clean(out.find((l) => /not done|can't|cannot|refus|held|claimed|not found|is done|stopped|waits/i.test(l)) || out[0] || `exit ${r.status ?? 'without a code'}`).slice(0, 300) };
  } catch (e) { return { ok: false, out: clean(e?.message || e).slice(0, 300) }; }
}

/** Start the review task before the review is recorded: { started, why }. A refusal is kept for the close step. */
function startForClose(reviewTask, { root = REPO_ROOT } = {}) {
  const r = runTask(['start', reviewTask], { root });
  return { started: r.ok, why: r.ok ? '' : r.out };
}

/**
 * Close the review task the same way a reviewer session does: `task done <review task>` (the done-check for a review task:
 * a review note since it started; no game checks run for a reviewer's task). A refusal never fails the review: one
 * review.ask_close_failed event for the producer, with the command that closes it.
 */
function closeReviewTask(reviewTask, closer, { reviewed, file, model, root = REPO_ROOT } = {}) {
  const fix = `npm run task -- done ${reviewTask} --agent <you>`;
  let why = closer?.started ? '' : `it could not be started (${closer?.why || 'no answer'})`;
  if (!why) {
    const r = runTask(['done', reviewTask], { root });
    if (r.ok) return { ok: true };
    why = `task done refused it (${r.out})`;
  }
  emitEvent({ type: 'review.ask_close_failed', agent: CLOSER, to: 'producer', task: reviewTask, status: 'warn', msg: `${reviewTask}: the review of ${reviewed} is recorded, but ${reviewTask} was not closed: ${why}. To close it: ${fix}`.slice(0, 600), meta: { reviewed, forTask: reviewTask, model: model || null, file: file || null, why } });
  return { ok: false, why, fix };
}

/**
 * For the launcher: start `review ask` (detached) for a reviewer task whose planned tool cannot run commands, unless one is
 * in flight or this review task's harness-asked review is already recorded. { started, message }. Never throws.
 */
export function startReviewAsk({ reviewTask, reviewed, model, tool, by = 'launcher', events = null, spawnImpl = spawn } = {}) {
  try {
    const ev = events || readRecentEvents(20000);
    const rec0 = ev.filter((e) => e.type === 'review.recorded' && e.task === reviewed && e.meta?.via === 'harness-asked' && e.meta?.forTask === reviewTask).pop();
    // 2.84 (r): the harness closes the review task itself after recording; a refused close (review.ask_close_failed) leaves the
    // one "only needs closing" text below, the same every pass, so the supervisor's back-off on repeated refusals quiets it.
    const failed = ev.filter((e) => e.type === 'review.ask_close_failed' && e.task === reviewTask).pop();
    const done = rec0 || (failed ? { meta: failed.meta } : null);
    if (rec0 && ev.some((e) => e.type === 'task.done' && e.task === reviewTask && String(e.ts) >= String(rec0.ts))) return { started: false, message: `Not started: ${reviewTask} is already done (the harness asked ${rec0.meta.model || 'a model'} for the review of ${reviewed} and closed it).` };
    if (done) return { started: false, message: `Not started: the harness already asked ${done.meta.model || 'a model'} for the review of ${reviewed} (${done.meta.file || 'studio/reviews/'}); ${reviewTask} only needs closing: npm run task -- done ${reviewTask} by a person or the Producer.` };
    if (tool === 'vertex') { const c = vertexConfigured(); if (!c.ok) return { started: false, message: `Not started: ${tool} cannot run commands, so the harness would ask ${model} for the review of ${reviewed} itself, but ${c.why}.` }; }
    const f = path.join(INFLIGHT_DIR(), `${reviewed}.json`);
    let cur = null;
    try { cur = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    if (cur && Date.now() - Date.parse(cur.at) < INFLIGHT_MAX_MS) return { started: false, message: `Not started: the harness is already asking ${cur.model} for the review of ${reviewed} (since ${String(cur.at).slice(11, 16)} UTC).` };
    const c = spawnImpl(process.execPath, [path.join(HARNESS, 'review.mjs'), 'ask', reviewed, '--model', model, '--tool', tool, '--for', reviewTask], { windowsHide: true, cwd: REPO_ROOT, detached: true, stdio: 'ignore' });
    try { c.unref(); } catch {}
    try { fs.mkdirSync(INFLIGHT_DIR(), { recursive: true }); fs.writeFileSync(f, `${JSON.stringify({ reviewTask, model, tool, pid: c.pid || null, at: new Date().toISOString() })}\n`); } catch {}
    emitEvent({ type: 'review.ask_started', agent: by, to: 'producer', task: reviewTask, msg: `${reviewTask}: ${tool} cannot run commands, so no reviewer session starts: the harness asks ${model} for the review of ${reviewed} itself (npm run review -- ask)`, meta: { reviewed, model, tool } });
    return { started: true, message: `Not started as a session: ${tool} cannot run commands, so the harness asks ${model} for the review of ${reviewed} itself (npm run review -- ask; see the review.ask_* events).` };
  } catch (e) { return { started: false, message: `Not started: the harness could not ask for the review: ${clean(e?.message || e).slice(0, 200)}` }; }
}

/** The command line of `npm run review -- ask` (called from harness/review.mjs). */
export async function askCli(argv) {
  const id = argv.find((a) => /^[A-Z]+-\d+$/.test(a));
  const flag = (k) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : null);
  if (!id || !flag('model')) return { code: 1, line: 'Usage: npm run review -- ask <TASK_ID> --model <id> [--tool <tool>] [--for <review task>] [--no-commit]' };
  try {
    const r = await askReview(id, { model: flag('model'), tool: flag('tool'), forTask: flag('for'), noCommit: argv.includes('--no-commit') });
    return { code: r.code, line: r.line };
  } finally {
    try { const f = path.join(INFLIGHT_DIR(), `${id}.json`); const cur = JSON.parse(fs.readFileSync(f, 'utf8')); if (!cur.pid || cur.pid === process.pid || !flag('for') || cur.reviewTask === flag('for')) fs.rmSync(f, { force: true }); } catch {}
  }
}
