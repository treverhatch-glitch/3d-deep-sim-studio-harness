#!/usr/bin/env node
/**
 * harness/direction.mjs — what the person who directs the game said, as one typed file (studio/direction.json): chips (genre, camera, feel,
 * art, setting) and one sentence. No model reads it: it moves numbers and colours of a genre kit, so the first game stands in a minute
 * and the same direction is the same game. It feeds the kit (tuning, style, title, seed), the Style DNA (and with it every asset
 * prompt) and the takes. Four stages follow each other, each opened by a person's yes; a paid generator waits for the stage it is part of.
 *   node harness/direction.mjs shape "<one sentence>" [--genre g] [--camera c] [--feel f] [--art a] [--setting s] [--name n]   show it
 *   node harness/direction.mjs write "<one sentence>" … --by <you>       keep it in studio/direction.json (the stages start again)
 *   node harness/direction.mjs approve <concept|look|sound|playable> --by <you>      |  status
 * What a chip means: harness/directions.json; which numbers and colours of a kit it moves: the kit's kit.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { MEANS, rolesOf, styleOf } from './direction-look.mjs';
import { projectEngines, projectOf } from './engines/project.mjs';
import { emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagOf, isObj, sha256Hex } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';
import { personRefusal } from './person.mjs';
import { readStyleDna } from './style-dna.mjs';

export { rolesOf };
export const DIRECTION_REL = 'studio/direction.json';
const DNA_REL = 'studio/style-dna.json';
const SENTENCE_MAX = 300;
const LISTS = { camera: 'cameras', feel: 'feels', art: 'arts', setting: 'settings' };
const USUAL = { genre: 'collector', camera: 'middle', feel: 'balanced', art: 'storybook', setting: 'forest' };
/** Words that name nothing, for a title made of the sentence. */
const SMALL = new Set(
  (
    'a an and the of in on at to for with where who that which is are be from into over by as it its you your i my game about make made ' +
    'must can has have through while against very some small big'
  ).split(' '),
);
/** The kits of every engine: choosing a kind of game chooses the engine it is made in. */
export const kitsHere = () => Object.values(projectEngines()).flatMap((p) => p.kits.list());
export const kitFor = (d) => kitsHere().find((k) => k.id === d.genre);

/** The chips a person can choose from: { genre: [{ id, label, about }], camera, feel, art, setting }. */
export function chips() {
  const of = (list) => Object.entries(MEANS[list]).map(([id, v]) => ({ id, label: v.label }));
  return {
    genre: kitsHere().map((k) => ({ id: k.id, label: k.title, about: k.about, win: k.win, controls: k.controls, picture: k.picture })),
    ...Object.fromEntries(Object.entries(LISTS).map(([chip, list]) => [chip, of(list)])),
  };
}

const wordsOf = (text) =>
  String(text)
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter(Boolean);
/** Is this word the key, or a common form of it: farm, farms, farming? */
const means = (word, key) => word.startsWith(key) && /^(?:s|es|ed|ing|y)?$/.test(word.slice(key.length));
/** The choice whose words the sentence uses most, or ''. */
function heard(words, choices) {
  const score = ([, keys]) => keys.reduce((n, k) => n + (words.some((w) => means(w, k)) ? 1 : 0), 0);
  const best = choices.map((c) => [c[0], score(c)]).sort((a, b) => b[1] - a[1])[0];
  return best?.[1] ? best[0] : '';
}

