/** The street as it is drawn: ground, houses, trees, lamps, the five places and the building that grows. Made of code, so no file to load. */
import {
  BoxGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DodecahedronGeometry, Group, type InstancedMesh, Mesh,
  MeshStandardMaterial, PlaneGeometry, type Object3D, SphereGeometry,
} from 'three';
import type { Kit } from '../kit/boot.ts';
import { many, Parts, type Place } from '../kit/scenery.ts';
import { dispose } from '../kit/stage.ts';
import { HOUSES, PLACES, PROPS } from '../sim/map.ts';
import type { State } from '../sim/index.ts';

const M = 0.01; // the rules count centimetres
const WALLS = [0xe9d9b8, 0xd98f6a, 0x9fc3b4, 0xe7b965, 0xb7c7d9, 0xd9a7a0, 0xc9d3a2, 0xe6e1d4];
const TRIMS = [0x7a4a35, 0x3f5f5a, 0x5a4a66, 0x7a5a2c];
const CLOTHS = [0xd9483b, 0x2f7fb8, 0xf0b32e, 0x3f9a6a, 0xe2743a];
export const SIGN = { food: 0xe2743a, home: 0x8a6a4a, care: 0xd9483b, kids: 0xf0b32e, clean: 0x2f8fb0, site: 0x2f6fd0 } as const;

/** The same "chance" at every start: the street looks the same each time. */
const dice = (seed: number) => () => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

export interface Glow {
  lamps: MeshStandardMaterial;
  panes: MeshStandardMaterial;
}

function house(p: Parts, panes: Parts, x: number, z: number, w: number, d: number, i: number) {
  const r = dice(i * 77 + 5);
  const floors = 2 + (i % 3 === 0 ? 1 : 0) + (r() > 0.8 ? 1 : 0);
  const [wall, trim] = [WALLS[i % WALLS.length] ?? 0, TRIMS[i % TRIMS.length] ?? 0];
  const front = z < 0 ? 1 : -1;
  const face = z + (front * d) / 2;
  const tall = 3.1;
  p.box(x, 0, z, w - 0.12, floors * tall, d, wall);
  p.box(x, 0, face + front * 0.05, w - 0.1, 0.55, 0.12, trim);
  for (let f = 0; f < floors; f += 1) {
    p.box(x, (f + 1) * tall - 0.16, face + front * 0.08, w, 0.18, 0.3, 0xf3ead8);
    const n = f ? 3 : 0;
    for (let k = 0; k < n; k += 1) {
      const wx = x + (k - 1) * (w / 3.3);
      p.box(wx, f * tall + 0.95, face + front * 0.03, 1.5, 1.65, 0.12, 0xf7f1e4);
      panes.box(wx, f * tall + 1.05, face + front * 0.08, 1.26, 1.42, 0.08, 0xffffff);
      p.box(wx, f * tall + 0.95, face + front * 0.15, 1.7, 0.09, 0.3, trim);
      if (r() > 0.55) p.box(wx, f * tall + 1.04, face + front * 0.2, 1.3, 0.22, 0.2, 0x5f8f4a);
    }
  }
  // The shop below: a wide window, a door, an awning in stripes.
  panes.box(x - w * 0.14, 0.62, face + front * 0.07, w * 0.52, 1.7, 0.08, 0xffffff);
  p.box(x + w * 0.31, 0, face + front * 0.07, 1.15, 2.35, 0.1, trim);
  const cloth = CLOTHS[Math.floor(r() * CLOTHS.length)] ?? 0;
  for (let k = 0; k < 9; k += 1)
    p.add(new BoxGeometry((w - 0.9) / 9, 0.07, 1.5), k % 2 ? 0xfaf4e6 : cloth, x + (k - 4) * ((w - 0.9) / 9), 2.62, face + front * 0.78, { x: front * 0.3 });
  p.box(x, floors * tall, z, w, 0.32, d + 0.3, 0xf3ead8);
  if (i % 2) p.add(new CylinderGeometry(0.05, w * 0.72, 1.5, 4, 1), 0xb5573c, x, floors * tall + 1.05, z, { y: Math.PI / 4 });
  else p.box(x + 1.6, floors * tall + 0.3, z, 1.1, 1.3, 1.1, 0x8fa3ad).box(x - 2, floors * tall + 0.3, z - 1, 1.5, 0.8, 1, 0xcfc7b6);
}

