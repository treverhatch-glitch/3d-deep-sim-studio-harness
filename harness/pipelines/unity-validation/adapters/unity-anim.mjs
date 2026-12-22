/**
 * harness/pipelines/unity-validation/adapters/unity-anim.mjs — what makes a character stand in a T-pose, slide or jitter,
 * from the project's text (the editor's twin is StudioAnimationValidator.cs):
 *   controllers   a state or blend tree with no clip, or a lost one; a state nothing leads to and no code plays by its name; a
 *                 transition on a parameter that is not there or of another type, or that can never happen
 *   sprites       a clip with a lost sprite, frames with different pivots, a frame rate unlike its controller's other clips;
 *                 a character with a combat tag (animation.combatTags) whose clips move no hitbox
 *   rigs          a human clip on a model with no human avatar, bones a human avatar lacks, two things that move one body
 *   animRules(dir, { game, refs }) -> { problems, warnings, note }
 * A state may have no clip when it runs a script (StateMachineBehaviour), or is named Empty or None on a layer over the first.
 */
import fs from 'node:fs';
import path from 'node:path';
import { COMBAT_TAGS } from '../../../config-schemas/level.mjs';
import { readTextOrNull, walkFiles } from '../../../helpers.mjs';
import { assetText, docsOf, flow, isOn, numberAt, projectFiles } from './unity-docs.mjs';
import { referencesOf, sceneOf } from './unity-level.mjs';

const C = Object.freeze({ clip: 74, controller: 91, animator: 95, state: 1102, machine: 1107, stateLink: 1101, tree: 206, script: 114 });
/** What moves a body by itself: Rigidbody, Rigidbody2D, CharacterController, NavMeshAgent. */
const MOVERS = Object.freeze({ 54: 'a Rigidbody', 50: 'a Rigidbody2D', 143: 'a CharacterController', 195: 'a NavMeshAgent' });
const COLLIDERS = new Set(['58', '60', '61', '66', '68', '70', '64', '65', '135', '136']);
const HITBOX = /hit ?_?box|hurt ?_?box|collider/i;
/** m_ConditionMode -> the parameter types it can test (1 float, 3 int, 4 bool, 9 trigger). */
const MODES = Object.freeze({ 1: [4, 9], 2: [4, 9], 3: [1, 3], 4: [1, 3], 6: [3], 7: [3] });
const BONES = ['Hips', 'Spine', 'Head', ...['Left', 'Right'].flatMap((s) => ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot']
  .map((b) => s + b))];
/** The pivots of m_Alignment 0 to 8; 9 is the sprite's own. */
const PIVOTS = [[0.5, 0.5], [0, 1], [0.5, 1], [1, 1], [0, 0.5], [1, 0.5], [0, 0], [0.5, 0], [1, 0]];
const HUMAN = 3;
const list = (v) => (Array.isArray(v) ? v : []);
const idOf = (v) => flow(typeof v === 'object' && v ? v.m_State || v.m_StateMachine : v).fileID;
const real = (id) => Boolean(id) && id !== '0';

// ---------- controllers ----------

/** Transitions Unity takes: not muted, and only the solo ones where there are any. */
function live(ids, byId) {
  const all = list(ids).map((t) => byId.get(idOf(t))).filter((t) => t && !isOn(t.body, 'm_Mute'));
  const solo = all.filter((t) => isOn(t.body, 'm_Solo'));
  return solo.length ? solo : all;
}

