/**
 * harness/direction-look.mjs — the colours and the light of a direction (harness/direction.mjs): a setting gives each role of a
 * picture a colour,
 * the art style grades them, and what acts (hero, foes, rewards) is moved away from the scenery until it is seen.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './fsafe.mjs';
import { distance } from './style-dna.mjs';

export const MEANS = readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), 'directions.json'));

const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const hexOf = (c) =>
  `#${c
    .map((v) =>
      Math.round(clamp(v) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
const mix = (a, b, t) => hexOf(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
/** 0.8: a fifth of the way to black. 1.2: a fifth of the way to white. */
const shade = (hex, f) => (f <= 1 ? mix('#000000', hex, f) : mix(hex, '#ffffff', f - 1));
function saturated(hex, f) {
  const c = rgb(hex);
  const grey = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  return hexOf(c.map((v) => grey + (v - grey) * f));
}
const ACTORS = ['hero', 'foe', 'reward', 'danger', 'glow'];
const BEHIND = ['far', 'near', 'earth', 'growth', 'water'];
const SEEN = 0.17;

function graded(hex, g = {}) {
  let c = saturated(hex, g.saturation ?? 1);
  if (g.light) c = shade(c, g.light);
  if (g.tint) c = mix(c, g.tint[0], g.tint[1]);
  if (g.steps) c = hexOf(rgb(c).map((v) => Math.round(v * g.steps) / g.steps));
  return c;
}
/** An actor that would drown in the scenery is made lighter or darker until it is seen. */
function seen(hex, behind) {
  const room = (c) => Math.min(...behind.map((b) => distance(c, b)));
  if (room(hex) >= SEEN) return hex;
  const tries = [1.15, 1.3, 1.45, 1.6, 0.85, 0.7, 0.55, 0.4].map((f) => shade(hex, f));
  return tries.find((c) => room(c) >= SEEN) || tries.sort((a, b) => room(b) - room(a))[0];
}

/** The colours of a direction by their role: the setting's, graded by the art style. */
export function rolesOf(d) {
  const grade = MEANS.arts[d.art].grade;
  const own = MEANS.settings[d.setting].colours;
  const out = {};
  for (const [role, hex] of Object.entries(own))
    out[role] = role === 'panel' ? hex : graded(hex, ACTORS.includes(role) ? grade.actors : grade.scenery);
  const behind = BEHIND.map((r) => out[r]);
  for (const role of ACTORS) out[role] = seen(out[role], role === 'foe' ? [...behind, out.hero] : behind);
  return out;
}

/** The light that comes from everywhere is never so dark that a hero in the shade is not seen. */
const ENOUGH = 0.4;
function bright(hex) {
  const [r, g, b] = rgb(hex);
  const now = 0.299 * r + 0.587 * g + 0.114 * b;
  return now >= ENOUGH ? hex : mix(hex, '#ffffff', (ENOUGH - now) / (1 - now));
}

/** The kit's StudioStyle.json in this direction's colours and light. */
export function styleOf(d, kit, usual) {
  const roles = rolesOf(d);
  const grade = MEANS.arts[d.art].grade;
  const colours = { ...usual.colours };
  for (const [name, rule] of Object.entries(kit.colours)) {
    const [role, f] = rule.split(':');
    colours[name] = f ? shade(roles[role], Number(f)) : roles[role];
  }
  for (const name of ['skyLight', 'sideLight']) if (colours[name]) colours[name] = bright(colours[name]);
  const round = (v) => Math.round(v * 100) / 100;
  return {
    ...usual,
    colours,
    sunStrength: round((usual.sunStrength ?? 1.3) * (grade.sun ?? 1)),
    shadow: grade.shadow ?? usual.shadow,
    bloom: grade.bloom ?? usual.bloom ?? 0,
    contrast: grade.contrast ?? usual.contrast ?? 0,
    saturation: grade.saturation ?? usual.saturation ?? 0,
  };
}
