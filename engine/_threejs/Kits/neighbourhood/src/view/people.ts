/** People made of a few round shapes: they walk, stand, wave and work. One mesh a body part and a colour, shared by everybody. */
import { CapsuleGeometry, Group, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three';

export interface Look {
  shirt: number;
  legs: number;
  skin: number;
  hair: number;
  size?: number;
}
export const LOOKS: Look[] = [
  { shirt: 0xe2743a, legs: 0x3d4a66, skin: 0xb97e58, hair: 0x2a1f1a }, { shirt: 0xf0d9a0, legs: 0x6a4a5a, skin: 0xd9a27a, hair: 0x3a2a20 },
  { shirt: 0x3f9a6a, legs: 0x2f3440, skin: 0x8f5b3e, hair: 0x1a1512 }, { shirt: 0xd9a7c0, legs: 0x4a5a7a, skin: 0xe0b08c, hair: 0x7a4a2a },
  { shirt: 0xf0b32e, legs: 0x5a4636, skin: 0xa86f4c, hair: 0x8a8a8a, size: 0.94 }, { shirt: 0x9fc3e0, legs: 0x3a3a4a, skin: 0xc98f6a, hair: 0x1f1a18, size: 0.7 },
];
export const HERO: Look = { shirt: 0x2f6fd0, legs: 0x38404f, skin: 0xc98f6a, hair: 0x2a1f1a };

const kept = new Map<number, MeshStandardMaterial>();
const paint = (c: number) => {
  let m = kept.get(c);
  if (!m) kept.set(c, (m = new MeshStandardMaterial({ color: c, roughness: 0.8 })));
  return m;
};
const SHAPE = {
  body: new CapsuleGeometry(0.21, 0.42, 5, 14), leg: new CapsuleGeometry(0.085, 0.55, 4, 10).translate(0, -0.34, 0),
  arm: new CapsuleGeometry(0.06, 0.42, 4, 8).translate(0, -0.24, 0), head: new SphereGeometry(0.17, 18, 14),
  hair: new SphereGeometry(0.182, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.55),
  eye: new SphereGeometry(0.022, 6, 6),
};

export class Person {
  readonly at = new Group();
  private readonly legs: Mesh[] = [];
  private readonly arms: Mesh[] = [];
  private readonly top = new Group();
  private stride = 0;
  private pace = 0;

  constructor(look: Look) {
    const put = (shape: keyof typeof SHAPE, colour: number, x: number, y: number, z = 0, to: Group = this.top) => {
      const m = new Mesh(SHAPE[shape], paint(colour));
      m.position.set(x, y, z);
      m.castShadow = true;
      to.add(m);
      return m;
    };
    put('body', look.shirt, 0, 1.05);
    put('head', look.skin, 0, 1.56);
    put('hair', look.hair, 0, 1.585, -0.015).rotation.x = -0.35;
    for (const s of [-1, 1]) {
      put('eye', 0x1a1512, s * 0.062, 1.57, 0.158).castShadow = false;
      this.arms.push(put('arm', look.skin, s * 0.26, 1.28));
      this.legs.push(put('leg', look.legs, s * 0.1, 0.78, 0, this.at));
    }
    this.at.add(this.top);
    this.at.scale.setScalar(look.size ?? 1);
  }
  /** `speed` metres a second; `busy`: hands at work; `turn`: where the person looks, radians. */
  move(seconds: number, speed: number, busy = false, turn?: number): void {
    this.pace += (Math.min(speed / 4, 1) - this.pace) * Math.min(1, seconds * 10);
    this.stride += seconds * (4 + speed * 1.7);
    const swing = Math.sin(this.stride) * this.pace;
    this.legs.forEach((l, i) => (l.rotation.x = (i ? 1 : -1) * swing * 0.85));
    this.arms.forEach((a, i) => (a.rotation.x = busy ? -1.1 + Math.sin(this.stride * 2 + i * 2) * 0.35 : (i ? -1 : 1) * swing * 0.8));
    this.top.position.y = Math.abs(Math.cos(this.stride)) * 0.045 * this.pace + (busy ? Math.sin(this.stride * 2) * 0.015 : 0);
    this.top.rotation.x = this.pace * 0.1 + (busy ? 0.16 : 0);
    if (turn === undefined) return;
    const d = Math.atan2(Math.sin(turn - this.at.rotation.y), Math.cos(turn - this.at.rotation.y));
    this.at.rotation.y += d * Math.min(1, seconds * 12);
  }
}

/** Somebody who walks from place to place. `way` gives the points: from the walking map when there is one, else straight on. */
export class Walker {
  readonly person: Person;
  private path: Vector3[] = [];
  private rest = 0;
  private readonly speed: number;
  private readonly way: (from: Vector3) => Vector3[];
  constructor(look: Look, way: (from: Vector3) => Vector3[], at: Vector3, speed: number) {
    this.way = way;
    this.person = new Person(look);
    this.person.at.position.copy(at);
    this.speed = speed;
  }
  update(seconds: number, avoid: Vector3): void {
    const p = this.person.at.position;
    this.rest -= seconds;
    const to = this.path[0];
    // They stop for you, and look at you.
    const near = p.distanceTo(avoid);
    if (near < 1.1 || this.rest > 0) {
      this.person.move(seconds, 0, false, near < 1.6 ? Math.atan2(avoid.x - p.x, avoid.z - p.z) : undefined);
      return;
    }
    if (!to) {
      this.path = this.way(p);
      this.rest = Math.random() * 3;
      return;
    }
    const [dx, dz] = [to.x - p.x, to.z - p.z];
    const far = Math.hypot(dx, dz);
    if (far < 0.15) {
      this.path.shift();
      return;
    }
    const step = Math.min(far, this.speed * seconds);
    p.x += (dx / far) * step;
    p.z += (dz / far) * step;
    this.person.move(seconds, this.speed, false, Math.atan2(dx, dz));
  }
}