/** The states a layer can get into from its entry: a set of file ids. */
function reached(rootId, byId) {
  const [seen, entered] = [new Set(), new Set()];
  const parent = new Map([...byId.values()].filter((d) => d.cls === C.machine)
    .flatMap((d) => list(d.body.m_ChildStateMachines).map((c) => [idOf(c), d.id])));
  const enter = (id) => {
    const m = byId.get(id);
    if (!m || m.cls !== C.machine || entered.has(id)) return;
    entered.add(id);
    visit(flow(m.body.m_DefaultState).fileID);
    for (const t of [...live(m.body.m_EntryTransitions, byId), ...live(m.body.m_AnyStateTransitions, byId)]) follow(t, id);
  };
  const follow = (t, from) => {
    const [state, machine] = [flow(t.body.m_DstState).fileID, flow(t.body.m_DstStateMachine).fileID];
    if (real(state)) visit(state, from);
    if (real(machine)) enter(machine);
    // Out of a machine: its parent goes on, by its own transitions or from its start.
    if (isOn(t.body, 'm_IsExit') && parent.has(from)) enter(parent.get(from));
  };
  const homeOf = (id) => [...byId.values()].find((d) => d.cls === C.machine && list(d.body.m_ChildStates).some((c) => idOf(c) === id))?.id;
  const visit = (id) => {
    const s = byId.get(id);
    if (!s || s.cls !== C.state || seen.has(id)) return;
    seen.add(id);
    const home = homeOf(id);
    // An Any State transition of a machine inside another counts for the whole layer.
    for (const t of live(s.body.m_Transitions, byId)) follow(t, home);
  };
  const inLayer = machinesUnder(rootId, byId);
  enter(rootId);
  for (const m of inLayer) for (const t of live(byId.get(m)?.body.m_AnyStateTransitions, byId)) follow(t, m);
  // A machine's way on after its end is a map in its parent, which is read as text: every end of it counts.
  for (let was = -1; was !== entered.size;) {
    was = entered.size;
    for (const m of inLayer.filter((x) => entered.has(x))) for (const t of machineLinks(byId.get(m), byId)) follow(t, m);
  }
  return seen;
}

function machinesUnder(id, byId, out = []) {
  if (!byId.has(id) || out.includes(id)) return out;
  out.push(id);
  for (const c of list(byId.get(id).body.m_ChildStateMachines)) machinesUnder(idOf(c), byId, out);
  return out;
}

const machineLinks = (m, byId) => list(m.body.m_StateMachineTransitions).flatMap((x) => list(x.second))
  .map((t) => byId.get(idOf(t))).filter(Boolean);

/** The clips of a motion: [{ guid, fileID }], with what is wrong in it told to say. */
function clipsOf(ref, { byId, refs }, say, left = 20) {
  const { fileID, guid } = flow(ref);
  if (!real(fileID)) { say('has no clip'); return []; }
  if (guid) {
    const state = refs.state(guid);
    if (state === 'gone') say(`has the clip ${refs.rel(guid)}, which is deleted`);
    if (state === 'missing') say(`has a clip that is not in the project (guid ${guid})`);
    return state === 'here' ? [{ guid, fileID }] : [];
  }
  const tree = byId.get(fileID);
  if (tree?.cls !== C.tree) { say(`has a motion that is not in the file (fileID ${fileID})`); return []; }
  const name = tree.body.m_Name || 'Blend Tree';
  if (!list(tree.body.m_Childs).length) say(`has the blend tree ${name} with no clip in it`);
  const inner = (why) => say(`in its blend tree ${name}: ${why}`);
  return left ? list(tree.body.m_Childs).flatMap((c) => clipsOf(c.m_Motion, { byId, refs }, inner, left - 1)) : [];
}

const nameOf = (d) => d?.body.m_Name || '?';

function linkProblems(states, byId, types, at) {
  const out = [];
  const check = (t, from, timed) => {
    const conditions = list(t.body.m_Conditions);
    const end = [t.body.m_DstState, t.body.m_DstStateMachine].map((x) => byId.get(flow(x).fileID)).find(Boolean);
    const to = isOn(t.body, 'm_IsExit') ? 'Exit' : nameOf(end);
    const way = `${at}: the transition ${from} -> ${to}`;
    if (to === '?') out.push(`${way} leads to a state that is not there`);
    const never = timed && !conditions.length && !isOn(t.body, 'm_HasExitTime');
    if (never) out.push(`${way} has no condition and no exit time, so it never happens`);
    for (const c of conditions) {
      const name = c.m_ConditionEvent || '';
      const type = types.get(name);
      if (type === undefined) out.push(`${way} waits for the parameter "${name}", which the controller does not have`);
      else if (!MODES[numberAt(c, 'm_ConditionMode')]?.includes(type)) {
        out.push(`${way} tests the parameter "${name}" in a way its type does not have`);
      }
    }
  };
  for (const s of states) for (const t of live(s.body.m_Transitions, byId)) check(t, nameOf(s), true);
  return { out, check };
}

