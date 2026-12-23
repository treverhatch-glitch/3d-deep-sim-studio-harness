#!/usr/bin/env node
/**
 * qa/verify-v4-06-anim-gate.mjs — the animation rules on temp Unity projects written as Unity writes them, by themselves and
 * through the real lane check of the engine train (validateLane on a git repo). Each bad fixture is refused by controller,
 * state and clip, and the clean one passes. "structure" ids read C# as text only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadFragments, validateConfig } from '../harness/config-registry.mjs';
import { unityStaticStage } from '../harness/engines/unity/craft.mjs';
import { declaredValidators } from '../harness/engines/unity/validator-batch.mjs';
import { animRules } from '../harness/engines/unity/checks/anim.mjs';
import { writeMissingMetas } from '../harness/engines/unity/meta.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TPL = path.join(ROOT, 'engine', '_unity');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v406-'));
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1800));
};
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

const YAML = '%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n';
const g = (c) => c.repeat(32);
const meta = (guid, body = 'NativeFormatImporter:\n  userData: \n') => `fileFormatVersion: 2\nguid: ${guid}\n${body}`;
const [IDLE, RUN, SHEET, SHEET2, CTRL, FBX, WALK] = ['a', 'b', 'c', 'd', 'e', '1', '2'].map(g);

const COND = (mode, name) => `  - m_ConditionMode: ${mode}\n    m_ConditionEvent: ${name}\n    m_EventTreshold: 0\n`;
const link = (id, to, { cond = '', exit = 0, end = 0, machine = 0, cls = 1101 } = {}) => `--- !u!${cls} &${id}\nAnimatorStateTransition:\n  m_ObjectHideFlags: 1\n  m_Name: \n  m_Conditions:${cond ? `\n${cond}` : ' []\n'}`
  + `  m_DstStateMachine: {fileID: ${machine}}\n  m_DstState: {fileID: ${to}}\n  m_Solo: 0\n  m_Mute: 0\n  m_IsExit: ${end}\n  serializedVersion: 3\n  m_HasExitTime: ${exit}\n`;
const clip = (guid) => `{fileID: 7400000, guid: ${guid}, type: 2}`;
const state = (id, name, motion, links = [], more = '') => `--- !u!1102 &${id}\nAnimatorState:\n  serializedVersion: 6\n  m_ObjectHideFlags: 1\n  m_Name: ${name}\n  m_Speed: 1\n  m_Transitions:${links.length ? `\n${links.map((l) => `  - {fileID: ${l}}\n`).join('')}` : ' []\n'}`
  + `${more || '  m_StateMachineBehaviours: []\n'}  m_Position: {x: 50, y: 50, z: 0}\n  m_SpeedParameterActive: 0\n  m_TimeParameterActive: 0\n  m_Motion: ${motion}\n  m_Tag: \n  m_SpeedParameter: \n  m_TimeParameter: \n`;
const refs = (key, ids) => `  ${key}:${ids.length ? `\n${ids.map((i) => `  - {fileID: ${i}}\n`).join('')}` : ' []\n'}`;
const machine = (id, states, { first = states[0], any = [], entry = [], inner = [], after = '' } = {}) => `--- !u!1107 &${id}\nAnimatorStateMachine:\n  serializedVersion: 6\n  m_Name: Base Layer\n  m_ChildStates:\n`
  + states.map((s) => `  - serializedVersion: 1\n    m_State: {fileID: ${s}}\n    m_Position: {x: 200, y: 0, z: 0}\n`).join('')
  + `  m_ChildStateMachines:${inner.length ? `\n${inner.map((m) => `  - serializedVersion: 1\n    m_StateMachine: {fileID: ${m}}\n    m_Position: {x: 1, y: 1, z: 0}\n`).join('')}` : ' []\n'}`
  + refs('m_AnyStateTransitions', any) + refs('m_EntryTransitions', entry) + (after || '  m_StateMachineTransitions: {}\n') + `  m_StateMachineBehaviours: []\n  m_DefaultState: {fileID: ${first}}\n`;
const controller = (params, layers) => `--- !u!91 &9100000\nAnimatorController:\n  m_Name: Hero\n  serializedVersion: 5\n  m_AnimatorParameters:\n`
  + params.map(([n, t]) => `  - m_Name: ${n}\n    m_Type: ${t}\n    m_DefaultFloat: 0\n    m_Controller: {fileID: 9100000}\n`).join('')
  + `  m_AnimatorLayers:\n${layers.map(([n, m]) => `  - serializedVersion: 5\n    m_Name: ${n}\n    m_StateMachine: {fileID: ${m}}\n    m_Mask: {fileID: 0}\n    m_Motions: []\n    m_SyncedLayerIndex: -1\n    m_DefaultWeight: 0\n`).join('')}`;
/** Idle <-> Run by the bool "running". */
const hero = ({ run = clip(RUN), extra = '', states = [10, 11], params = [['running', 4]], there = COND(1, 'running'), exit = 0, tail = {}, layers = [['Base', 20]] } = {}) => YAML
  + controller(params, layers) + machine(20, states, tail) + state(10, 'Idle', clip(IDLE), [30]) + state(11, 'Run', run, [31]) + link(30, 11, { cond: there, exit }) + link(31, 10, { cond: COND(2, 'running') }) + extra;

