/** What the player sees of the neighbourhood. It reads the state of the rules and never changes it. */
import { BoxGeometry, Color, IcosahedronGeometry, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three';
import type { Kit, View } from '../kit/boot.ts';
import { between, TIMES, type TimeName } from '../kit/stage.ts';
import { HOUSES, NEEDS, PLACES, PROPS } from '../sim/map.ts';
import { FLOORS, placeAt, priceOf, type State } from '../sim/index.ts';
import type { Tuning } from '../sim/rules.ts';
import { HERO, LOOKS, Person, Walker } from './people.ts';
import { createStreet } from './street.ts';

const M = 0.01;
/** The day as a string of lights; each lasts as long as the others. */
const DAY: TimeName[] = ['dawn', 'morning', 'midday', 'afternoon', 'golden', 'evening'];
const LIGHT_STEPS = 48;

/** The light of a moment: 1 is the first tick of a day, 0 the last. */
export function lightAt(left: number) {
  const u = Math.min(0.9999, Math.max(0, 1 - left)) * (DAY.length - 1);
  const i = Math.floor(u);
  return between(TIMES[DAY[i] ?? 'morning'], TIMES[DAY[i + 1] ?? 'evening'], u - i);
}

async function crowd(kit: Kit<State>, street: ReturnType<typeof createStreet>): Promise<Walker[]> {
  const nav = kit.nav ? await kit.nav([street.walk, street.walls]) : null;
  const somewhere = () => new Vector3((Math.random() - 0.5) * 84, 0, (Math.random() > 0.5 ? 1 : -1) * (4.9 + Math.random() * 1.2));
  const way = (from: Vector3) => {
    const to = somewhere();
    const path = nav?.path(from, to) ?? [];
    // Without a map: along their own pavement, which is free from end to end.
    return path.length ? path : [new Vector3(to.x, 0, from.z)];
  };
  const n = Math.round(16 * kit.look().density);
  return Array.from({ length: n }, (_, i) => {
    const w = new Walker(LOOKS[i % LOOKS.length] ?? HERO, way, somewhere(), 1 + Math.random() * 0.5);
    kit.stage.scene.add(w.person.at);
    return w;
  });
}

/** Balls and boxes to bump into: only here because it is fun, and only when physics is on. */
function toys(kit: Kit<State>) {
  const physics = kit.physics;
  if (!physics) return null;
  physics.fixed({ box: [120, 1, 60] }, { x: 0, y: -0.5, z: 0 });
  for (const [x, z, w, d] of [...HOUSES, ...PROPS]) physics.fixed({ box: [w * M, 6, d * M] }, { x: x * M, y: 3, z: z * M });
  const colours = [0xf0b32e, 0xd9483b, 0x2f8fb0, 0x3f9a6a];
  for (let i = 0; i < 10; i += 1) {
    const ball = i % 2 === 0;
    const m = new Mesh(ball ? new SphereGeometry(0.24, 20, 14) : new BoxGeometry(0.5, 0.5, 0.5), new MeshStandardMaterial({ color: colours[i % 4], roughness: 0.6 }));
    m.castShadow = true;
    m.position.set(i < 6 ? 5 + (i % 3) * 0.52 : -20 + i * 4, i < 6 ? 0.3 + Math.floor(i / 3) * 0.55 : 0.5, i < 6 ? -6 : 3 - (i % 3) * 3);
    kit.stage.scene.add(m);
    physics.loose(m, ball ? { ball: 0.24 } : { box: [0.5, 0.5, 0.5] }, { density: 0.25, bounce: ball ? 0.7 : 0.1 });
  }
  const hero = physics.pusher({ capsule: [1, 0.36] }, { x: 0, y: 0.9, z: 2 });
  return (x: number, z: number) => hero.setNextKinematicTranslation({ x, y: 0.9, z });
}

export async function createView(kit: Kit<State>, tuning: Tuning): Promise<View<State>> {
  const { stage, ui, t } = kit;
  const street = createStreet(kit);
  kit.bvh?.index(street.walls);
  const walkers = await crowd(kit, street);
  const push = toys(kit);
  const hero = new Person(HERO);
  stage.scene.add(hero.at);
  const gift = new MeshStandardMaterial({ color: 0xffcf5c, emissive: new Color(0xffa52e), emissiveIntensity: 0.5, roughness: 0.35 });
  const gifts = Array.from({ length: tuning.Gifts ?? 0 }, () => {
    const m = new Mesh(new IcosahedronGeometry(0.22, 0), gift);
    m.castShadow = true;
    stage.scene.add(m);
    return m;
  });
  const was = new Vector3();
  const now = new Vector3();
  const look = new Vector3(0, 1.2, 0);
  let heard = 0;
  let lit = -1;
  let seconds = 0;

  const sound = (what: string) => {
    const a = kit.audio;
    if (what === 'found') a?.tone({ from: 880, to: 1320, seconds: 0.16, loud: 0.22 });
    else if (what.startsWith('help')) [523, 659, 784].forEach((f, i) => setTimeout(() => a?.tone({ from: f, seconds: 0.3, shape: 'triangle', loud: 0.25 }), i * 90));
    else if (what === 'floor') [392, 523, 659, 784, 1047].forEach((f, i) => setTimeout(() => a?.tone({ from: f, seconds: 0.5, shape: 'triangle', loud: 0.3 }), i * 130));
    else if (what === 'tired') a?.tone({ from: 220, to: 150, seconds: 0.25, shape: 'triangle', loud: 0.2 });
  };
  const place = (s: State) => {
    was.copy(now);
    now.set(s.x * M, 0, s.z * M);
  };
  const words = (s: State) => {
    ui.line('day', t('hud.day', { day: s.day, last: tuning.LastDay ?? 0 }));
    ui.line('energy', t('hud.energy', { n: s.energy }));
    ui.line('fund', t('hud.fund', { n: s.fund, of: priceOf(s.floor, tuning) }));
    for (const n of NEEDS) ui.line(n, t(`need.${n}`, { n: s.needs[n] }));
    const at = placeAt(s, tuning.Reach ?? 0);
    ui.hint(s.over || !at ? '' : t(s.work.done ? 'hint.busy' : `hint.${at.id}`));
  };
  return {
    tick(s) {
      place(s);
      for (const n of s.news.filter((x) => x.id > heard)) {
        heard = n.id;
        sound(n.what);
        if (n.what !== 'day' || s.weather !== 'clear') ui.news(t(n.what === 'day' ? `weather.${s.weather}` : `news.${n.what}`, { n: n.n }));
      }
    },
    reset(s) {
      place(s);
      was.copy(now);
      look.copy(now).setY(1.2);
      heard = s.news.at(-1)?.id ?? 0;
      lit = -1;
    },
    draw(s, share, dt) {
      seconds += dt;
      const p = hero.at.position.lerpVectors(was, now, share);
      const [dx, dz] = [now.x - was.x, now.z - was.z];
      const speed = Math.hypot(dx, dz) * 30;
      const at = PLACES.find((x) => x.id === s.work.at);
      hero.move(dt, speed, Boolean(at), at ? Math.atan2(0, at.z < 0 ? -1 : 1) : speed > 0.1 ? Math.atan2(dx, dz) : undefined);
      push?.(p.x, p.z);
      for (const w of walkers) w.update(dt, p);
      gifts.forEach((m, i) => {
        const g = s.gifts[i];
        m.visible = Boolean(g);
        if (g) m.position.set(g.x * M, kit.calm() ? 0.5 : 0.5 + Math.sin(seconds * 2.5 + i) * 0.09, g.z * M);
        m.rotation.y = seconds * 1.4 + i;
      });
      street.building(s.floor);
      const left = s.clock / (tuning.DayTicks ?? 1);
      if (Math.round(left * LIGHT_STEPS) !== lit) {
        lit = Math.round(left * LIGHT_STEPS);
        const light = lightAt(lit / LIGHT_STEPS);
        stage.setTime(light);
        street.night(light.night);
      }
      // The camera looks along the street from a little above, and comes nearer when a house is in its way.
      const tall = stage.camera.aspect < 1;
      look.lerp(now.set(p.x, 1.2, p.z), Math.min(1, dt * 6));
      now.set(s.x * M, 0, s.z * M);
      const eye = new Vector3(look.x, look.y + (tall ? 7.5 : 5), look.z + (tall ? 13 : 10.5));
      const free = stage.clear(look, eye, [street.walls]);
      eye.sub(look).setLength(Math.max(3, Math.min(eye.length(), free - 0.4))).add(look);
      stage.camera.position.lerp(eye, dt ? Math.min(1, dt * 8) : 1);
      stage.camera.lookAt(look.x, look.y + 1.1, look.z - 2.5);
      stage.focus(p);
      words(s);
    },
  };
}
export { FLOORS };
