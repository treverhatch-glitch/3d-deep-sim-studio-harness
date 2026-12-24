/**
 * What every scene needs: the renderer, a camera, a sky, a sun whose shadows follow the player, mist, and the time of day. The look
 * (seven times of day, one sun, a sky that lights the shadows) comes from the studio's own game The Blue Building.
 */
import {
  BackSide, Color, DirectionalLight, Fog, HemisphereLight, Material, Matrix4, Mesh, NoToneMapping, type Object3D, PCFShadowMap,
  PerspectiveCamera, PMREMGenerator, Raycaster, Scene, ShaderMaterial, SphereGeometry, Texture, Vector2, Vector3, WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import type { Look } from './quality.ts';

export interface Time {
  /** The sun: how high and from where, degrees; its colour and strength. */
  high: number; from: number; sun: number; strength: number;
  /** The sky from the top down, and the light it and the ground throw into the shadows. */
  top: number; mid: number; low: number; sky: number; ground: number; fill: number;
  mist: number; near: number; exposure: number;
  /** 0 by day, 1 at night: lamps and windows. */
  night: number;
}
export const TIMES = {
  dawn: { high: 9, from: 38, sun: 0xffb27a, strength: 1.9, top: 0x3d63a0, mid: 0x9db4d2, low: 0xf4c9a4, sky: 0x9fb6dc, ground: 0x7a6a5c, fill: 2.4, mist: 0xd9c0b8, near: 30, exposure: 1.08, night: 0.75 },
  morning: { high: 31, from: 52, sun: 0xffd596, strength: 4.1, top: 0x2f86d8, mid: 0x86c6ee, low: 0xffe9c8, sky: 0xb4d2f6, ground: 0xb89a78, fill: 2.5, mist: 0xd3e3ea, near: 60, exposure: 0.95, night: 0 },
  midday: { high: 60, from: 20, sun: 0xffefd0, strength: 4.3, top: 0x2380dc, mid: 0x7cc4f0, low: 0xe2f1f4, sky: 0xbedcf8, ground: 0xb8a07e, fill: 2.5, mist: 0xcfe5f0, near: 80, exposure: 0.82, night: 0 },
  afternoon: { high: 36, from: -138, sun: 0xffe0ac, strength: 4.1, top: 0x2f86d4, mid: 0x8ccaec, low: 0xffecce, sky: 0xb6d4f4, ground: 0xb89a74, fill: 2.6, mist: 0xdbe3e0, near: 60, exposure: 0.95, night: 0 },
  golden: { high: 15, from: -158, sun: 0xffa254, strength: 4.6, top: 0x47619f, mid: 0xc3a5a8, low: 0xffc07c, sky: 0xa9add6, ground: 0x8f6a4c, fill: 2.4, mist: 0xe6bc9c, near: 40, exposure: 1.02, night: 0.35 },
  evening: { high: 5, from: -150, sun: 0xff8a5a, strength: 1, top: 0x1d2c5c, mid: 0x5b5a88, low: 0xe59a72, sky: 0x6f7fc0, ground: 0x5a4a48, fill: 2.2, mist: 0x8a7a90, near: 25, exposure: 1.2, night: 1 },
  night: { high: 38, from: 60, sun: 0x93a9e6, strength: 0.6, top: 0x0a1330, mid: 0x1b2850, low: 0x3b4470, sky: 0x4a5f9c, ground: 0x3a3640, fill: 2.1, mist: 0x2c3558, near: 25, exposure: 1.38, night: 1.1 },
} satisfies Record<string, Time>;
export type TimeName = keyof typeof TIMES;
const COLOURS = new Set(['sun', 'top', 'mid', 'low', 'sky', 'ground', 'mist']);

/** Between two times of day: 0 is all `a`, 1 is all `b`. */
export function between(a: Time, b: Time, share: number): Time {
  const out: Record<string, number> = {};
  for (const k of Object.keys(a) as (keyof Time)[]) {
    if (COLOURS.has(k)) out[k] = new Color(a[k]).lerp(new Color(b[k]), share).getHex();
    // The sun never runs round the back of the world: between two far sides it changes over at the middle.
    else if (k === 'from' && Math.abs(b.from - a.from) > 90) out[k] = share < 0.5 ? a.from : b.from;
    else out[k] = a[k] + (b[k] - a[k]) * share;
  }
  return out as unknown as Time;
}

const SKY = `varying vec3 way; uniform vec3 top, mid, low, sunWay, sun; uniform float night;
float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
void main() {
  vec3 d = normalize(way); float y = max(d.y, 0.);
  vec3 c = mix(low, mid, smoothstep(0., .22, y)); c = mix(c, top, smoothstep(.14, .85, y));
  float s = max(dot(d, sunWay), 0.);
  c += sun * (pow(s, 6.) * .1 + pow(s, 60.) * .22 + smoothstep(.9996, .9998, s) * 8. * (1. - min(night, 1.)));
  if (night > .5) { vec2 g = floor(d.xz / (d.y + .3) * 160.); c += step(.9965, h(g)) * smoothstep(.1, .4, d.y) * (night - .5); }
  gl_FragColor = vec4(c, 1.);
}`;

export class Stage {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(50, 1.6, 0.1, 900);
  readonly sun = new DirectionalLight(0xffffff, 4);
  readonly sky = new HemisphereLight(0xffffff, 0x888888, 1);
  time: Time = TIMES.morning;
  width = 1;
  height = 1;
  /** Drawn instead of the plain scene when something sits over it (post.ts). */
  compose: ((seconds: number) => void) | null = null;
  onResize: (() => void)[] = [];
  private readonly dome: Mesh;
  private readonly look = { shadowReach: 30, scale: 1, pixels: 1 };
  private readonly sunWay = new Vector3(0, 1, 0);
  private readonly pmrem: PMREMGenerator;
  private env: WebGLRenderTarget | null = null;
  private readonly rays = new Raycaster();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.info.autoReset = false;
    this.pmrem = new PMREMGenerator(this.renderer);
    const u = { top: new Color(), mid: new Color(), low: new Color(), sunWay: new Vector3(), sun: new Color(), night: 0 };
    this.dome = new Mesh(new SphereGeometry(600, 32, 16), new ShaderMaterial({
      side: BackSide, depthWrite: false, fog: false, fragmentShader: SKY,
      uniforms: Object.fromEntries(Object.entries(u).map(([k, value]) => [k, { value }])),
      vertexShader: 'varying vec3 way; void main() { way = position; vec4 q = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.); gl_Position = q.xyww; }',
    }));
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -10;
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.035;
    this.scene.add(this.dome, this.sun, this.sun.target, this.sky);
    this.scene.fog = new Fog(0xffffff, 60, 260);
    this.setTime(TIMES.morning);
    addEventListener('resize', () => this.resize());
  }

  setLook(look: Look, scale: number): void {
    const s = this.sun.shadow;
    if (s.mapSize.x !== look.shadow) {
      s.mapSize.set(look.shadow, look.shadow);
      s.map?.dispose();
      s.map = null;
    }
    Object.assign(this.look, { scale, pixels: look.pixels });
    this.far = look.far;
    this.resize();
  }
  /** How far things are drawn; the mist closes there. */
  set far(metres: number) {
    this.camera.far = metres * 3;
    (this.scene.fog as Fog).far = metres;
    this.camera.updateProjectionMatrix();
  }

  resize(): void {
    this.width = innerWidth;
    this.height = innerHeight;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, this.look.pixels) * this.look.scale);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / Math.max(1, this.height);
    this.camera.updateProjectionMatrix();
    for (const f of this.onResize) f();
  }

  setTime(t: Time): void {
    this.time = t;
    const [e, a] = [(t.high * Math.PI) / 180, (t.from * Math.PI) / 180];
    this.sunWay.set(-Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
    this.sun.color.set(t.sun);
    this.sun.intensity = t.strength;
    this.sky.color.set(t.sky);
    this.sky.groundColor.set(t.ground);
    this.sky.intensity = t.fill * 0.55;
    const fog = this.scene.fog as Fog;
    fog.color.set(t.mist);
    fog.near = t.near;
    const u = (this.dome.material as ShaderMaterial).uniforms;
    for (const k of ['top', 'mid', 'low'] as const) (u[k]?.value as Color).set(t[k]);
    (u.sunWay?.value as Vector3).copy(this.sunWay);
    (u.sun?.value as Color).set(t.sun).multiplyScalar(Math.min(1.2, t.strength * 0.3));
    if (u.night) u.night.value = t.night;
    this.light();
  }
  /** The sky as light on everything smooth. Only a new time of day needs a new one. */
  private light(): void {
    const alone = new Scene();
    const dome = this.dome.clone();
    dome.scale.setScalar(0.1);
    dome.material = new ShaderMaterial({
      side: BackSide, uniforms: (this.dome.material as ShaderMaterial).uniforms, fragmentShader: SKY,
      vertexShader: 'varying vec3 way; void main() { way = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    });
    alone.add(dome);
    const next = this.pmrem.fromScene(alone, 0.02, 0.1, 100);
    this.env?.dispose();
    (dome.material as Material).dispose();
    this.env = next;
    this.scene.environment = next.texture;
    this.scene.environmentIntensity = 0.45;
  }

  /** The shadows stay round this place. They move in whole points of the shadow map, so no edge swims. */
  focus(p: { x: number; z: number }, reach = this.look.shadowReach): void {
    const c = this.sun.shadow.camera;
    if (c.right !== reach) {
      Object.assign(c, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 160 });
      c.updateProjectionMatrix();
    }
    const point = (reach * 2) / this.sun.shadow.mapSize.x;
    const turn = new Matrix4().lookAt(this.sunWay, new Vector3(), new Vector3(0, 1, 0));
    const at = new Vector3(p.x, 0, p.z).applyMatrix4(turn.clone().invert());
    at.x = Math.round(at.x / point) * point;
    at.y = Math.round(at.y / point) * point;
    at.applyMatrix4(turn);
    this.sun.target.position.copy(at);
    this.sun.position.copy(at).addScaledVector(this.sunWay, 80);
  }

  /** What is under a place on the screen: the nearest hit in `among`, or null. */
  pick(x: number, y: number, among: Object3D[]) {
    this.rays.setFromCamera(new Vector2((x / this.width) * 2 - 1, 1 - (y / this.height) * 2), this.camera);
    return this.rays.intersectObjects(among, true)[0] ?? null;
  }
  /** How far a line gets from one place towards another before something is in its way; the whole way when nothing is. */
  clear(from: Vector3, to: Vector3, among: Object3D[]): number {
    const way = to.clone().sub(from);
    const far = way.length();
    this.rays.set(from, way.normalize());
    this.rays.far = far;
    const hit = this.rays.intersectObjects(among, true)[0];
    this.rays.far = Infinity;
    return hit ? hit.distance : far;
  }

  draw(seconds: number): void {
    this.renderer.info.reset();
    if (this.compose) this.compose(seconds);
    else this.renderer.render(this.scene, this.camera);
  }
}

/** Gives back the memory of a part of the world and takes it out of the scene. `shared`: materials and textures others still use. */
export function dispose(root: Object3D, { shared = true } = {}): void {
  root.traverse((o) => {
    const m = o as Mesh;
    m.geometry?.dispose();
    if (shared || !m.material) return;
    for (const mat of [m.material].flat()) {
      for (const v of Object.values(mat)) if (v instanceof Texture) v.dispose();
      mat.dispose();
    }
  });
  root.removeFromParent();
}