const frame = (id, guid, i) => `    - time: ${i / 10}\n      value: {fileID: ${id}, guid: ${guid},\n        type: 3}\n`;
const sprites = (list, rel = '') => `  m_PPtrCurves:\n  - serializedVersion: 2\n    curve:\n${list.map(([id, guid], i) => frame(id, guid, i)).join('')}    attribute: m_Sprite\n    path: ${rel}\n    classID: 212\n    script: {fileID: 0}\n`;
const floats = (rel, cls, keys = 2, attribute = 'm_Enabled') => `  m_FloatCurves:\n  - serializedVersion: 2\n    curve:\n      serializedVersion: 2\n      m_Curve:${keys ? `\n${Array.from({ length: keys }, (_, i) => `      - serializedVersion: 3\n        time: ${i}\n        value: ${i}\n`).join('')}` : ' []\n'}`
  + `      m_PreInfinity: 2\n    attribute: ${attribute}\n    path: ${rel}\n    classID: ${cls}\n    script: {fileID: 0}\n`;
const slide = (x) => `  m_PositionCurves:\n  - curve:\n      serializedVersion: 2\n      m_Curve:\n      - serializedVersion: 3\n        time: 0\n        value: {x: 0, y: 0, z: 0}\n      - serializedVersion: 3\n        time: 1\n        value: {x: ${x}, y: 0, z: 0}\n    path: \n`;
const anim = (name, { rate = 12, body = '' } = {}) => `${YAML}--- !u!74 &7400000\nAnimationClip:\n  m_Name: ${name}\n  serializedVersion: 7\n${body}  m_SampleRate: ${rate}\n  m_WrapMode: 0\n`;
const sheet = (guid, pivots) => meta(guid, `TextureImporter:\n  internalIDToNameTable: []\n  serializedVersion: 13\n  spriteMode: 2\n  alignment: 0\n  spritePivot: {x: 0.5, y: 0.5}\n  spriteSheet:\n    serializedVersion: 2\n    sprites:\n`
  + pivots.map(([id, alignment, x, y]) => `    - serializedVersion: 2\n      name: hero_${id}\n      rect:\n        serializedVersion: 2\n        x: 0\n        y: 0\n        width: 16\n        height: 16\n      alignment: ${alignment}\n      pivot: {x: ${x}, y: ${y}}\n      internalID: ${id}\n`).join('')
  + `    outline: []\n`);
const FEET = [[101, 7, 0.5, 0], [102, 9, 0.5, 0], [103, 7, 0.5, 0]];
const [C, IDLE_F, RUN_F, SHEET_F] = ['Assets/Hero/Hero.controller', 'Assets/Hero/Idle.anim', 'Assets/Hero/Run.anim', 'Assets/Hero/hero.png'];
const base = (o = {}) => ({ [C]: hero(), [`${C}.meta`]: meta(CTRL), [IDLE_F]: anim('Idle', { body: sprites([[101, SHEET], [102, SHEET]]) }), [`${IDLE_F}.meta`]: meta(IDLE),
  [RUN_F]: anim('Run', { body: sprites([[102, SHEET], [103, SHEET]]) }), [`${RUN_F}.meta`]: meta(RUN), [`${SHEET_F}.meta`]: sheet(SHEET, FEET), ...o });