/** A direction from chips and a sentence. A chip nobody chose is taken from the sentence, else the usual one; `heard` says which were. */
export function shape({ sentence = '', name = '', ...chosen } = {}) {
  const said = String(sentence).replace(/\s+/g, ' ').trim();
  const words = wordsOf(said);
  const all = chips();
  const lists = { genre: kitsHere().map((k) => [k.id, k.keys || []]) };
  for (const [chip, list] of Object.entries(LISTS)) lists[chip] = Object.entries(MEANS[list]).map(([id, v]) => [id, v.keys]);
  const d = { schema: 1, name: '', title: '', sentence: said, seed: 0, heard: [] };
  for (const chip of Object.keys(USUAL)) {
    if (chosen[chip]) d[chip] = chosen[chip];
    else {
      d[chip] = heard(words, lists[chip]);
      if (d[chip]) d.heard.push(chip);
      else d[chip] = USUAL[chip];
    }
  }
  const strong = words.filter((w) => !SMALL.has(w) && w.length > 2);
  const own = strong.length ? strong.slice(0, 2) : [d.setting, d.genre];
  d.name =
    String(name || own.join('-'))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+|-+$/g, '')
      .slice(0, 40) || 'new-game';
  d.title = String(name || own.join(' '))
    .replace(/[-_]+/g, ' ')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
  d.seed = parseInt(sha256Hex(`${said}|${d.genre}|${d.setting}`).slice(0, 7), 16) % 1000000;
  // What the owner asked for and nobody will build: said now, not found out after the game is made.
  const known = Object.values(lists).flatMap((list) => list.flatMap(([, keys]) => keys));
  const unheard = [...new Set(strong)].filter((w) => !known.some((k) => means(w, k)));
  return { direction: d, problems: problemsOf(d, all), unheard };
}

export function problemsOf(d, all = chips()) {
  if (!isObj(d)) return ['the direction is not an object'];
  const out = [];
  if (!d.sentence) out.push('say in one sentence what the game is about');
  if (String(d.sentence).length > SENTENCE_MAX) out.push(`the sentence is longer than ${SENTENCE_MAX} letters`);
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(String(d.name))) out.push('the name is 2 to 41 small letters, digits and dashes');
  if (!Number.isInteger(d.seed) || d.seed < 0) out.push('the seed is a whole number from 0');
  for (const chip of Object.keys(USUAL))
    if (!all[chip].some((c) => c.id === d[chip])) out.push(`${chip} "${d[chip]}" is not one of ${all[chip].map((c) => c.id).join(', ')}`);
  return out;
}

// ---------- numbers and words ----------

/** The numbers this direction moves: { "sim.RunSpeed": 40, "camera.distance": 6.2 }. */
export function tuningOf(d, kit) {
  const rules = { ...kit.settings?.[d.setting], ...kit.feels?.[d.feel] };
  const out = Object.fromEntries(Object.entries(rules).map(([k, v]) => [`sim.${k}`, v]));
  const far = MEANS.cameras[d.camera].distance;
  if (far !== 1) out[kit.camera.knob] = Math.round(kit.camera.at * far * 2) / 2;
  return out;
}

/** The Style DNA of a direction: what every generator is told (harness/style-dna.mjs). */
export function dnaOf(d, kit) {
  const roles = rolesOf(d);
  const [art, setting, feel] = [MEANS.arts[d.art], MEANS.settings[d.setting], MEANS.feels[d.feel]];
  const use = {
    earth: 'ground',
    growth: 'what grows on it',
    rock: 'rock and walls',
    wood: 'wood',
    far: 'the distance',
    hero: 'the hero',
    foe: 'foes',
    reward: 'things to collect',
    danger: 'things that hurt',
    glow: 'magic and lights',
  };
  return {
    schema: 1,
    _from: 'direction',
    words: [d.sentence, ...art.words, ...setting.words, ...feel.words],
    avoid: ['photoreal', 'text in the picture', 'logos', 'known characters'],
    palette: Object.entries(use).map(([token, what]) => ({ token, hex: roles[token], use: what })),
    materials: [],
    references: [],
    scale: { unit: 'metre', character: 1.7, door: 2.4, texelsPerMetre: 256 },
    light: { keyKelvin: 5600, keyIntensity: [0.8, 1.8], ambient: roles.far, fog: kit.dimension === '3d' },
    camera: { projection: kit.dimension === '3d' ? 'perspective' : 'orthographic', ...(kit.dimension === '3d' ? { fov: 46 } : {}) },
    music: {
      bpm: d.feel === 'frantic' ? [130, 160] : d.feel === 'floaty' ? [70, 95] : [95, 130],
      mood: [feel.label, setting.label].join(', ').toLowerCase(),
    },
  };
}

/** One paragraph for a session that works on this game, or ''. */
export function saidTo(root = mainRoot()) {
  const d = readJson(path.join(root, DIRECTION_REL));
  const kit = d && kitFor(d);
  if (!kit) return '';
  const chips = `${kit.title.toLowerCase()}; feel ${d.feel}; look ${d.art}; set in: ${MEANS.settings[d.setting].label.toLowerCase()}`;
  return `The game: ${d.sentence} (${chips}). It is won when you ${kit.win}. Keep to that.`;
}

