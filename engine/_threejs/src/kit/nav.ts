/** Recast: which way to walk through a world of meshes, round houses and up ramps. The map is made once from the walkable meshes. */
import { init, NavMeshQuery } from 'recast-navigation';
import { generateSoloNavMesh } from 'recast-navigation/generators';
import { Vector3, type Mesh } from 'three';

export interface Walker {
  radius: number;
  height: number;
  /** The highest step it climbs, and the steepest slope in degrees. */
  step: number;
  slope: number;
}
const PERSON: Walker = { radius: 0.35, height: 1.7, step: 0.35, slope: 45 };
const CELL = 0.2;

/** The meshes as one list of triangles in the world's own coordinates. */
function triangles(meshes: Mesh[]): { points: number[]; index: number[] } {
  const points: number[] = [];
  const index: number[] = [];
  const v = new Vector3();
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    const p = mesh.geometry.getAttribute('position');
    const first = points.length / 3;
    for (let i = 0; i < p.count; i += 1) points.push(...v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).toArray());
    const own = mesh.geometry.index;
    for (let i = 0; i < (own?.count ?? p.count); i += 1) index.push(first + (own ? own.getX(i) : i));
  }
  return { points, index };
}

/** Starts the library; the answer makes a walking map of some meshes. */
export async function openNav() {
  await init();
  return createNav;
}

async function createNav(meshes: Mesh[], walker: Walker = PERSON) {
  const world = triangles(meshes);
  const made = generateSoloNavMesh(world.points, world.index, {
    cs: CELL, ch: 0.1,
    walkableRadius: Math.ceil(walker.radius / CELL), walkableHeight: Math.ceil(walker.height / 0.1),
    walkableClimb: Math.ceil(walker.step / 0.1), walkableSlopeAngle: walker.slope,
  });
  if (!made.success) throw new Error(`no walking map: ${made.error}`);
  const mesh = made.navMesh;
  const query = new NavMeshQuery(mesh);
  const reach = { x: 2, y: 4, z: 2 };
  return {
    mesh,
    query,
    /** The points of the way, the first one where it starts; [] when there is none. */
    path(from: Vector3, to: Vector3): Vector3[] {
      const r = query.computePath(from, to, { halfExtents: reach });
      return r.success ? r.path.map((p) => new Vector3(p.x, p.y, p.z)) : [];
    },
    /** The nearest place somebody can stand, or null. */
    nearest(p: Vector3): Vector3 | null {
      const r = query.findClosestPoint(p, { halfExtents: reach });
      return r.success ? new Vector3(r.point.x, r.point.y, r.point.z) : null;
    },
    free(): void {
      query.destroy();
      mesh.destroy();
    },
  };
}
export type Nav = Awaited<ReturnType<typeof createNav>>;
