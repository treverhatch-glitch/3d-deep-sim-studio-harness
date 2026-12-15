/**
 * qa/selftest-w2-roles.mjs: W2, the five canonical roles and skill packs (legacy names as deprecated aliases), the
 * measured cut of the controllable prompt, the 1-in-3 shadow arm, studio/game.json comment keys and unknown keys, and the
 * dispatcher's authority (proven no-ops, folder-split proposals, a stale Producer ask requeued once).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const NOW = Date.parse('2026-06-15T12:00:00.000Z');
const J = (x) => JSON.stringify(x);
const CANON = ['producer', 'director', 'builder', 'verifier', 'dispatcher'];
const NEVER_PHRASES = ['studio/protected.json', 'keys or tokens', 'lane', '--no-verify', 'weaken'];
// One representative task per legacy role file (the role, its title).
const TASKS = {
  producer: 'Plan the next milestone from the unmet exit criteria', director: 'Director review of phase 1',
  builder: 'Add one player action to example-sim', 'line-producer': 'Unblock the waiting lanes',
  planner: 'Split the harbour feature into parts', human: 'Decide the spawn cost', 'art-director': 'Look sheet for the harbour',
  art: 'Style sheet for the first five minutes', artist: 'Paint the dock texture', 'asset-3d': 'Model the crate prop',
  balancer: 'Balance: sweep spawnCost', 'designer-calibrator': 'Balance: tune the dock turnaround',
  composer: 'Music theme for phase 1', 'sound-designer': 'Footstep sounds on the pier', narrator: 'Story pitch for the lighthouse',
  'engine-porter': 'Port the dock rules to the engine', 'reference-scout': 'Study: references for harbour lighting',
  rnd: 'Research: tide mechanic prototype', 'fun-tester': 'Fun check of the slice', playtester: 'Playtest: first playthrough',
  'qa-playtester': 'Playtest: seeded stage-1 run', reviewer: 'Review: read the last merge',
};

async function load(dir, f) {
  try { return await import(pathToFileURL(path.join(dir, 'harness', f)).href); } catch (e) { return { loadError: e.message }; }
}

/** Puts one board line per representative task into studio/NEXT.md: { role: id }. */
function seedBoard(dir) {
  const ids = {};
  let n = 900;
  const lines = Object.entries(TASKS).map(([role, title]) => { ids[role] = `T-${(n += 1)}`; return `- [ ] **${ids[role]}** [P1] (\`${role}\`) — ${title}`; });
  const f = path.join(dir, 'studio', 'NEXT.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('## BACKLOG\n', `## BACKLOG\n${lines.join('\n')}\n`));
  return ids;
}

function check1(P, A, K, dir, report) {
  const legacy = fs.readdirSync(path.join(dir, 'studio', 'roles')).filter((f) => f.endsWith('.md') && f !== 'README.md')
    .map((f) => f.slice(0, -3)).filter((r) => !CANON.includes(r));
  const bad = legacy.filter((r) => { const x = P.roleFor?.(r); return !x || !x.deprecated || !CANON.includes(x.role) || x.packs.some((p) => !P.PACKS.includes(p)); });
  const canon = CANON.every((r) => { const x = P.roleFor?.(r); return x && x.role === r && !x.deprecated; });
  const sd = P.roleFor?.('sound-designer');
  report('W2-1: every legacy role name resolves to a canonical role and packs, marked deprecated; the five canonical names resolve to themselves; an unknown name resolves to nothing',
    Boolean(P.roleFor) && legacy.length >= 15 && !bad.length && canon && P.roleFor('no-such-role') === null && sd?.role === 'builder' && sd.packs.includes('audio'),
    J({ bad, legacy: legacy.length, sd, err: P.loadError }));
  // --role sound-designer starts a builder with the audio pack (a task in the compact arm), the legacy name kept.
  const id = Array.from({ length: 50 }, (_, i) => `T-${i + 1}`).find((t) => P.armFor?.(t) === 'compact') || 'T-1';
  let k = null; const evs = []; const warns = [];
  try { k = K.kickoffParts({ role: 'sound-designer', agent: 'sound-1', model: 'm', launched: true, task: id }); } catch (e) { k = { err: e.message }; }
  const rec = A.recordRoleStart?.({ root: dir, role: 'sound-designer', agent: 'sound-1', task: id, deps: { emit: (e) => evs.push(e), warn: (m) => warns.push(m) } });
  report('W2-1: `--role sound-designer` starts a builder session with the audio pack: its prompt names studio/roles/builder.md and packs/audio.md, keeps the legacy name in its loop, and one role.alias_used note goes to stderr and the events',
    /studio\/roles\/builder\.md/.test(k?.volatile || '') && /packs\/audio\.md/.test(k?.volatile || '') && /--role sound-designer/.test(k?.stable || '')
      && evs.length === 1 && evs[0].type === 'role.alias_used' && evs[0].meta?.role === 'builder' && warns.length === 1 && /builder.*audio/.test(warns[0]),
    J({ vol: k?.volatile?.slice(0, 300), err: k?.err, evs, warns }));
}

function check2(P, A, F, dir, report) {
  const ids = seedBoard(dir);
  const rows = [];
  for (const [role, title] of Object.entries(TASKS)) {
    const one = (arm) => {
      const f = F.buildFocus(ids[role], 'agent-x', { arm });
      const set = A.roleFilesFor({ root: dir, role, task: { id: ids[role], type: f.check.type }, arm });
      return P.controllableChars({ role: A.roleText(dir, set.reads), brief: F.renderFocus(f), task: title });
    };
    try { const b = one('legacy'); const a = one('compact'); rows.push({ role, before: b.total, after: a.total, cut: P.promptCut(b, a).cut }); } catch (e) { rows.push({ role, err: e.message }); }
  }
  const before = rows.reduce((n, r) => n + (r.before || 0), 0);
  const after = rows.reduce((n, r) => n + (r.after || 0), 0);
  const total = P.promptCut ? P.promptCut(before, after).cut : 0;
  const table = rows.map((r) => `${r.role}: ${r.before} -> ${r.after} (${r.err || r.cut})`).join('; ');
  report('W2-2: the controllable characters (role files and packs, the task brief, the task text) of one task per legacy role are cut by at least 50% in total, compact against legacy assembly',
    rows.every((r) => !r.err) && rows.length === Object.keys(TASKS).length && total >= 0.5, `total ${before} -> ${after} (${total}); ${table}`);
  const miss = CANON.map((r) => { let t = ''; try { t = fs.readFileSync(path.join(dir, 'studio', 'roles', `${r}.md`), 'utf8'); } catch {} return [r, NEVER_PHRASES.filter((p) => !t.includes(p))]; }).filter(([, m]) => m.length);
  report('W2-2: every canonical role file keeps the never-do rules (protected files, no keys or tokens, lane discipline, no --no-verify, no weakening tests)', !miss.length, J(miss));
  return rows;
}

function check3(P, A, S, dir, report) {
  const ids = Array.from({ length: 300 }, (_, i) => `T-${i + 1}`);
  const arms = ids.map((t) => P.armFor?.(t));
  const share = arms.filter((a) => a === 'legacy').length / ids.length;
  const same = ids.every((t, i) => P.armFor?.(t) === arms[i]);
  const spooled = [];
  const starts = ['T-5', 'T-6'].map((t) => A.recordRoleStart?.({ root: dir, role: 'reviewer', agent: 'rev-1', task: t, title: 'Review: x', deps: { spool: (root, kind, row) => { spooled.push({ kind, row }); return S.spool(root, kind, row); }, warn: () => {} } }));
  const file = path.join(dir, '.studio', 'stats', 'spool-prompt_arms.jsonl');
  const lines = (() => { try { return fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } })();
  report('W2-3: over 300 task ids about one in three get the legacy (shadow) assembly, the same id always the same arm, and each start spools its arm and character counts',
    share >= 0.28 && share <= 0.39 && same && spooled.length === 2 && spooled.every((s) => s.kind === 'prompt_arms' && ['compact', 'legacy'].includes(s.row.arm) && s.row.chars_role > 0 && s.row.chars_task > 0)
      && lines.length === 2 && starts.every((s, i) => s?.arm === P.armFor(['T-5', 'T-6'][i])),
    J({ share, same, spooled: spooled.map((s) => s.row), lines: lines.length }));
  const gj = path.join(dir, 'studio', 'game.json');
  const had = fs.existsSync(gj) ? fs.readFileSync(gj, 'utf8') : null;
  const withConf = (conf, fn) => { fs.writeFileSync(gj, JSON.stringify(conf)); try { return fn(); } finally { if (had === null) fs.rmSync(gj, { force: true }); else fs.writeFileSync(gj, had); } };
  const noShadow = withConf({ roles: { shadow: false } }, () => ids.map((t) => P.armFor?.(t, P.rolesConf(dir))));
  const off = withConf({ roles: { compact: false } }, () => {
    const evs = [];
    const r = A.recordRoleStart?.({ root: dir, role: 'sound-designer', task: 'T-6', deps: { emit: (e) => evs.push(e), warn: (m) => evs.push(m) } });
    return { arms: ids.map((t) => P.armFor?.(t, P.rolesConf(dir))), r, evs };
  });
  report('W2-3: roles.shadow false sends every start to the compact assembly; roles.compact false sends every start to the legacy one with no alias note',
    noShadow.every((a) => a === 'compact') && off.arms.every((a) => a === 'legacy') && off.r?.arm === 'legacy' && !off.r?.note && !off.evs.length,
    J({ noShadow: noShadow.filter((a) => a !== 'compact').length, off: { legacy: off.arms.filter((a) => a === 'legacy').length, r: off.r, evs: off.evs } }));
}

function check4(G, report) {
  const c = G.checkGameConfig || (() => ({ errors: [`no checkGameConfig: ${G.loadError}`], warnings: [] }));
  const a = c({ _patch_anything: { x: 1 }, roles: { compact: true, _comment: 'kept' }, engines: { unity: { _comment: 'nested' } } });
  const b = c({ cartridge: 'x', bogus: 1, roles: { nope: true } });
  const s = c({ bogus: 1, config: { strict: true } });
  const wave2 = ['stats', 'daemon', 'dispatcher', 'assets', 'worktreeCache', 'pipeline', 'budget', 'routing', 'roles', 'config', 'engines', 'play'];
  const w2 = c(Object.fromEntries(wave2.map((k) => [k, {}])));
  report('W2-4: a `_patch_*` key and nested `_comment` keys give no warning or error', !a.errors.length && !a.warnings.length, J(a));
  report('W2-4: an unknown key (top level, or inside a section with a known-keys list) warns once each, naming it and the next release, and is not an error',
    !b.errors.length && b.warnings.length === 2 && b.warnings.some((w) => /"bogus"/.test(w)) && b.warnings.some((w) => /"roles\.nope"/.test(w)) && b.warnings.every((w) => /next release/.test(w)), J(b));
  report('W2-4: with config.strict true an unknown key is an error', s.errors.length === 1 && /"bogus"/.test(s.errors[0]) && !s.warnings.length, J(s));
  report('W2-4: every Wave 2 key is known', !w2.errors.length && !w2.warnings.length, J(w2));
}

function fakeBoard(mr) {
  const handoffs = { 'T-1': 'x\n- Changed files since abcd1234 (0): none\n', 'T-2': '- Changed files since abcd1234 (0): none', 'T-3': '- Changed files since abcd1234 (2): a.js, b.js' };
  const calls = { closed: [], promoted: [], events: [], spooled: [] };
  const deps = {
    noReal: true,
    queue: () => ({ inProgress: [], backlog: ['T-1', 'T-2', 'T-3'].filter((id) => !calls.closed.includes(id)).map((id) => ({ id, role: 'builder', title: id })), done: [] }),
    handoff: (id) => handoffs[id] || '',
    doneCheck: (t) => (t.id === 'T-2' ? { ok: false, why: 'the done-condition failed on main' } : { ok: true, proof: '"node check.mjs" exited 0 on main at abcd1234' }),
    close: (id) => calls.closed.push(id),
    proposals: () => [{ id: 'P-1', meta: { splitOf: 'T-9', lane: 'src/game/dock/ui' } }, { id: 'P-2', meta: { splitOf: 'T-9', paths: ['studio/game.json'] } },
      { id: 'P-3', meta: { splitOf: 'T-9', lane: 'src/other' } }, { id: 'P-4', meta: { lane: 'src/game/dock/x' } }],
    promote: (id) => { calls.promoted.push(id); return { ok: true, queued: [`${id}→T-50`] }; },
    laneOf: (id) => (id === 'T-9' ? ['src/game/dock'] : []),
    globs: () => mr.globs, globRe: mr.globRe,
    emit: (e) => calls.events.push(e), spool: (kind, row) => calls.spooled.push({ kind, row }),
    unanswered: () => [{ agent: 'builder-1', task: 'T-3', ts: 'a', msg: 'which dock goes first?', ageMin: 200 },
      { agent: 'builder-2', task: null, ts: 'b', msg: 'may I spend $20 on a sound pack?', ageMin: 300 }, { agent: 'builder-3', task: null, ts: 'c', msg: 'which colour?', ageMin: 30 }],
    askId: (a) => `${a.agent}|${a.task || '-'}|${a.ts}`,
    escalated: () => ({ 'builder-1|T-3|a': 'x', 'builder-2|-|b': 'x', 'builder-3|-|c': 'x' }),
    askKind: () => 'board',
    stateFile: mr.stateFile,
  };
  return { deps, calls };
}

async function check5(D, M, dir, tmpRoot, report) {
  if (!D.authorityPass) D.authorityPass = async () => ({ error: D.loadError });
  const globs = JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'protected.json'), 'utf8')).globs;
  const { deps, calls } = fakeBoard({ globs, globRe: M.globRe, stateFile: path.join(tmpRoot, 'w2-dispatch.json') });
  const r1 = await D.authorityPass({ root: dir, now: NOW, deps });
  const r2 = await D.authorityPass({ root: dir, now: NOW + 60000, deps });
  const ev = (t) => calls.events.filter((e) => e.type === t);
  report('W2-5: a proven no-op (0 changed files, its done-condition passes) is closed with one event and a job record (noop, 0 files); an unproven one is not',
    J(r1.noop?.map((x) => x.task)) === '["T-1"]' && J(calls.closed) === '["T-1"]' && ev('task.closed.noop').length === 1
      && calls.spooled.length === 1 && calls.spooled[0].kind === 'job_records' && calls.spooled[0].row.verified_outcome === 'noop' && calls.spooled[0].row.files_changed === 0,
    J({ r1, closed: calls.closed, spooled: calls.spooled }));
  report('W2-5: a folder-split proposal inside its parent\'s lane is accepted; one touching a protected file is left for the owner; one outside the lane or with no parent is left',
    calls.promoted[0] === 'P-1' && r1.splits?.accepted.map((x) => x.id).join() === 'P-1' && r1.splits.owner.map((x) => x.id).join() === 'P-2' && ev('proposal.left_for_owner').length === 1,
    J({ splits: r1.splits, promoted: calls.promoted }));
  report('W2-5: a timed-out Producer ask is requeued once (not on the next pass), and an owner-only (spending) ask is never touched',
    J(r1.requeued?.map((x) => x.id)) === '["builder-1|T-3|a"]' && !r2.requeued?.length && ev('ask.requeued').length === 1
      && ev('agent.ask').length === 1 && ev('agent.ask')[0].meta?.ask && /200 min/.test(ev('agent.ask')[0].msg) && !calls.events.some((e) => /spend/.test(e.msg || '')),
    J({ r1: r1.requeued, r2: r2.requeued }));
  const gj = path.join(dir, 'studio', 'game.json');
  const had = fs.existsSync(gj) ? fs.readFileSync(gj, 'utf8') : null;
  fs.writeFileSync(gj, JSON.stringify({ dispatcher: { authority: false } }));
  const fresh = fakeBoard({ globs, globRe: M.globRe, stateFile: path.join(tmpRoot, 'w2-dispatch-off.json') });
  const off = await D.authorityPass({ root: dir, now: NOW, deps: fresh.deps });
  if (had === null) fs.rmSync(gj, { force: true }); else fs.writeFileSync(gj, had);
  const dry = await D.authorityPass({ root: dir, now: NOW, act: false });
  report('W2-5: dispatcher.authority false does nothing; a dry pass over the real board runs without an error',
    off.on === false && !fresh.calls.closed.length && !fresh.calls.events.length && dry.on === true && !dry.error, J({ off, dry }));
}

export async function selftest({ dir, report, tmpRoot }) {
  fs.mkdirSync(tmpRoot, { recursive: true });
  const P = await load(dir, 'role-packs.mjs');
  const A = await load(dir, 'role-assembly.mjs');
  const K = await load(dir, 'kickoff.mjs');
  const F = await load(dir, 'focus.mjs');
  const S = await load(dir, 'stats/spool.mjs');
  const G = await load(dir, 'game-config-check.mjs');
  const D = await load(dir, 'dispatcher-authority.mjs');
  const M = await load(dir, 'merge-lane.mjs');
  const safe = async (name, fn) => { try { await fn(); } catch (e) { report(`${name}: ran without an error`, false, e.stack || e.message); } };
  await safe('W2-1', () => check1(P, A, K, dir, report));
  await safe('W2-2', () => check2(P, A, F, dir, report));
  await safe('W2-3', () => check3(P, A, S, dir, report));
  await safe('W2-4', () => check4(G, report));
  await safe('W2-5', () => check5(D, M, dir, tmpRoot, report));
}