let n = 0;
function judge(files, game = {}) {
  n += 1;
  const dir = path.join(T, `p${n}`);
  write(path.join(dir, 'Packages/manifest.json'), JSON.stringify({ dependencies: { 'com.unity.modules.animation': '1.0.0' } }));
  for (const [rel, text] of Object.entries(files)) if (text !== null) write(path.join(dir, rel), text);
  return animRules(dir, { game });
}
const only = (r, re) => r.problems.length === 1 && re.test(r.problems[0]);

function controllers() {
  const clean = judge(base());
  ok('V406-01: a hero with two states, two sprite clips and one sheet passes, and its frames may say one pivot in two ways', !clean.problems.length && /1 controller\(s\) and 2 clip\(s\)/.test(clean.note), clean);
  const none = judge(base({ [C]: hero({ run: '{fileID: 0}' }) }));
  ok('V406-02: a state with no clip is refused by controller, layer and state', only(none, /^Assets\/Hero\/Hero\.controller: layer Base: state Run has no clip$/), none);
  const lost = judge(base({ [RUN_F]: null, [`${RUN_F}.meta`]: null }));
  ok('V406-03: a state whose clip is not in the project is refused with the clip\'s guid', only(lost, new RegExp(`state Run has a clip that is not in the project \\(guid ${RUN}\\)`)), lost);
  const dead = judge(base({ [C]: hero({ states: [10, 11, 12], extra: state(12, 'Wave', clip(RUN)) }) }));
  const played = judge(base({ [C]: hero({ states: [10, 11, 12], extra: state(12, 'Wave', clip(RUN)) }), 'Assets/Game/Greet.cs': 'class Greet { void A(Animator a) { a.Play("Wave"); } }' }));
  const listed = judge(base({ [C]: hero({ states: [10, 11, 12], extra: state(12, 'Wave', clip(RUN)) }) }), { animation: { codePlayed: [C] } });
  ok('V406-04: a state nothing leads to is refused, unless the game\'s code names it or its controller is listed as played by code', only(dead, /state Wave can never be reached/) && !played.problems.length && !listed.problems.length, [dead, played, listed]);
  const any = judge(base({ [C]: hero({ states: [10, 11, 12], tail: { any: [32] }, params: [['running', 4], ['hurt', 9]], extra: state(12, 'Hurt', clip(RUN), [33]) + link(32, 12, { cond: COND(1, 'hurt') }) + link(33, 10, { exit: 1 }) }) }));
  const nested = judge(base({ [C]: hero({ tail: { inner: [21], after: '  m_StateMachineTransitions:\n  - first: {fileID: 21}\n    second:\n    - {fileID: 35}\n' }, states: [10, 11, 13], params: [['running', 4], ['fight', 4]],
    there: COND(1, 'running'), extra: machine(21, [12]) + state(12, 'Swing', clip(RUN), [34]) + state(13, 'Rest', clip(IDLE)) + link(34, 0, { end: 1, exit: 1 }) + link(35, 13, { cls: 1109 }) }).replace('  m_Name: Idle\n  m_Speed: 1\n  m_Transitions:\n', '  m_Name: Idle\n  m_Speed: 1\n  m_Transitions:\n  - {fileID: 36}\n') + link(36, 0, { machine: 21, cond: COND(1, 'fight') }) }));
  ok('V406-05: states behind Any State, in a machine inside another, and after that machine\'s end are reached', !any.problems.length && !nested.problems.length, [any, nested]);
  const typo = judge(base({ [C]: hero({ there: COND(1, 'runing') }) }));
  const kind = judge(base({ [C]: hero({ there: COND(3, 'running') }) }));
  const never = judge(base({ [C]: hero({ there: '' }) }));
  ok('V406-06: a transition on a parameter that is not there, on one of another type, or with neither condition nor exit time is refused', only(typo, /transition Idle -> Run waits for the parameter "runing"/)
    && only(kind, /tests the parameter "running" in a way its type does not have/) && only(never, /transition Idle -> Run has no condition and no exit time/), [typo, kind, never]);
  const tree = (b, m) => hero({ run: '{fileID: 40}', params: [['running', 4], ['speed', 1]], extra: `--- !u!206 &40\nBlendTree:\n  m_Name: Move\n  m_Childs:\n  - serializedVersion: 2\n    m_Motion: ${clip(IDLE)}\n    m_Threshold: 0\n  - serializedVersion: 2\n    m_Motion: ${m}\n    m_Threshold: 1\n  m_BlendParameter: ${b}\n  m_BlendParameterY: Blend\n  m_BlendType: 0\n` });
  const [good, hole, blind] = [tree('speed', clip(RUN)), tree('speed', '{fileID: 0}'), tree('Blend', clip(RUN))].map((x) => judge(base({ [C]: x })));
  ok('V406-07: a blend tree is read: a place with no clip and a parameter that is not there are refused', !good.problems.length && only(hole, /state Run in its blend tree Move: has no clip/) && only(blind, /blends by the parameter "Blend"/), [good, hole, blind]);
  const upper = (name) => judge(base({ [C]: hero({ layers: [['Base', 20], ['Upper', 22]], extra: machine(22, [14]) + state(14, name, '{fileID: 0}') }) }));
  const logic = judge(base({ [C]: hero({ run: '{fileID: 0}' }).replace(/(m_Name: Run[\s\S]*?)m_StateMachineBehaviours: \[\]/, '$1m_StateMachineBehaviours:\n  - {fileID: 99}') }));
  ok('V406-08: an upper layer may do nothing in a state named Empty, and a state that runs a script needs no clip; an upper state named otherwise does', !upper('Empty').problems.length && !logic.problems.length && only(upper('Aim'), /layer Upper: state Aim has no clip/), logic);
}

