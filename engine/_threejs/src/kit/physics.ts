/**
 * Rapier: things that fall, roll and push each other. It moves what is seen, in steps of one length. When physics decides who wins (a
 * driving game), the rules own a world of their own; this one is for the picture, and the rules never read it.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import type { Mesh, Object3D } from 'three';
import { Quaternion, Vector3 } from 'three';

export type Shape = { box: [number, number, number] } | { ball: number } | { capsule: [number, number] };
const HZ = 60;
const MOST_STEPS = 4;
const shapeOf = (s: Shape) =>
  'box' in s ? RAPIER.ColliderDesc.cuboid(s.box[0] / 2, s.box[1] / 2, s.box[2] / 2)
    : 'ball' in s ? RAPIER.ColliderDesc.ball(s.ball)
      : RAPIER.ColliderDesc.capsule(s.capsule[0] / 2, s.capsule[1]);

export async function createPhysics(gravity = -9.81) {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: gravity, z: 0 });
  world.timestep = 1 / HZ;
  const moving = new Map<number, { body: RAPIER.RigidBody; seen: Object3D; was: Vector3; turn: Quaternion }>();
  let left = 0;
  const q = new Quaternion();
  const v = new Vector3();
  return {
    /** The library itself, for a joint, a vehicle or a query this file has no word for. */
    lib: RAPIER,
    world,
    get moving() {
      return moving.size;
    },
    /** A wall, a floor, a house: it never moves. */
    fixed(shape: Shape, at: { x: number; y: number; z: number }, turnY = 0): RAPIER.Collider {
      q.setFromAxisAngle(v.set(0, 1, 0), turnY);
      return world.createCollider(shapeOf(shape).setTranslation(at.x, at.y, at.z).setRotation(q));
    },
    /** The exact shape of a mesh that never moves: ground, a bridge. */
    ground(mesh: Mesh): RAPIER.Collider {
      mesh.updateWorldMatrix(true, false);
      const p = mesh.geometry.getAttribute('position');
      const points = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i += 1) v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).toArray(points, i * 3);
      const index = mesh.geometry.index ? Uint32Array.from(mesh.geometry.index.array) : Uint32Array.from({ length: p.count }, (_, i) => i);
      return world.createCollider(RAPIER.ColliderDesc.trimesh(points, index));
    },
    /** Something loose. Its object follows it. */
    loose(seen: Object3D, shape: Shape, { density = 1, bounce = 0.2, slide = 0.6 } = {}): RAPIER.RigidBody {
      const { x, y, z } = seen.position;
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setRotation(seen.quaternion).setCcdEnabled(true));
      world.createCollider(shapeOf(shape).setDensity(density).setRestitution(bounce).setFriction(slide), body);
      moving.set(body.handle, { body, seen, was: seen.position.clone(), turn: seen.quaternion.clone() });
      return body;
    },
    /** Something the game moves itself and that pushes the loose things: the hero, a car. Move it with setNextKinematicTranslation. */
    pusher(shape: Shape, at: { x: number; y: number; z: number }): RAPIER.RigidBody {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(at.x, at.y, at.z));
      world.createCollider(shapeOf(shape), body);
      return body;
    },
    remove(body: RAPIER.RigidBody): void {
      moving.delete(body.handle);
      world.removeRigidBody(body);
    },
    /** Once a frame. */
    step(seconds: number): void {
      left = Math.min(left + seconds, MOST_STEPS / HZ);
      while (left >= 1 / HZ) {
        for (const m of moving.values()) {
          m.was.copy(m.body.translation() as Vector3);
          m.turn.copy(m.body.rotation() as Quaternion);
        }
        world.step();
        left -= 1 / HZ;
      }
      const share = left * HZ;
      for (const m of moving.values()) {
        if (m.body.isSleeping()) continue;
        m.seen.position.copy(m.was).lerp(m.body.translation() as Vector3, share);
        m.seen.quaternion.copy(m.turn).slerp(q.copy(m.body.rotation() as Quaternion), share);
      }
    },
    free: () => world.free(),
  };
}
export type Physics = Awaited<ReturnType<typeof createPhysics>>;