function placeStand(p: Parts, id: keyof typeof SIGN, x: number, z: number) {
  const back = z < 0 ? -1 : 1;
  const c = SIGN[id];
  if (id === 'site') return;
  p.box(x - 1.5, 0, z + back * 1.05, 0.09, 2.5, 0.09, 0x6a4a34).box(x + 1.5, 0, z + back * 1.05, 0.09, 2.5, 0.09, 0x6a4a34);
  p.add(new BoxGeometry(3.5, 0.08, 1.7), c, x, 2.62, z + back * 0.95, { x: -back * 0.2 });
  p.box(x, 0, z + back * 1.15, 2.7, 0.85, 0.6, 0xc79a63).box(x, 0.85, z + back * 1.15, 2.85, 0.08, 0.75, 0xf3ead8);
  for (let i = 0; i < 5; i += 1)
    p.add(new CylinderGeometry(0.13, 0.1, 0.18, 10), i % 2 ? c : 0xfaf4e6, x - 1.05 + i * 0.52, 1.02, z + back * 1.1);
}

function ground(add: (m: Object3D) => void): Mesh {
  const flat = (w: number, d: number, colour: number, y: number, x = 0, z = 0) => {
    const m = new Mesh(new PlaneGeometry(w, d).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: colour, roughness: 0.95 }));
    m.position.set(x, y, z);
    m.receiveShadow = true;
    add(m);
    return m;
  };
  flat(700, 700, 0x9aa86a, -0.06);
  const walk = flat(110, 17.4, 0xcdbf9f, 0);
  flat(110, 8, 0x5d6068, 0.015);
  const lines = new Parts();
  for (let x = -52; x < 53; x += 4) lines.box(x, 0.02, 0, 1.8, 0.012, 0.14, 0xf2ead2);
  for (const z of [-4.05, 4.05]) lines.box(0, 0, z, 110, 0.09, 0.2, 0xe6dcc2);
  for (let x = -54; x < 55; x += 1.5) for (const z of [-6.6, 6.6]) lines.box(x, 0, z, 0.035, 0.012, 5, 0xb9ab8a);
  for (let i = 0; i < 6; i += 1) lines.box(-1.6 + i * 0.64, 0.02, 0, 0.36, 0.014, 7.4, 0xf2ead2);
  add(lines.mesh(new MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })));
  flat(15.6, 9.6, 0xb08d62, 0.02, 0, -13.2);
  // The canal in the south, with a low rail.
  const water = flat(150, 7, 0x4f8f9a, -0.02, 0, 13.4);
  (water.material as MeshStandardMaterial).roughness = 0.08;
  const rail = new Parts();
  for (let x = -54; x <= 54; x += 3) rail.box(x, 0, 8.95, 0.14, 0.95, 0.14, 0xf3ead8);
  rail.box(0, 0.85, 8.95, 110, 0.09, 0.12, 0x2f6fd0).box(0, 0.45, 8.95, 110, 0.06, 0.08, 0xf3ead8).box(0, -0.1, 9.55, 150, 0.16, 0.7, 0xb9ab8a);
  add(rail.mesh(new MeshStandardMaterial({ vertexColors: true, roughness: 0.8 })));
  return walk;
}

function trees(add: (m: Object3D) => void) {
  const r = dice(9);
  const at: Place[] = PROPS.filter(([, , w]) => w === 90).map(([x, z]) => ({ x: x * M, z: z * M, size: 1 }));
  for (let i = 0; i < 70; i += 1) {
    const side = i % 2 ? 1 : -1;
    at.push({ x: (r() - 0.5) * 130, z: side * (21 + r() * 26), size: 0.9 + r() * 1.1, turn: r() * 6 });
  }
  const trunk = many(new CylinderGeometry(0.1, 0.17, 2.3, 7).translate(0, 1.15, 0), new MeshStandardMaterial({ color: 0x7a5a3e }), at);
  const leaf = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true });
  const greens = [0x5f9a48, 0x74a94e, 0x4f8a4c, 0x8ab356];
  const blobs = at.flatMap((p, i) => [[0, 2.9, 0, 1.25], [0.7, 2.5, 0.3, 0.85], [-0.6, 2.6, -0.35, 0.9]].map(([x = 0, y = 0, z = 0, s = 1]) => ({
    x: p.x + x * (p.size ?? 1), y: y * (p.size ?? 1), z: p.z + z * (p.size ?? 1), size: s * (p.size ?? 1), turn: i + x, colour: greens[i % 4] ?? 0,
  })));
  const crowns = many(new DodecahedronGeometry(1, 1), leaf, blobs);
  const pots = many(new CylinderGeometry(0.42, 0.33, 0.5, 10).translate(0, 0.25, 0), new MeshStandardMaterial({ color: 0xb5673f }), at.slice(0, 4));
  for (const m of [trunk, crowns, pots]) {
    m.castShadow = true;
    add(m);
  }
}