// ---------- the game ----------

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const PLAYED = '1,2,3,4,5,6,7,8';
const EASINGS = 6;

/**
 * Puts a direction into a new project of its kit: colours, numbers, title and seed. The policy that wins plays eight seeds with these
 * numbers; while it loses one, the kit's "easier" numbers move a step. play: harness/sim-gates.mjs play, or null without .NET.
 * { tuning, eased, notes }
 */
export function applyDirection(dir, d, { play = null } = {}) {
  const kit = kitFor(d);
  const { identity } = projectOf(kit.engine).kits;
  const tuning = tuningOf(d, kit);
  const keep = () => identity(dir, { tuning });
  const notes = identity(dir, { title: d.title, seed: d.seed, tuning, style: (now) => styleOf(d, kit, now) }) || [];
  let eased = 0;
  for (; play; eased += 1) {
    const r = play(dir, { seeds: `${PLAYED},${d.seed}` });
    if (r.error) throw new Error(`the directed game could not be played: ${r.error}`);
    const lost = r.games.filter((g) => g.outcome !== 'won' || g.findings.length);
    if (!lost.length) break;
    if (eased === EASINGS)
      throw new Error(`the directed game cannot be won on ${lost.length} of ${r.games.length} seeds, even made easier`);
    for (const [k, e] of Object.entries(kit.easier)) tuning[`sim.${k}`] = clamp((tuning[`sim.${k}`] ?? e.from) + e.step, ...e.range);
    keep();
  }
  if (eased) notes.push(`made easier ${eased} time(s), so that every seed played can be won`);
  return { tuning, eased, notes };
}

/** The Style DNA of the studio follows the direction, unless a person wrote one. */
export function writeDna(root, d) {
  const file = path.join(root, DNA_REL);
  const now = readJson(file);
  if (now && now._from !== 'direction') return false;
  writeJson(file, dnaOf(d, kitFor(d)));
  return true;
}

// ---------- the four stages ----------

export const STAGES = Object.freeze([
  { id: 'concept', label: 'Concept', asks: 'Is this the game to make?', opens: 'the first playable, takes, and paid concept pictures' },
  { id: 'look', label: 'Look', asks: 'Does it look right?', opens: 'paid models and sprites, and paid sounds' },
  { id: 'sound', label: 'Sound', asks: 'Does it sound right?', opens: 'paid music' },
  { id: 'playable', label: 'Playable', asks: 'Is it worth building on?', opens: 'the crew: sessions that build by themselves' },
]);
/** What must have been said yes to before money goes into something. */
const NEEDS = {
  image: 'concept',
  mesh: 'look',
  sprite: 'look',
  texture: 'look',
  voice: 'look',
  sfx: 'look',
  audio: 'look',
  music: 'sound',
  take: 'concept',
  crew: 'playable',
};

const chipsHash = (d) => sha256Hex(JSON.stringify([d.sentence, ...Object.keys(USUAL).map((c) => d[c]), d.seed])).slice(0, 16);
function stageHash(root, d, id) {
  const text = (f) => {
    try {
      return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    } catch {
      return '';
    }
  };
  if (id === 'look') return sha256Hex(chipsHash(d) + text(path.join(root, DNA_REL))).slice(0, 16);
  return chipsHash(d);
}

/** Every stage with its state: done, now (it waits for a yes) or later. A changed direction takes every yes back. */
export function stagesOf(root = mainRoot(), d = readJson(path.join(root, DIRECTION_REL))) {
  if (!d) return [];
  let open = true;
  return STAGES.map((s) => {
    const yes = d.approved?.[s.id];
    const done = open && Boolean(yes) && yes.of === stageHash(root, d, s.id);
    const state = done ? 'done' : open ? 'now' : 'later';
    if (!done) open = false;
    return { ...s, state, by: done ? yes.by : '', at: done ? yes.at : '', stale: Boolean(yes) && !done };
  });
}