function spriteClips() {
  const odd = judge(base({ [`${SHEET_F}.meta`]: sheet(SHEET, [FEET[0], FEET[1], [103, 0, 0.5, 0.5]]) }));
  ok('V406-09: a clip whose frames have different pivots is refused by clip and frame', only(odd, /^Assets\/Hero\/Run\.anim: clip Run: the pivot of frame 1 \(0\.5, 0\.5\) is not that of frame 0 \(0\.5, 0\)/), odd);
  const other = { [IDLE_F]: anim('Idle', { body: sprites([[101, SHEET], [21300000, SHEET2]]) }) };
  const single = (alignment) => meta(SHEET2, `TextureImporter:\n  spriteMode: 1\n  alignment: ${alignment}\n  spritePivot: {x: 0.5, y: 0}\n`);
  const [same, apart] = [9, 0].map((a) => judge(base({ ...other, 'Assets/Hero/one.png.meta': single(a) })));
  ok('V406-10: frames from two textures are compared too, a single-sprite texture by its own pivot', !same.problems.length && only(apart, /clip Idle: the pivot of frame 1/), [same, apart]);
  const gone = judge(base({ [RUN_F]: anim('Run', { body: sprites([[102, SHEET], [999, SHEET]]) }) }));
  const empty = judge(base({ [RUN_F]: anim('Run', { body: sprites([[102, SHEET]]).replace('type: 3}\n', 'type: 3}\n    - time: 1\n      value: {fileID: 0}\n') }) }));
  const cut = judge(base({ [RUN_F]: anim('Run', { body: sprites([[102, SHEET], [21300000, g('9')]]) }) }));
  ok('V406-11: a frame with no sprite, one whose texture is gone, and one its sheet no longer has are refused', only(empty, /clip Run has no sprite at frame 1/) && only(cut, /clip Run has no sprite at frame 1/) && only(gone, /at frame 1 a sprite that its sheet Assets\/Hero\/hero\.png does not have \(999\)/), [empty, cut, gone]);
  const fast = base({ [RUN_F]: anim('Run', { rate: 24, body: sprites([[102, SHEET], [103, SHEET]]) }) });
  const all24 = { ...fast, [IDLE_F]: anim('Idle', { rate: 24, body: sprites([[101, SHEET]]) }) };
  ok('V406-12: sprite clips of one controller share a frame rate, and animation.sampleRate locks which', only(judge(fast), /clip Run runs at 24 frames a second, and clip Idle of the same controller at 12/)
    && !judge(all24).problems.length && judge(all24, { animation: { sampleRate: 12 } }).problems.length === 2, judge(fast));
}

