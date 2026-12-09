/**
 * harness/playthrough-checks.mjs — the playthrough checks that need no model, run by the harness after every step.
 * Pictures reuse the asset review's measures (harness/asset-review.mjs: black, white, blank, magenta) and the visual
 * proof's frame difference (harness/visual-proof.mjs imageDiff: no change after an input). UI reads the `ui` answer,
 * physics and flow the state dump, the coupled check a paid action with no effect. A check whose field is missing is
 * skipped and named in `skipped`. Each finding carries { kind, check, object, title, detail, sev, next }; one per
 * check and object per run (the track's `seen`).
 */
import fs from 'node:fs';
import { decodePng } from './png.mjs';
import { measurePreview, previewFindings, REVIEW_DEFAULTS } from './asset-review.mjs';
import { imageDiff } from './visual-proof.mjs';
import { INPUTS } from './playthrough-wire.mjs';
import { nameGlobRe } from './helpers.mjs';

const SEV = {
  'frame-black': 'P1', 'frame-white': 'P1', 'frame-blank': 'P1', 'frame-magenta': 'P1', 'no-change': 'P2', 'ui-overlap': 'P2',
  'ui-cut': 'P2', 'ui-image-missing': 'P1', 'ui-expected-absent': 'P1', 'not-finite': 'P0', 'under-floor': 'P1',
  'out-of-world': 'P1', 'in-blocked': 'P1', 'over-speed': 'P1', stuck: 'P2', overlap: 'P2', stall: 'P1', popup: 'P1',
  'fps-low': 'P2', milestone: 'P1', 'paid-no-effect': 'P1', effect: 'P1', parity: 'P1',
};
const KIND = {
  'frame-black': 'visual', 'frame-white': 'visual', 'frame-blank': 'visual', 'frame-magenta': 'visual', 'no-change': 'ui',
  'ui-overlap': 'ui', 'ui-cut': 'ui', 'ui-image-missing': 'missing', 'ui-expected-absent': 'ui', 'not-finite': 'physics',
  'under-floor': 'physics', 'out-of-world': 'physics', 'in-blocked': 'physics', 'over-speed': 'physics', stuck: 'physics',
  overlap: 'physics', stall: 'blocker', popup: 'blocker', 'fps-low': 'visual', milestone: 'blocker', 'paid-no-effect': 'blocker',
  effect: 'blocker', parity: 'blocker',
};

/** One finding record for a check (severity from the studio's `sev`, else the table). */
export const findingOf = (cfg, check, object, title, detail = '') => ({ kind: KIND[check], check, object: String(object), title, detail,
  sev: cfg.sev?.[check] || SEV[check], next: 'fix' });
const readPng = (f) => { try { return f && fs.existsSync(f) ? decodePng(fs.readFileSync(f)) : null; } catch { return null; } };
const cmdText = (s) => {
  const a = s.args || {};
  return `${s.cmd}${a.name || a.text ? ` ${a.name || a.text}` : a.x !== undefined ? ` ${a.x},${a.y}` : ''}`;
};

/** The picture checks on one shot, and the frame difference to the step before when this step was an input. */
export function pictureChecks(cfg, prev, cur) {
  const out = [];
  const img = readPng(cur.shotPath);
  if (!img) return { out, skipped: ['picture'] };
  for (const f of previewFindings(measurePreview(img), REVIEW_DEFAULTS, { view: 'game' })) {
    const check = { 'preview-black': 'frame-black', 'preview-white': 'frame-white', 'preview-blank': 'frame-blank',
      'preview-magenta': 'frame-magenta' }[f.check];
    if (check) out.push(findingOf(cfg, check, 'frame', `${check.replace('frame-', '')} frame after ${cmdText(cur.step)}`, f.why));
  }
  const before = INPUTS.includes(cur.step.cmd) ? readPng(prev?.shotPath) : null;
  if (before && before.width === img.width && before.height === img.height && imageDiff(before, img) < cfg.minPixelChange) {
    const what = cur.step.args?.name || cur.step.args?.text || cmdText(cur.step);
    out.push(findingOf(cfg, 'no-change', what, `no pixel change after ${cmdText(cur.step)}`,
      `the frame did not change (under ${cfg.minPixelChange} mean change)`));
  }
  return { out, skipped: [] };
}

const area = (r) => Math.max(0, r[2]) * Math.max(0, r[3]);
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3],
  b[1] + b[3]) - Math.max(a[1], b[1]));