export function approveStage(id, by, { root = mainRoot(), env = process.env } = {}) {
  const no = (message) => ({ ok: false, message });
  const why = personRefusal(by, env);
  if (why) return no(why);
  const file = path.join(root, DIRECTION_REL);
  const d = readJson(file);
  if (!d) return no('there is no direction yet: say what the game is first');
  const stage = stagesOf(root, d).find((s) => s.id === id);
  if (!stage) return no(`the stages are ${STAGES.map((s) => s.id).join(', ')}`);
  if (stage.state === 'done') return { ok: true, message: `${stage.label} has your yes already.` };
  if (stage.state === 'later') return no(`${stage.label} comes after ${stagesOf(root, d).find((s) => s.state === 'now').label}`);
  if (id !== 'concept' && !d.made) return no('the game is not made yet');
  d.approved = { ...d.approved, [id]: { by, at: new Date().toISOString(), of: stageHash(root, d, id) } };
  writeJson(file, d);
  emitEvent({ type: 'direction.approved', agent: by, msg: `${by} said yes to the ${stage.label.toLowerCase()} of ${d.title}` });
  return { ok: true, message: `${stage.label}: yes. That opens ${stage.opens}.` };
}

/** '' or why money may not go into this kind of thing yet. A studio with no direction has no stages. */
export function stageRefusal(kind, root = mainRoot()) {
  const need = NEEDS[kind];
  const stages = stagesOf(root);
  const stage = stages.find((s) => s.id === need);
  if (!stage || stage.state === 'done') return '';
  return (
    `the ${stage.label} stage has no yes yet, and paid ${kind} waits for it ` +
    `(Director Console, New; or node harness/direction.mjs approve ${need} --by <you>)`
  );
}

/** Why the directed game cannot be made now, or ''. */
export function directedRefusal(root, d) {
  if (!d) return `there is no ${DIRECTION_REL}: say what the game is first (Director Console, New)`;
  const problems = problemsOf(d);
  if (problems.length) return `${DIRECTION_REL}: ${problems.join('; ')}`;
  return stagesOf(root, d)[0].state === 'done' ? '' : 'the Concept stage has no yes yet';
}
export function markMade(root) {
  const file = path.join(root, DIRECTION_REL);
  writeJson(file, { ...readJson(file), made: new Date().toISOString() });
}

/** Keeps a direction as the studio's; every stage starts again when what it says changed. */
export function keepDirection(d, { root = mainRoot(), by = '' } = {}) {
  const problems = problemsOf(d);
  if (problems.length) return { ok: false, message: problems.join('; ') };
  const file = path.join(root, DIRECTION_REL);
  const before = readJson(file);
  const same = before && chipsHash(before) === chipsHash(d);
  writeJson(file, { ...d, by, at: new Date().toISOString(), ...(same ? { approved: before.approved, made: before.made } : {}) });
  writeDna(root, d);
  return { ok: true, message: `${d.title}: kept.` };
}

function main() {
  const [cmd, said] = process.argv.slice(2);
  const flag = flagOf(process.argv);
  const chosen = Object.fromEntries(['genre', 'camera', 'feel', 'art', 'setting', 'name'].map((k) => [k, flag(k) || '']));
  const end = (r) => {
    console[r.ok ? 'log' : 'error'](`[direction] ${r.message}`);
    process.exitCode = r.ok ? 0 : 1;
  };
  if (cmd === 'status') {
    for (const s of stagesOf())
      console.log(`${s.state.padEnd(6)} ${s.label.padEnd(9)} ${s.state === 'done' ? `yes from ${s.by}` : s.asks}`);
    const dna = readStyleDna(mainRoot());
    if (!dna.ok) end({ ok: false, message: dna.problems.join('; ') });
    return;
  }
  if (cmd === 'approve') {
    end(approveStage(said, flag('by') || ''));
    return;
  }
  if (!['shape', 'write'].includes(cmd) || !said) {
    console.error('Usage: node harness/direction.mjs shape|write "<one sentence>" | approve <stage> --by <you> | status');
    process.exitCode = 2;
    return;
  }
  const { direction, problems } = shape({ sentence: said, ...chosen });
  if (cmd === 'shape') {
    console.log(JSON.stringify(direction, null, 2));
    if (problems.length) end({ ok: false, message: problems.join('; ') });
    return;
  }
  const why = personRefusal(flag('by') || '');
  end(why ? { ok: false, message: why } : keepDirection(direction, { by: flag('by') }));
}
if (isMain(import.meta.url)) main();