const animator = (o = {}) => `${YAML}--- !u!1 &1\nGameObject:\n  m_Component:\n  - component: {fileID: 4}\n  - component: {fileID: 95}\n${o.mover ? '  - component: {fileID: 50}\n' : ''}${o.script ? '  - component: {fileID: 114}\n' : ''}  m_Name: ${o.name || 'Body'}\n  m_TagString: ${o.tag || 'Untagged'}\n  m_IsActive: 1\n--- !u!4 &4\nTransform:\n  m_GameObject: {fileID: 1}\n  m_Father: {fileID: 6}\n`
  + `--- !u!1 &5\nGameObject:\n  m_Component:\n  - component: {fileID: 6}\n  m_Name: Hero\n--- !u!4 &6\nTransform:\n  m_GameObject: {fileID: 5}\n  m_Father: {fileID: 0}\n`
  + `--- !u!95 &95\nAnimator:\n  m_GameObject: {fileID: 1}\n  m_Enabled: 1\n  m_Avatar: ${o.avatar || '{fileID: 0}'}\n  m_Controller: {fileID: 9100000, guid: ${o.controller || CTRL}, type: 2}\n  m_ApplyRootMotion: ${o.root || 0}\n`
  + (o.mover ? `--- !u!${o.mover} &50\nMover:\n  m_GameObject: {fileID: 1}\n  m_Enabled: 1\n` : '')
  + (o.script ? `--- !u!114 &114\nMonoBehaviour:\n  m_GameObject: {fileID: 1}\n  m_Enabled: 1\n  m_Script: {fileID: 11500000, guid: ${o.script}, type: 3}\n` : '');