/** One controller: { problems, clips, states: how many }. played: the text of the game's code. */
function readController(rel, docs, c) {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const root = docs.find((d) => d.cls === C.controller);
  if (!root) return { problems: [`${rel}: it has no controller in it`], clips: [] };
  const types = new Map(list(root.body.m_AnimatorParameters).map((p) => [p.m_Name, numberAt(p, 'm_Type')]));
  const [problems, clips] = [[], []];
  const byCode = c.codePlayed.includes(rel);
  for (const [i, layer] of list(root.body.m_AnimatorLayers).entries()) {
    const at = `${rel}: layer ${layer.m_Name || i}`;
    const machines = machinesUnder(flow(layer.m_StateMachine).fileID, byId);
    const states = machines.flatMap((m) => list(byId.get(m).body.m_ChildStates).map(idOf)).map((id) => byId.get(id)).filter(Boolean);
    const synced = numberAt(layer, 'm_SyncedLayerIndex') >= 0;
    if (!machines.length && !synced) problems.push(`${at} has no state machine`);
    const seen = reached(machines[0], byId);
    for (const s of states) {
      const say = (why) => problems.push(`${at}: state ${nameOf(s)} ${why}`);
      const quiet = (i > 0 && /^(empty|none)$/i.test(nameOf(s))) || list(s.body.m_StateMachineBehaviours).length > 0;
      const idle = quiet && !real(flow(s.body.m_Motion).fileID);
      if (!idle) clips.push(...clipsOf(s.body.m_Motion, { byId, refs: c.refs }, say));
      if (!seen.has(s.id) && !byCode && !c.code().includes(`"${nameOf(s)}"`) && !c.code().includes(`.${nameOf(s)}"`)) {
        say('can never be reached: no transition leads to it and no code names it');
      }
      const params = [['m_SpeedParameterActive', 'm_SpeedParameter'], ['m_TimeParameterActive', 'm_TimeParameter']];
      for (const [on, p] of params) {
        if (isOn(s.body, on) && !types.has(s.body[p])) say(`uses the parameter "${s.body[p]}", which the controller does not have`);
      }
    }
    const links = linkProblems(states, byId, types, at);
    for (const m of machines.map((id) => byId.get(id))) {
      for (const t of live(m.body.m_AnyStateTransitions, byId)) links.check(t, 'Any State', true);
      for (const t of live(m.body.m_EntryTransitions, byId)) links.check(t, 'Entry', false);
    }
    problems.push(...links.out);
  }
  for (const t of docs.filter((d) => d.cls === C.tree)) {
    const kind = numberAt(t.body, 'm_BlendType');
    const used = kind === 4 ? [] : [t.body.m_BlendParameter, ...(kind > 0 ? [t.body.m_BlendParameterY] : [])];
    problems.push(...used.filter((x) => !types.has(x)).map((p) => `${rel}: the blend tree ${nameOf(t)} blends by the parameter "${p}",`
      + ' which the controller does not have'));
  }
  return { problems: [...new Set(problems)], clips };
}

// ---------- clips and models ----------

/** The pivot of a sprite, from its texture's import settings: [x, y], { why } when the sprite is not in it, null when not read. */
function pivotOf(ref, c) {
  const { fileID, guid } = flow(ref);
  const meta = c.importer(guid)?.TextureImporter;
  if (!meta) return null;
  const pivot = (b, alignment, own) => PIVOTS[numberAt(b, alignment)] || ['x', 'y'].map((k) => Number(flow(b[own])[k] ?? 0.5));
  if (numberAt(meta, 'spriteMode') !== 2) return pivot(meta, 'alignment', 'spritePivot');
  const sprite = list(meta.spriteSheet?.sprites).find((s) => s.internalID === fileID);
  if (sprite) return pivot(sprite, 'alignment', 'pivot');
  // An old sheet has no ids of its own, or only a table of names.
  const named = list(meta.spriteSheet?.sprites).some((s) => !real(s.internalID))
    || list(meta.internalIDToNameTable).some((x) => JSON.stringify(x).includes(fileID));
  return named ? null : { why: `a sprite that its sheet ${c.refs.rel(guid)} does not have (${fileID})` };
}

