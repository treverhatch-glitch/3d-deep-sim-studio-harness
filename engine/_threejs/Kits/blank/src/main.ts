/** A new game: a field, a hero, five lights. Everything the kit has is ready: `kit.physics`, `kit.nav`, `kit.audio`, … (modules.json). */
import { CapsuleGeometry, IcosahedronGeometry, Mesh, MeshStandardMaterial, PlaneGeometry, Vector3 } from 'three';
import { start } from './kit/boot.ts';
import game from './game.json';
import rules, { FIELD, type Input, type State } from './sim/index.ts';
import tuning from './sim/tuning.json';
import en from './text/en.json';

const M = 0.01;
document.title = game.title;

void start<State, Input>({
  id: game.id,
  seed: game.seed,
  version: 1,
  rules,
  tuning,
  texts: { en: { ...en, title: game.title } },
  controls: { actions: {} },
  read: (did) => ({ x: did.x, z: did.z }),
  view(kit) {
    const { scene, camera } = kit.stage;
    const ground = new Mesh(new PlaneGeometry(FIELD * 2.4 * M, FIELD * 2.4 * M).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: 0x86a860, roughness: 0.95 }));
    ground.receiveShadow = true;
    const hero = new Mesh(new CapsuleGeometry(0.35, 0.9, 6, 18), new MeshStandardMaterial({ color: 0x2f6fd0, roughness: 0.6 }));
    hero.castShadow = true;
    const glow = new MeshStandardMaterial({ color: 0xffcf5c, emissive: 0xffa52e, emissiveIntensity: 1.2 });
    const lights = Array.from({ length: tuning.Lights }, () => new Mesh(new IcosahedronGeometry(0.35, 1), glow));
    scene.add(ground, hero, ...lights);
    const was = new Vector3();
    const now = new Vector3();
    let found = 0;
    const place = (s: State) => {
      was.copy(now);
      now.set(s.x * M, 0.8, s.z * M);
    };
    return {
      tick(s) {
        place(s);
        if (s.found > found) kit.audio?.tone({ from: 660, to: 990, seconds: 0.2 });
        found = s.found;
      },
      reset(s) {
        place(s);
        was.copy(now);
        found = s.found;
      },
      draw(s, share) {
        hero.position.lerpVectors(was, now, share);
        lights.forEach((m, i) => {
          const l = s.lights[i];
          m.visible = Boolean(l);
          if (l) m.position.set(l.x * M, 0.7, l.z * M);
        });
        camera.position.set(hero.position.x, 9, hero.position.z + 11);
        camera.lookAt(hero.position);
        kit.stage.focus(hero.position);
        kit.ui.line('left', kit.t('hud.left', { n: Math.ceil(s.left / rules.ticksPerSecond) }));
        kit.ui.line('found', kit.t('hud.found', { n: s.found, of: tuning.Lights }));
      },
    };
  },
});