const P = 'Assets/Hero/Hero.prefab';
const BONES = ['Hips', 'Spine', 'Head', ...['Left', 'Right'].flatMap((s) => ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'].map((b) => s + b))];
const model = (guid, type, bones) => meta(guid, `ModelImporter:\n  serializedVersion: 22200\n  humanDescription:\n    serializedVersion: 3\n    human:${bones.length ? `\n${bones.map((b) => `    - boneName: rig_${b}\n      humanName: ${b}\n      limit:\n        min: {x: 0, y: 0, z: 0}\n`).join('')}` : ' []\n'}    skeleton: []\n  animationType: ${type}\n  avatarSetup: 1\n`);

function characters() {
  const walk = { [C]: hero({ run: `{fileID: 5, guid: ${WALK}, type: 3}` }), 'Assets/Hero/Walk.fbx.meta': model(WALK, 3, []) };
  const avatar = `{fileID: 9000000, guid: ${FBX}, type: 3}`;
  const rig = (type, bones = BONES) => ({ ...walk, 'Assets/Hero/Body.fbx.meta': model(FBX, type, bones) });
  const good = judge(base({ ...rig(3), [P]: animator({ avatar }) }));
  const bare = judge(base({ ...rig(3), [P]: animator() }));
  const wrong = judge(base({ ...rig(2), [P]: animator({ avatar }) }));
  ok('V406-13: a human clip needs a human avatar: none, or a generic model\'s, is refused by object and clip', !good.problems.length && only(bare, /Hero\.prefab: Hero\/Body plays the human clip Walk\.fbx and has no avatar, so it stands in a T-pose/)
    && only(wrong, /with the avatar of Assets\/Hero\/Body\.fbx, which is not human/), [good, bare, wrong]);
  const arm = judge(base({ ...rig(3, BONES.filter((b) => b !== 'LeftHand')), [P]: animator({ avatar }) }));
  const lost = judge(base({ [P]: animator({ avatar: `{fileID: 9000000, guid: ${g('7')}, type: 3}`, controller: g('8') }) }));
  ok('V406-14: a human avatar with a bone missing, and an avatar or controller that is nowhere, are refused', only(arm, /Body\.fbx: its human avatar has no bone for LeftHand/) && lost.problems.length === 2 && /has an avatar that is not in the project/.test(lost.problems[0])
    && /has an animator controller that is not/.test(lost.problems[1]), [arm, lost]);
  const both = judge(base({ [P]: animator({ root: 1, mover: 195 }) }));
  const join = { 'Assets/Game/Mover.cs': 'class Mover : MonoBehaviour { void OnAnimatorMove() { } }', 'Assets/Game/Mover.cs.meta': meta(g('6')) };
  const joined = judge(base({ [P]: animator({ root: 1, mover: 195, script: g('6') }), ...join }));
  const slides = judge(base({ [RUN_F]: anim('Run', { body: slide(3) }), [P]: animator({ mover: 50 }) }));
  const bob = judge(base({ [RUN_F]: anim('Run', { body: slide(0) }), [P]: animator({ mover: 50 }) }));
  ok('V406-15: root motion beside a NavMeshAgent, and a clip that moves a Rigidbody2D\'s body with root motion off, are refused; OnAnimatorMove joins the two', only(both, /Hero\/Body has root motion on and a NavMeshAgent: both move it/)
    && !joined.problems.length && only(slides, /its clip Run moves the body that a Rigidbody2D moves/) && !bob.problems.length, [both, joined, slides, bob]);
  const fighter = { [P]: animator({ tag: 'Combat' }) };
  const soft = judge(base(fighter));
  const hits = judge(base({ ...fighter, [RUN_F]: anim('Run', { body: floats('Arm/Hitbox', 1) + sprites([[102, SHEET]]) }) }));
  const noKeys = judge(base({ ...fighter, [RUN_F]: anim('Run', { body: floats('Arm', 61, 0) + sprites([[102, SHEET]]) }) }));
  const own = judge(base({ [P]: animator({ tag: 'Enemy' }) }), { animation: { combatTags: ['Enemy'] } });
  ok('V406-16: a character tagged for combat needs a clip that moves a hitbox, with keys in its curve; animation.combatTags names the tags', only(soft, /Hero\/Body is tagged Combat and no clip of Assets\/Hero\/Hero\.controller moves a hitbox/) && !hits.problems.length
    && noKeys.problems.some((p) => /clip Run: the curve of Arm has no key/.test(p)) && noKeys.problems.length === 2 && own.problems.length === 1, [soft, hits, noKeys, own]);
}

/** The real lane check on a git repo made from the template. */
function lane() {
  const [studio, repo] = [path.join(T, 'studio'), path.join(T, 'repo')];
  write(path.join(studio, 'studio/game.json'), '{}');
  fs.cpSync(TPL, repo, { recursive: true });
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const put = (files) => {
    for (const [f, x] of Object.entries(files)) if (x === null) fs.rmSync(path.join(repo, f)); else write(path.join(repo, f), x);
    writeMissingMetas(repo); // as an editor does
    git('add', '-A'); git('commit', '-qm', 'work');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const old = 'Assets/Old/Old.controller';
  const start = put({ ...base(), [old]: hero({ run: '{fileID: 0}' }), [`${old}.meta`]: meta(g('f')) });
  const run = (files, { stay = false, env = {} } = {}) => {
    git('checkout', '-qf', '-B', 'lane', start);
    const head = put(files);
    if (!stay) git('checkout', '-q', 'main');
    const arg = JSON.stringify({ repo, target: 'main', head, base: start, paths: Object.keys(files), task: 'T-1', root: studio, scratch: path.join(T, 'scratch') });
    const code = `import { validateLane } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'harness/pipelines/unity-validation/core.mjs')).href)};`
      + `const r = validateLane(${arg}, { checkOnly: true }); console.log('OUT' + JSON.stringify(r)); process.exitCode = r.ok ? 0 : 1;`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: studio, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, AGENT_EVENTS_FILE: path.join(studio, 'events.jsonl'), ...env } });
    const line = r.stdout.split('\n').find((l) => l.startsWith('OUT'));
    if (!line) throw new Error(`the lane check printed nothing: ${r.stderr.slice(-800)}`);
    return { exit: r.status, ...JSON.parse(line.slice(3)) };
  };
  const bad = run({ [C]: hero({ run: '{fileID: 0}' }), [`${SHEET_F}.meta`]: sheet(SHEET, [FEET[0], FEET[1], [103, 0, 0.5, 0.5]]) });
  ok('V406-17 (wiring): the train\'s lane check exits 1 on a state with no clip and a pivot that jumps, naming controller, state, clip and frame, with no setting', bad.exit === 1
    && /animation: Assets\/Hero\/Hero\.controller: layer Base: state Run has no clip/.test(bad.why) && /Run\.anim: clip Run: the pivot of frame 1/.test(bad.why) && !/Old/.test(bad.why), bad);
  const gone = run({ [RUN_F]: null, [`${RUN_F}.meta`]: null });
  ok('V406-18 (wiring): a lane that deletes a clip another file still plays is handed back with the clip\'s name', gone.exit === 1 && /state Run has the clip Assets\/Hero\/Run\.anim, which is deleted/.test(gone.why), gone);
  const good = run({ [C]: hero({ params: [['running', 4], ['x', 1]] }) });
  const touch = run({ [old]: hero({ run: '{fileID: 0}', params: [['running', 4], ['x', 1]] }) });
  ok('V406-19 (wiring): a clean lane exits 0 though another controller was broken before it; a lane that changes that controller mends it', good.exit === 0 && good.warnings.some((w) => /older than this lane: animation: Assets\/Old/.test(w)) && touch.exit === 1, [good, touch]);
  // A stand-in editor (qa/verify-validator-batch.mjs run as a program) gives the verdicts of the C# twins.
  const twins = (verdicts) => run({ [C]: hero({ params: [['running', 4], ['x', 1]] }), 'fake.json': JSON.stringify({ verdicts }) }, { stay: true,
    env: { STUDIO_UNITY: path.join(ROOT, 'qa/verify-validator-batch.mjs'), STUDIO_UNITY_MIN_FREE_GB: '0' } });
  const all = Object.fromEntries(declaredValidators(TPL).map((id) => [id, []]));
  const older = twins({ ...all, animation: [`${old}: state Run has no clip`] });
  const mine = twins({ ...all, animation: [`${C}: state Run has no clip`] });
  const others = twins({ ...all, 'missing-scripts': ['Assets/Old/X.prefab: X has 1 missing script(s)'] });
  ok('V406-23 (wiring): what the C# twin finds in a file the lane changed blocks it, and in another file is a warning; the validators from before judge as they did', older.exit === 0
    && older.warnings.some((w) => /does not change: animation: Assets\/Old/.test(w)) && mine.exit === 1 && /animation: Assets\/Hero\/Hero\.controller: state Run/.test(mine.why) && others.exit === 1, [older, mine, others]);
}