/** What a clip holds that the rules ask for: { name, rate, sprites, moves, hits, human, problems }, or null when it is not read. */
function readClip(rel, c) {
  if (!rel.endsWith('.anim') || !fs.existsSync(path.join(c.dir, rel))) return null;
  const { text } = assetText(c.dir, rel);
  const b = text && docsOf(text).find((d) => d.cls === C.clip)?.body;
  if (!b) return null;
  const problems = [];
  const at = `${rel}: clip ${b.m_Name || '?'}`;
  const sprites = list(b.m_PPtrCurves).filter((x) => x.attribute === 'm_Sprite');
  for (const s of sprites) {
    const frames = list(s.curve);
    const pivots = [];
    for (const [i, f] of frames.entries()) {
      const { fileID, guid } = flow(f.value);
      const state = guid ? c.refs.state(guid) : 'missing';
      const p = state === 'here' && real(fileID) ? pivotOf(f.value, c) : null;
      if (!real(fileID) || state === 'missing') problems.push(`${at} has no sprite at frame ${i}`);
      else if (state === 'gone') problems.push(`${at} has the sprite ${c.refs.rel(guid)} at frame ${i}, which is deleted`);
      else if (p?.why) problems.push(`${at} has at frame ${i} ${p.why}`);
      else if (p) pivots.push({ i, p });
    }
    const odd = pivots.find((x) => x.p.some((v, k) => Math.abs(v - pivots[0].p[k]) > 1e-3));
    if (odd) {
      problems.push(`${at}${s.path ? ` (${s.path})` : ''}: the pivot of frame ${odd.i} (${odd.p.join(', ')}) is not`
        + ` that of frame ${pivots[0].i} (${pivots[0].p.join(', ')}), so the picture jumps`);
    }
  }
  const curves = ['Float', 'Editor', 'Position', 'Euler', 'Rotation', 'Scale', 'PPtr'].flatMap((k) => list(b[`m_${k}Curves`]));
  const hits = curves.filter((x) => HITBOX.test(x.path || '') || COLLIDERS.has(x.classID));
  const keys = (x) => list(Array.isArray(x.curve) ? x.curve : x.curve?.m_Curve);
  for (const x of hits.filter((h) => !keys(h).length)) problems.push(`${at}: the curve of ${x.path || x.attribute} has no key`);
  const steps = keys(list(b.m_PositionCurves).find((x) => !x.path) || {}).map((k) => flow(k.value));
  return { name: b.m_Name || '?', rate: numberAt(b, 'm_SampleRate'), sprites: sprites.length > 0,
    hits: hits.some((h) => keys(h).length), problems, moves: steps.some((s) => Math.hypot(s.x - steps[0].x, s.z - steps[0].z) > 0.01),
    human: /^\s*attribute: (?:RootT|MotionT)\.x\s*$/m.test(text) };
}

/** The bones a model's human avatar lacks. None listed at all: Unity maps them when it imports, so only the editor knows. */
function modelProblems(rel, importer) {
  const m = importer?.ModelImporter;
  const bones = list(m?.humanDescription?.human).map((h) => h.humanName);
  if (numberAt(m, 'animationType') !== HUMAN || !bones.length) return [];
  const lacks = BONES.filter((b) => !bones.includes(b));
  return lacks.length ? [`${rel}: its human avatar has no bone for ${lacks.join(', ')}, so it stands in a T-pose`] : [];
}

function sampleRates(rel, clips, wanted) {
  const drawn = clips.filter((x) => x.sprites && x.rate);
  const want = wanted || drawn[0]?.rate;
  return drawn.filter((x) => x.rate !== want).map((x) => `${rel}: clip ${x.name} runs at ${x.rate} frames a second, and ${wanted
    ? `animation.sampleRate is ${want}` : `clip ${drawn[0].name} of the same controller at ${want}`}`);
}

// ---------- characters ----------