function grass(add: (m: Object3D) => void, share: number): InstancedMesh {
  const r = dice(31);
  const places = Array.from({ length: Math.round(5200 * share) }, () => {
    const side = r() > 0.5 ? 1 : -1;
    return { x: (r() - 0.5) * 120, z: side * (17.8 + r() * r() * 30), size: 0.6 + r() * 0.9, turn: r() * 6, colour: new Color().setHSL(0.2 + r() * 0.08, 0.45, 0.38 + r() * 0.2).getHex() };
  });
  const m = many(new ConeGeometry(0.09, 0.5, 3).translate(0, 0.25, 0), new MeshStandardMaterial({ roughness: 0.9 }), places);
  add(m);
  return m;
}

/** The town behind the first row: plain shapes, the mist does the rest. */
function far(p: Parts) {
  const r = dice(77);
  for (let i = 0; i < 46; i += 1) {
    const [w, h, d] = [6 + r() * 6, 6 + r() * 13, 6 + r() * 6];
    const [x, z] = [(i % 23) * 8 - 88 + r() * 3, -34 - Math.floor(i / 23) * 17 - r() * 8];
    p.box(x, 0, z, w, h, d, WALLS[Math.floor(r() * WALLS.length)] ?? 0).box(x, h, z, w * 0.4, 1.4, d * 0.4, 0xcfc7b6);
    for (let f = 1; f * 3 < h; f += 1) p.box(x, f * 3 - 1.6, z + d / 2 + 0.02, w * 0.82, 1.1, 0.06, 0x7f97a8);
  }
}

function lamps(p: Parts, glow: Parts) {
  for (const x of [-36, -22, -8, 8, 22, 36])
    for (const z of [-4.7, 4.7]) {
      p.box(x, 0, z, 0.13, 3.7, 0.13, 0x3b4450).box(x, 3.62, z + (z < 0 ? 0.4 : -0.4), 0.09, 0.09, 0.9, 0x3b4450);
      glow.add(new SphereGeometry(0.2, 10, 8), 0xffffff, x, 3.5, z + (z < 0 ? 0.8 : -0.8));
    }
  // Little lights from house to house over the road.
  for (const x of [-27, -9, 9, 27])
    for (let k = 0; k <= 16; k += 1) {
      const u = k / 8 - 1;
      glow.add(new SphereGeometry(0.075, 6, 5), 0xffffff, x + u * 1.2, 4.3 + u * u * 1.7, -1.9 + u * 6.4);
    }
}