async function whole() {
  const st = unityStaticStage(TPL, { config: { dimension: '3d', expectedPipeline: 'URP', problems: [] } });
  ok('V406-20 (wiring): the shipped template passes, and its static stage says what was read', st.ok && st.notes.some((x) => /^animation:/.test(x)), st);
  const fragments = await loadFragments();
  const told = validateConfig({ animation: { sampleRate: 0, combatTags: 'x', other: 1 } }, fragments).filter((p) => p.startsWith('[level]'));
  ok('V406-21: the settings are checked', told.length === 3 && !validateConfig({ animation: { sampleRate: 12, combatTags: ['Enemy'], codePlayed: [] } }, fragments).some((p) => p.startsWith('[level]')), told);
  const cs = read(path.join(TPL, 'Assets/Editor/Validators/StudioAnimationValidator.cs'));
  ok('V406-22-structure: StudioAnimationValidator is found by the validator batch, names no type of the animation module, and has its .meta (as text)', declaredValidators(TPL).includes('animation')
    && /sealed class StudioAnimationValidator : IStudioValidator/.test(cs) && !/UnityEditor\.Animations|\bAnimatorController\s+\w+\s*=|GetComponent<Animator>/.test(cs) && cs.startsWith('#if UNITY_EDITOR')
    && (cs.match(/\{/g) || []).length === (cs.match(/\}/g) || []).length && fs.existsSync(path.join(TPL, 'Assets/Editor/Validators/StudioAnimationValidator.cs.meta')));
}

try {
  controllers();
  spriteClips();
  characters();
  await whole();
  lane();
} catch (err) { ok('V406-99: the script runs to its end', false, err.stack); } finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`V4-06 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