function animatorProblems(rel, scene, c) {
  const out = [];
  for (const d of scene.docs.filter((x) => x.cls === C.animator && x.body.m_Enabled !== '0')) {
    const owner = flow(d.body.m_GameObject).fileID;
    const say = (why) => out.push(`${rel}: ${scene.pathOf(owner)} ${why}`);
    const [avatar, controller] = [flow(d.body.m_Avatar), flow(d.body.m_Controller)];
    for (const [what, ref] of [['avatar', avatar], ['animator controller', controller]]) {
      const state = ref.guid ? c.refs.state(ref.guid) : 'here';
      if (state === 'gone') say(`has the ${what} ${c.refs.rel(ref.guid)}, which is deleted`);
      if (state === 'missing') say(`has an ${what} that is not in the project (guid ${ref.guid})`);
    }
    const clips = c.controllers.get(c.refs.rel(controller.guid)) || [];
    const rig = numberAt(c.importer(avatar.guid)?.ModelImporter, 'animationType');
    const human = clips.find((x) => x.human);
    if (human && !real(avatar.fileID)) say(`plays the human clip ${human.name} and has no avatar, so it stands in a T-pose`);
    else if (human && rig !== null && rig !== HUMAN) {
      say(`plays the human clip ${human.name} with the avatar of ${c.refs.rel(avatar.guid)}, which is not human`);
    }
    const same = scene.docs.filter((x) => flow(x.body.m_GameObject).fileID === owner && x.body.m_Enabled !== '0');
    const mover = same.find((x) => MOVERS[x.cls] && !isOn(x.body, 'm_IsKinematic') && numberAt(x.body, 'm_BodyType') !== 1);
    const scripts = same.filter((x) => x.cls === C.script).map((x) => c.refs.rel(flow(x.body.m_Script).guid));
    const handled = scripts.some((f) => /\bOnAnimatorMove\b/.test(readTextOrNull(path.join(c.dir, f || '-')) || ''));
    const moves = clips.find((x) => x.moves);
    if (mover && !handled && isOn(d.body, 'm_ApplyRootMotion')) {
      say(`has root motion on and ${MOVERS[mover.cls]}: both move it. Turn one off, or join them in OnAnimatorMove`);
    } else if (mover && moves && !isOn(d.body, 'm_ApplyRootMotion')) {
      say(`has root motion off, and its clip ${moves.name} moves the body that ${MOVERS[mover.cls]} moves`);
    }
    const tag = scene.byId.get(owner)?.body.m_TagString;
    const read = clips.length > 0 && clips.every((x) => !x.unread);
    if (c.combatTags.includes(tag) && read && !clips.some((x) => x.hits)) {
      say(`is tagged ${tag} and no clip of ${c.refs.rel(controller.guid)} moves a hitbox, hurtbox or collider`);
    }
  }
  return out;
}

/** What every rule asks of the project, read once: where an asset is, how it is imported, what the code says. */
function contextOf(dir, own, refs) {
  const importers = new Map();
  const found = referencesOf(dir, refs);
  let code = null;
  return { dir, refs: found, controllers: new Map(), combatTags: own.combatTags || COMBAT_TAGS, codePlayed: own.codePlayed || [],
    code: () => {
      code ??= walkFiles(path.join(dir, 'Assets'), (f) => f.endsWith('.cs')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      return code;
    },
    importer: (guid) => {
      const rel = guid && found.rel(guid);
      if (rel && !importers.has(rel)) importers.set(rel, metaOf(dir, rel));
      return importers.get(rel) || null;
    } };
}
const metaOf = (dir, rel) => docsOf(`--- x\n${readTextOrNull(path.join(dir, `${rel}.meta`)) || ''}`)[0]?.body || null;

export function animRules(dir, { game = {}, refs = null } = {}) {
  const own = game?.animation || {};
  const files = (ext) => projectFiles(dir, ext);
  const c = contextOf(dir, own, refs);
  const [problems, warnings, clips] = [[], [], new Map()];
  const clipAt = (rel) => { if (!clips.has(rel)) clips.set(rel, readClip(rel, c)); return clips.get(rel); };
  for (const rel of files(['.anim'])) problems.push(...(clipAt(rel)?.problems || []));
  const controllers = files(['.controller']);
  for (const rel of controllers) {
    const { text, why } = assetText(dir, rel);
    if (why) { problems.push(`${rel}: ${why}, so its states cannot be checked`); continue; }
    const r = readController(rel, docsOf(text), c);
    const played = [...new Set(r.clips.map((x) => x.guid))].map((guid) => {
      const file = c.refs.rel(guid);
      return clipAt(file) || { name: path.posix.basename(file), unread: true,
        human: numberAt(c.importer(guid)?.ModelImporter, 'animationType') === HUMAN };
    });
    c.controllers.set(rel, played);
    problems.push(...r.problems, ...sampleRates(rel, played, own.sampleRate));
    const unread = played.filter((x) => x.unread && x.name.endsWith('.anim')).map((x) => x.name);
    if (unread.length) warnings.push(`${rel}: ${unread.join(', ')} is too large or no text, so only the editor's check reads it`);
  }
  for (const rel of files(['.fbx.meta', '.blend.meta', '.dae.meta']).map((f) => f.slice(0, -5))) {
    problems.push(...modelProblems(rel, metaOf(dir, rel)));
  }
  for (const rel of files(['.prefab', '.unity'])) {
    const { text } = assetText(dir, rel);
    if (text && /^--- !u!95 /m.test(text)) problems.push(...animatorProblems(rel, sceneOf(text), c));
  }
  const read = [...clips.values()].filter(Boolean).length;
  return { problems, warnings, note: `animation: ${controllers.length} controller(s) and ${read} clip(s) checked` };
}