/** The new building: a tent, then floor by floor. */
export function building(floor: number, vertex: MeshStandardMaterial, panes: MeshStandardMaterial): Group {
  const g = new Group();
  const p = new Parts();
  const w = new Parts();
  const z = -14;
  const blue = 0x2f6fd0;
  if (!floor) {
    p.add(new CylinderGeometry(0.2, 4.4, 2.1, 4, 1), blue, 0, 3.05, z + 2.6, { y: Math.PI / 4 });
    for (const x of [-2.9, 2.9]) for (const k of [-0.3, 5.5]) p.box(x, 0, z + k, 0.1, 2.05, 0.1, 0xe8e2d2);
    p.box(-1, 0, z + 2.6, 2.6, 0.8, 0.8, 0xc79a63).box(1.9, 0, z + 1.4, 1, 0.7, 1, 0xd9b27a).box(1.7, 0.7, z + 1.4, 0.8, 0.6, 0.8, 0xe2c08a);
  }
  const wide = 11;
  for (let f = 0; f < Math.min(floor, 4); f += 1) {
    const y = f * 3.3;
    p.box(0, y, z, wide, 3.3, 8, f % 2 ? 0x5b93dc : 0x4a86d6).box(0, y + 3.12, z + 0.1, wide + 0.5, 0.22, 8.6, 0xf6f1e4);
    for (let k = 0; k < 5; k += 1) {
      const x = (k - 2) * 2.05;
      if (!f && k === 2) {
        p.box(x, 0, z + 4.04, 1.7, 2.6, 0.12, 0xf5b82e).box(x, 2.6, z + 4.5, 2.4, 0.12, 1.2, 0xf6f1e4);
        continue;
      }
      p.box(x, y + 0.85, z + 4.02, 1.45, 1.75, 0.1, 0xf6f1e4);
      w.box(x, y + 0.97, z + 4.06, 1.2, 1.5, 0.08, 0xffffff);
    }
    if (f) p.box(0, y + 0.02, z + 4.45, wide, 0.1, 0.8, 0xe8e2d2).box(0, y + 0.95, z + 4.8, wide, 0.07, 0.07, 0x2b4f8f);
    for (let k = 0; f && k < 22; k += 1) p.box(-wide / 2 + 0.25 + k * 0.5, y + 0.1, z + 4.8, 0.04, 0.85, 0.04, 0x2b4f8f);
  }
  if (floor > 0 && floor < 5) {
    // Scaffold: the next floor is on its way.
    const y = Math.min(floor, 4) * 3.3;
    for (const x of [-5.6, -1.9, 1.9, 5.6]) p.box(x, 0, z + 5.6, 0.09, y + 2.6, 0.09, 0xc79a4a);
    for (let k = 1; k * 2 < y + 2.4; k += 1) p.box(0, k * 2, z + 5.6, 11.4, 0.08, 0.5, 0xd9b27a);
    p.box(2.5, y + 0.2, z, 2.6, 0.7, 1.6, 0xc26a4a);
  }
  if (floor >= 5) {
    const y = 13.2;
    for (let k = 0; k < 6; k += 1) p.box(-4.4 + k * 1.75, y + 0.2, z + 2.2, 1.2, 0.45, 1.8, 0x9a6a44).add(new DodecahedronGeometry(0.62, 1), 0x5f9a48, -4.4 + k * 1.75, y + 0.95, z + 2.2);
    p.add(new CylinderGeometry(0.1, 3, 1.4, 4, 1), 0xf5b82e, 0, y + 3.2, z - 1.6, { y: Math.PI / 4 });
    for (const x of [-1.8, 1.8]) for (const k of [-3.4, 0.2]) p.box(x, y, z + k, 0.12, 2.6, 0.12, 0xf6f1e4);
  }
  g.add(p.mesh(vertex));
  if (floor) g.add(w.mesh(panes));
  return g;
}

export function createStreet(kit: Kit<State>) {
  const { scene } = kit.stage;
  const add = (m: Object3D) => void scene.add(m);
  const vertex = new MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
  const glow: Glow = {
    panes: new MeshStandardMaterial({ color: 0x5d7f95, roughness: 0.12, metalness: 0.35, emissive: 0xffc070, emissiveIntensity: 0 }),
    lamps: new MeshStandardMaterial({ color: 0xfff3d6, emissive: 0xffd28a, emissiveIntensity: 0 }),
  };
  const walk = ground(add);
  const solid = new Parts();
  const panes = new Parts();
  const lights = new Parts();
  HOUSES.forEach(([x, z, w, d], i) => house(solid, panes, x * M, z * M, w * M, d * M, i));
  for (const pl of PLACES) placeStand(solid, pl.id, pl.x * M, pl.z * M);
  for (const [x, z, w, d] of PROPS) if (w !== 90) solid.box(x * M, 0, z * M, w * M, 0.45, d * M, 0x8a6a4a).box(x * M, 0.45, z * M + Math.sign(z) * 0.4, w * M, 0.5, 0.1, 0x8a6a4a);
  far(solid);
  lamps(solid, lights);
  const walls = solid.mesh(vertex);
  scene.add(walls, panes.mesh(glow.panes), lights.mesh(glow.lamps));
  trees(add);
  grass(add, kit.look().density);
  // The places you can help at: a ring on the ground.
  const ring = many(new CircleGeometry(1.35, 40).rotateX(-Math.PI / 2), new MeshStandardMaterial({ transparent: true, opacity: 0.55, roughness: 1 }),
    PLACES.map((p) => ({ x: p.x * M, y: 0.03, z: p.z * M, colour: SIGN[p.id] })));
  add(ring);
  let shown = -1;
  let raised: Group | null = null;
  return {
    /** The meshes a camera must not go through, and the one people walk on. */
    walls, walk, glow,
    building(floor: number) {
      if (floor === shown) return;
      if (raised) dispose(raised);
      raised = building(floor, vertex, glow.panes);
      scene.add(raised);
      shown = floor;
    },
    night(share: number) {
      glow.panes.emissiveIntensity = share * 1.5;
      glow.lamps.emissiveIntensity = 0.1 + share * 3.4;
    },
  };
}
