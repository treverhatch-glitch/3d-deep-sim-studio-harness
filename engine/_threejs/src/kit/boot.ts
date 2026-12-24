/**
 * Starts a game: rules, view and the modules that are on (modules.json). A game gives its rules and its view and gets back `Kit`, where
 * `kit.physics`, `kit.nav` and the other modules are there only when they are on. Only this file loads a module: game code asks the kit
 * for it, so turning one off never breaks an import, and leaves its library out of the build.
 */
import './style.css';
import type { Rules, Tuning } from '../sim/rules.ts';
import type { AudioPart } from './audio.ts';
import type { Bvh } from './bvh.ts';
import { type Controls, createInput, type Input, type Read } from './input.ts';
import { createLoop, type Loop } from './loop.ts';
import type { Nav, Walker } from './nav.ts';
import type { Physics } from './physics.ts';
import { LOOKS, type Look, type QualityPart } from './quality.ts';
import type { Saves } from './save.ts';
import { clean, type SettingsPart } from './settings.ts';
import { Stage } from './stage.ts';
import type { createStream } from './stream.ts';
import type { Table, TextPart } from './text.ts';
import { createUi, el, settingRows, type Ui } from './ui.ts';
import type { Mesh } from 'three';

export interface View<State> {
  /** After every tick of the rules: remember where things were, start a sound. */
  tick?(state: State): void;
  /** Every frame. `share`: how far between the last tick and the next, 0 to 1. */
  draw(state: State, share: number, seconds: number): void;
  /** A new game began or a saved one was opened: nothing on the screen may be left over. */
  reset?(state: State): void;
}
export interface Kit<State> {
  stage: Stage;
  input: Input;
  ui: Ui;
  loop: Loop;
  look(): Look;
  t(key: string, values?: Record<string, string | number>): string;
  calm(): boolean;
  /** Opens a card the player answers; the game waits. */
  save?: Saves<State>;
  settings?: SettingsPart;
  audio?: AudioPart;
  bvh?: Bvh;
  physics?: Physics;
  /** Makes the walking map of these meshes. */
  nav?: (meshes: Mesh[], walker?: Walker) => Promise<Nav>;
  stream?: typeof createStream;
}
export interface Game<State, Input> {
  id: string;
  version: number;
  migrate?: Record<number, (state: any) => unknown>;
  rules: Rules<State, Input>;
  tuning: Tuning;
  controls: Controls;
  /** The first new game of a visit; the ones after it are drawn. */
  seed?: number;
  texts: Record<string, Table>;
  /** What the player did since the last tick, as one input of the rules. */
  read(did: Read, state: State): Input;
  view(kit: Kit<State>): Promise<View<State>> | View<State>;
}
const AUTO = 'auto';
const SAVE_EVERY_S = 20;

/** A start that failed says so on the screen, and in the console for whoever fixes it. */
function fault(ui: HTMLElement, why: unknown): never {
  console.error(why);
  const gl = document.createElement('canvas').getContext('webgl2');
  ui.append(el('div', 'kit-fault', gl ? 'The game could not start. Please reload the page.' : 'This browser cannot show 3D here. Please try a current Chrome, Edge, Safari or Firefox.'));
  throw why;
}

/**
 * A library a page may not be allowed to start (a host that blocks WebAssembly): players get the game without it, as when the module is
 * off. The studio's own build stops instead, so no check passes on a game that lacks something.
 */
async function allowed<T>(name: string, make: () => Promise<T>): Promise<T | undefined> {
  try {
    return await make();
  } catch (e) {
    if (STUDIO_BRIDGE) throw e;
    console.warn(`${name} cannot run here: the game goes on without it (${String(e)})`);
    return undefined;
  }
}

async function parts<State, I>(game: Game<State, I>, stage: Stage, root: HTMLElement) {
  const settings = MODULES.settings ? (await import('./settings.ts')).createSettings(game.id) : undefined;
  const values = settings?.values ?? clean(null);
  const text: TextPart | undefined = MODULES.text
    ? (await import('./text.ts')).createText(game.texts, values.language || navigator.language) : undefined;
  const first = game.texts.en ?? {};
  const t = (key: string, v: Record<string, string | number> = {}) =>
    text?.t(key, v) ?? (first[key] ?? key).replace(/\{(\w+)\}/g, (w, n: string) => String(v[n] ?? w));
  let look: Look = LOOKS.medium;
  const audio = MODULES.audio ? (await import('./audio.ts')).createAudio() : undefined;
  const quality: QualityPart | undefined = MODULES.quality
    ? (await import('./quality.ts')).createQuality(() => values.quality, (l, scale) => {
      look = l;
      stage.setLook(l, scale);
    }) : undefined;
  if (quality) quality.apply();
  else stage.setLook(look, 1);
  // The film look belongs to the picture, so "post" off leaves out only the glow.
  const { createPost } = await import('./post.ts');
  createPost(stage, () => MODULES.post && look.post);
  settings?.watch((s) => {
    audio?.levels(s);
    text?.use(s.language || navigator.language);
    document.documentElement.style.setProperty('--size', String(s.textSize));
    document.documentElement.lang = text?.language ?? 'en';
  });
  const physics = MODULES.physics ? await allowed('physics', async () => (await import('./physics.ts')).createPhysics()) : undefined;
  const nav = MODULES.nav ? await allowed('nav', async () => (await import('./nav.ts')).openNav()) : undefined;
  let level = values.quality;
  settings?.watch((s) => {
    if (s.quality !== level) quality?.apply();
    level = s.quality;
  });
  const kit: Omit<Kit<State>, 'loop'> = {
    stage, t, input: createInput(game.controls, { touch: MODULES.touch, gamepad: MODULES.gamepad }, root, t),
    ui: createUi(root, t), look: () => look, calm: () => values.calm,
    ...(settings && { settings }),
    ...(audio && { audio }),
    ...(MODULES.save && { save: (await import('./save.ts')).createSaves<State>({ game: game.id, version: game.version, migrate: game.migrate ?? {} }) }),
    ...(MODULES.bvh && { bvh: (await import('./bvh.ts')).createBvh() }),
    ...(physics && { physics }),
    ...(nav && { nav }),
    ...(MODULES.stream && { stream: (await import('./stream.ts')).createStream }),
  };
  return { kit, text, quality };
}

