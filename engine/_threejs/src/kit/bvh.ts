/** three-mesh-bvh: a ray against a big mesh looks at a few triangles and not at all of them. For picking, sight lines and the camera. */
import { type BufferGeometry, Mesh } from 'three';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';

type Tree = BufferGeometry & { computeBoundsTree?: typeof computeBoundsTree; disposeBoundsTree?: typeof disposeBoundsTree; boundsTree?: unknown };
/** A mesh with fewer triangles is quicker without. */
const WORTH = 200;

export function createBvh() {
  return {
    /** After a mesh of the world is made. Safe to call twice. */
    index(mesh: Mesh): boolean {
      const g = mesh.geometry as Tree;
      const triangles = (g.index?.count ?? g.getAttribute('position').count) / 3;
      if (triangles < WORTH) return false;
      if (!g.boundsTree) computeBoundsTree.call(g);
      mesh.raycast = acceleratedRaycast;
      return true;
    },
    /** Before its geometry is disposed of. */
    drop(mesh: Mesh): void {
      disposeBoundsTree.call(mesh.geometry as Tree);
      mesh.raycast = Mesh.prototype.raycast;
    },
  };
}
export type Bvh = ReturnType<typeof createBvh>;