/** The UI checks on one `ui` answer: overlap, cut by the edge, a menu entry with no picture, an expected button absent. */
export function uiChecks(cfg, ui, { expect = '' } = {}) {
  if (!ui || !Array.isArray(ui.buttons)) return { out: [], skipped: ['ui'] };
  const out = [];
  const bs = ui.buttons.filter((b) => Array.isArray(b.rect) && b.rect.length === 4);
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const share = inter(bs[i].rect, bs[j].rect) / Math.max(1, Math.min(area(bs[i].rect), area(bs[j].rect)));
      if (share > cfg.overlapShare) out.push(findingOf(cfg, 'ui-overlap', `${bs[i].name}+${bs[j].name}`,
        `${bs[i].name} overlaps ${bs[j].name}`, `${Math.round(share * 100)}% of the smaller`));
    }
  }
  const W = ui.screen?.w; const H = ui.screen?.h;
  for (const b of bs) {
    if (W && H && (b.rect[0] < 0 || b.rect[1] < 0 || b.rect[0] + b.rect[2] > W
      || b.rect[1] + b.rect[3] > H)) out.push(findingOf(cfg, 'ui-cut', b.name, `${b.name} cut by the screen edge`,
        `rect ${b.rect.join(',')} on a ${W}x${H} screen`));
  }
  for (const b of ui.buttons) if (b.image === 'missing') out.push(findingOf(cfg, 'ui-image-missing', b.name,
    `menu entry ${b.name} has no picture`, `"${b.text || b.name}" shows image: missing`));
  for (const want of String(expect).match(/\b(?:button|press)\s+["']?([\w-]+)/gi) || []) {
    const name = want.replace(/^(button|press)\s+["']?/i, '');
    if (!ui.buttons.some((b) => b.name === name
      || b.text === name)) out.push(findingOf(cfg, 'ui-expected-absent', name, `expected button ${name} is absent`, `expected: ${expect}`));
  }
  return { out, skipped: [] };
}

const finite3 = (p) => Array.isArray(p) && p.length >= 2 && p.every((v) => Number.isFinite(v));
const inBox = (p, b) => p.every((v, i) => b.min[i] === undefined || (v >= b.min[i] && v <= b.max[i]));

/** One entity's physics checks against the world's floor, bounds, blocked boxes and speed cap. */
function entityChecks(cfg, e, out) {
  const w = cfg.world || {};
  if (e.pos !== undefined
    && !finite3(e.pos)) return out.push(findingOf(cfg, 'not-finite', e.id, `${e.id} position is not finite`, JSON.stringify(e.pos)));
  if (e.bounds?.finite === false) out.push(findingOf(cfg, 'not-finite', e.id, `${e.id} bounds are not finite`, 'bounds.finite is false'));
  if (!finite3(e.pos || [])) return null;
  if (Number.isFinite(w.floor)
    && e.pos[1] < w.floor) out.push(findingOf(cfg, 'under-floor', e.id, `${e.id} under the floor`, `y ${e.pos[1]} under ${w.floor}`));
  if (Array.isArray(w.min) && Array.isArray(w.max)
    && !inBox(e.pos, w)) out.push(findingOf(cfg, 'out-of-world', e.id, `${e.id} outside the world bounds`, `at ${e.pos.join(',')}`));
  for (const b of Array.isArray(w.blocked) ? w.blocked : []) {
    if (Array.isArray(b?.min) && Array.isArray(b?.max)
      && inBox(e.pos, b)) out.push(findingOf(cfg, 'in-blocked', `${e.id}@${b.name}`, `${e.id} inside blocked ${b.name}`,
        `at ${e.pos.join(',')}`));
  }
  if (cfg.speedCap > 0 && Array.isArray(e.vel)
    && Math.hypot(...e.vel) > cfg.speedCap) out.push(findingOf(cfg, 'over-speed', e.id, `${e.id} moves faster than the cap`,
      `speed ${Math.hypot(...e.vel).toFixed(2)} over ${cfg.speedCap}`));
  return null;
}

/** The physics checks on one dump; the track keeps where each moving entity last moved. */
export function physicsChecks(cfg, dump, track) {
  if (!dump || !Array.isArray(dump.entities)) return { out: [], skipped: ['physics'] };
  const out = [];
  track.moved = track.moved || {};
  for (const e of dump.entities) {
    entityChecks(cfg, e, out);
    if (!finite3(e.pos || [])) continue;
    const last = track.moved[e.id];
    const still = Number.isFinite(e.moved) ? e.moved === 0 && Boolean(last) : last
      && last.pos.every((v, i) => Math.abs(v - e.pos[i]) < 1e-6);
    if (!last || !still || e.state !== 'moving') track.moved[e.id] = { pos: e.pos, tick: dump.tick };
    const forTicks = Number.isFinite(e.stuckFor) ? e.stuckFor : still && e.state === 'moving' ? dump.tick - last.tick : 0;
    if (cfg.stuckTicks > 0
      && forTicks > cfg.stuckTicks) out.push(findingOf(cfg, 'stuck', e.id, `${e.id} stuck while its state says moving`,
        `${forTicks} ticks`));
  }
  for (const [a, b] of Array.isArray(dump.overlaps) ? dump.overlaps : []) out.push(findingOf(cfg, 'overlap', `${a}+${b}`,
    `${a} and ${b} overlap`, 'listed in the dump'));
  return { out, skipped: [] };
}

/** The flow checks: a wait the clock did not move over, a popup holding too long, fps under the floor, milestones. */
export function flowChecks(cfg, prev, cur, track) {
  const out = [];
  const d = cur.dump; const p = prev?.dump;
  if (cur.step.cmd === 'wait' && d && p && !d.pausedBy
    && Number(d.tick) <= Number(p.tick)) out.push(findingOf(cfg, 'stall', 'clock', 'the clock did not advance over a wait',
      `tick ${p.tick} -> ${d.tick}`));
  if (d && d.pausedBy) {
    track.paused = track.paused?.name === d.pausedBy ? { ...track.paused, steps: track.paused.steps + 1 } : { name: d.pausedBy, steps: 1 };
    track.popups = [...new Set([...(track.popups || []), d.pausedBy])];
    if (track.paused.steps > cfg.pausedMaxSteps) out.push(findingOf(cfg, 'popup', d.pausedBy, `popup ${d.pausedBy} held the game`,
      `${track.paused.steps} steps (limit ${cfg.pausedMaxSteps})`));
  } else if (d) track.paused = null;
  if (d && cfg.fpsFloor > 0 && Number.isFinite(d.fps) && d.fps > 0
    && d.fps < cfg.fpsFloor) out.push(findingOf(cfg, 'fps-low', 'fps', 'fps under the floor', `fps ${d.fps} under ${cfg.fpsFloor}`));
  const skipped = d ? [] : ['flow'];
  if (d && d.milestones) out.push(...milestoneChecks(cfg, cur, track));
  else if (cfg.milestones.length) skipped.push('milestones');
  return { out, skipped };
}

function milestoneChecks(cfg, cur, track) {
  const out = [];
  track.milestones = track.milestones || {};
  const d = cur.dump;
  for (const m of cfg.milestones) {
    if (!m?.name || track.milestones[m.name]) continue;
    if (d.milestones[m.name] === true) { track.milestones[m.name] = { step: cur.n, tick: d.tick, clock: d.clock ?? null,
      at: new Date().toISOString() }; continue; }
    const over = (Number.isFinite(m.budget?.ticks) && d.tick > m.budget.ticks) || (Number.isFinite(m.budget?.seconds)
      && Number(d.clock) > m.budget.seconds);
    if (over) out.push(findingOf(cfg, 'milestone', m.name, `milestone ${m.name} not reached inside its budget`,
      `budget ${JSON.stringify(m.budget)}, now tick ${d.tick}`));
  }
  return out;
}

const moneyOf = (d) => (Number.isFinite(d?.counters?.money) ? d.counters.money : Number.isFinite(d?.money) ? d.money : null);
const sameObj = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});

/** The coupled check and the studio's `effects` rules: an input's effect on the counters, entities and milestones. */
export function effectChecks(cfg, prev, cur) {
  const a = prev?.dump; const b = cur.dump;
  if (!INPUTS.includes(cur.step.cmd)) return { out: [], skipped: [] };
  if (!a || !b) return { out: [], skipped: ['effects'] };
  const out = [];
  const m0 = moneyOf(a); const m1 = moneyOf(b);
  const others = (d) => Object.fromEntries(Object.entries(d.counters || {}).filter(([k]) => k !== 'money'));
  if (m0 !== null && m1 !== null && m1 < m0 && sameObj(others(a), others(b)) && (a.entities || []).length === (b.entities || []).length
    && sameObj(a.milestones, b.milestones)) {
    out.push(findingOf(cfg, 'paid-no-effect', cmdText(cur.step), `paid action ${cmdText(cur.step)} had no effect`,
      `money ${m0} -> ${m1}; nothing else changed`));
  }
  const name = String(cur.step.args?.name || cur.step.args?.text || '');
  for (const r of cfg.effects) {
    const pat = r?.after?.[cur.step.cmd];
    if (!pat || !name || !nameGlobRe(pat).test(name) || !r.expect?.counter) continue;
    const c = r.expect.counter; const v0 = Number(a.counters?.[c]); const v1 = Number(b.counters?.[c]);
    const want = r.expect.change || 'any';
    const ok = Number.isFinite(v0) && Number.isFinite(v1) && (want === 'up' ? v1 > v0 : want === 'down' ? v1 < v0 : v1 !== v0);
    if (!ok) out.push(findingOf(cfg, 'effect', `${name}:${c}`, `${cmdText(cur.step)} did not change ${c}`,
      `expected ${want}; ${c} ${a.counters?.[c]} -> ${b.counters?.[c]}`));
  }
  return { out, skipped: [] };
}

/** Every check for one step: { findings (new ones only), skipped }. */
export function runChecks(cfg, prev, cur, track) {
  track.seen = track.seen || {};
  const parts = [pictureChecks(cfg, prev, cur), uiChecks(cfg, cur.ui, { expect: cur.step.expect }), physicsChecks(cfg, cur.dump, track),
    flowChecks(cfg, prev, cur, track), effectChecks(cfg, prev, cur)];
  const findings = [];
  for (const f of parts.flatMap((p) => p.out)) {
    const key = `${f.check}:${f.object}`;
    if (track.seen[key]) continue;
    track.seen[key] = cur.n;
    findings.push(f);
  }
  return { findings, skipped: [...new Set(parts.flatMap((p) => p.skipped))] };
}