export async function start<State, I>(game: Game<State, I>): Promise<void> {
  const root = document.querySelector<HTMLElement>('#ui') ?? document.body;
  try {
    await run(game, root);
  } catch (e) {
    fault(root, e);
  }
}

async function run<State, I>(game: Game<State, I>, root: HTMLElement): Promise<void> {
  const { rules, tuning } = game;
  const stage = new Stage(document.querySelector<HTMLCanvasElement>('#game') as HTMLCanvasElement);
  const { kit: some, text, quality } = await parts(game, stage, root);
  let first = game.seed;
  const fresh = () => {
    const seed = first ?? Math.floor(Math.random() * 1e6);
    first = undefined;
    return rules.create(seed, tuning);
  };
  let state = rules.create(1, tuning);
  let began = false;
  let ticks = 0;
  let view: View<State>;
  let ended = false;
  const step = (input: I) => {
    if (rules.outcome(state)) return;
    rules.step(state, input, tuning);
    ticks += 1;
    view.tick?.(state);
    if (some.save && ticks % (rules.ticksPerSecond * SAVE_EVERY_S) === 0) some.save.write(AUTO, state);
  };
  const loop = createLoop({
    ticksPerSecond: rules.ticksPerSecond,
    tick: () => step(game.read(some.input.read(), state)),
    draw(share, seconds) {
      some.physics?.step(seconds);
      view.draw(state, share, seconds);
      stage.draw(seconds);
      if (began && !ended && rules.outcome(state)) void end();
    },
    frame: (ms) => quality?.frame(ms),
  });
  const kit: Kit<State> = { ...some, loop };
  const begin = (s: State) => {
    state = s;
    ended = false;
    began = true;
    kit.input.clear();
    view.reset?.(state);
    loop.pause(false);
  };
  const { t, ui } = kit;
  const end = async () => {
    ended = true;
    kit.save?.remove(AUTO);
    await ui.ask(t(`end.${rules.outcome(state)}`), t(`end.${rules.outcome(state)}.text`), [{ id: 'again', label: t('menu.again') }]);
    begin(fresh());
  };
  const rows = () => (kit.settings ? settingRows(t, kit.settings, text, { audio: MODULES.audio, quality: MODULES.quality }) : []);
  const menu = async () => {
    if (ui.asking || !began) return;
    loop.pause(true);
    kit.save?.write(AUTO, state);
    const said = await ui.ask(t('menu.paused'), '', [{ id: 'on', label: t('menu.resume') }, { id: 'new', label: t('menu.new') }], rows());
    if (said === 'new') begin(fresh());
    else loop.pause(false);
  };
  view = await game.view(kit);
  stage.resize();
  addMenu(root, t, menu);
  // A phone that puts the page away may never come back to it.
  document.addEventListener('visibilitychange', () => document.hidden && began && !ended && kit.save?.write(AUTO, state));
  loop.start();
  if (STUDIO_BRIDGE) await bridge();
  loop.pause(true);
  const old = kit.save?.read(AUTO);
  const text2 = [t('title.text'), kit.save && !kit.save.lasting ? t('title.notkept') : ''].join('\n');
  const said = await ui.ask(t('title'), text2, [...(old ? [{ id: 'go', label: t('menu.continue') }] : []), { id: 'new', label: t('menu.new') }], rows());
  begin(said === 'go' && old ? old.state : fresh());

  async function bridge() {
    (await import('./bridge.ts')).openBridge({
      ready: true,
      modules: MODULES_ON,
      state: () => JSON.parse(JSON.stringify(state)) as unknown,
      stats: () => {
        const { render, memory } = stage.renderer.info;
        return { draws: render.calls, triangles: render.triangles, geometries: memory.geometries, textures: memory.textures, tick: ticks };
      },
      tick(n, input) {
        for (let i = 0; i < n; i += 1) step((input ?? game.read(kit.input.read(), state)) as I);
        loop.hand(0);
      },
      autoplay(n) {
        for (let i = 0; i < n; i += 1) step(rules.policy(state, tuning));
        view.reset?.(state); // the camera is where the player is, and not on its way there
        loop.hand(0, 0);
      },
      press: (a) => kit.input.press(a),
      outcome: () => rules.outcome(state),
      save: () => kit.save?.write(AUTO, state) ?? false,
      load() {
        const s = kit.save?.read(AUTO);
        if (s) begin(s.state);
        return Boolean(s);
      },
    });
  }
}

function addMenu(root: HTMLElement, t: Kit<unknown>['t'], open: () => Promise<void>) {
  const b = el('button', 'kit-menu', '☰');
  b.type = 'button';
  b.setAttribute('aria-label', t('menu.open'));
  b.onclick = () => void open();
  root.append(b);
  addEventListener('keydown', (e) => {
    if (e.code === 'Escape' || e.code === 'KeyP') void open();
  });
}
