/** What a camera adds: a soft glow round bright things, and one film look over the whole picture (from The Blue Building). */
import { HalfFloatType, Vector2, WebGLRenderTarget } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { Stage } from './stage.ts';

const FILM = `uniform sampler2D tDiffuse; uniform float exposure, warm, fade; varying vec2 vUv;
vec3 film(vec3 x) { x = max(vec3(0.), x * exposure); return clamp(x * (2.35 * x + .13) / (x * (2.28 * x + .68) + .14), 0., 1.); }
void main() {
  vec3 c = film(texture2D(tDiffuse, vUv).rgb); float l = dot(c, vec3(.2126, .7152, .0722));
  c = mix(vec3(l), c, 1.18);
  c = mix(c * vec3(.97, .99, 1.04), c * vec3(1.03, 1.005, .95), smoothstep(.08, .72, l) * warm);
  c = pow(c, vec3(1. / 2.2)); c = mix(c, c * c * (3. - 2. * c), .2);
  vec2 q = vUv - .5; c *= 1. - dot(q, q) * .24;
  gl_FragColor = vec4(c * (1. - fade), 1.);
}`;
/** The film look alone. The stage uses it as well when this module is off, so the colours are the same without the glow. */
export function filmPass() {
  return new ShaderPass({
    uniforms: { tDiffuse: { value: null }, exposure: { value: 1 }, warm: { value: 1 }, fade: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: FILM,
  });
}

export function createPost(stage: Stage, glowOn: () => boolean, glow = { strength: 0.12, radius: 0.6, above: 1.6 }) {
  const film = filmPass();
  let composer: EffectComposer | null = null;
  const build = () => {
    composer?.dispose();
    const r = stage.renderer;
    const p = r.getPixelRatio();
    composer = new EffectComposer(r, new WebGLRenderTarget(stage.width * p, stage.height * p, { samples: 4, type: HalfFloatType }));
    composer.addPass(new RenderPass(stage.scene, stage.camera));
    if (glowOn()) composer.addPass(new UnrealBloomPass(new Vector2(stage.width / 2, stage.height / 2), glow.strength, glow.radius, glow.above));
    composer.addPass(film);
  };
  build();
  stage.onResize.push(build);
  const u = film.uniforms as Record<string, { value: number }>;
  stage.compose = (seconds) => {
    if (u.exposure) u.exposure.value = stage.time.exposure;
    if (u.warm) u.warm.value = stage.time.high < 20 ? 1 : 0.55;
    composer?.render(seconds);
  };
  return {
    /** 0 shows the game, 1 is black: a change of scene. */
    set fade(v: number) {
      if (u.fade) u.fade.value = v;
    },
  };
}
export type Post = ReturnType<typeof createPost>;
