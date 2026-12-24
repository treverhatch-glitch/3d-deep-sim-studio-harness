/** Many things for few draw calls: one mesh made of many boxes, and one mesh drawn in a thousand places. */
import { BoxGeometry, type BufferGeometry, Color, Float32BufferAttribute, InstancedMesh, type Material, Matrix4, Mesh, Object3D } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Collects coloured parts of a building or a prop, then becomes one mesh. Its material needs vertexColors. */
export class Parts {
  private readonly all: BufferGeometry[] = [];
  private readonly at = new Object3D();
  add(geometry: BufferGeometry, colour: number, x: number, y: number, z: number, turn: { x?: number; y?: number; z?: number } = {}): this {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    this.at.position.set(x, y, z);
    this.at.rotation.set(turn.x ?? 0, turn.y ?? 0, turn.z ?? 0);
    this.at.updateMatrix();
    g.applyMatrix4(this.at.matrix);
    const c = new Color(colour);
    const n = g.getAttribute('position').count;
    g.setAttribute('color', new Float32BufferAttribute(Array.from({ length: n * 3 }, (_, i) => [c.r, c.g, c.b][i % 3] ?? 0), 3));
    g.deleteAttribute('uv');
    this.all.push(g);
    return this;
  }
  /** A box that stands on y: width, height, depth. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, colour: number, turnY = 0): this {
    return this.add(new BoxGeometry(w, h, d), colour, x, y + h / 2, z, { y: turnY });
  }
  mesh(material: Material): Mesh {
    const m = new Mesh(mergeGeometries(this.all) ?? undefined, material);
    m.castShadow = true;
    m.receiveShadow = true;
    for (const g of this.all) g.dispose();
    this.all.length = 0;
    return m;
  }
}

export interface Place {
  x: number; y?: number; z: number; turn?: number; size?: number; colour?: number;
}
/** One shape in many places, for one draw call. */
export function many(geometry: BufferGeometry, material: Material, places: Place[]): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, places.length);
  const at = new Object3D();
  const c = new Color();
  places.forEach((p, i) => {
    at.position.set(p.x, p.y ?? 0, p.z);
    at.rotation.set(0, p.turn ?? 0, 0);
    at.scale.setScalar(p.size ?? 1);
    at.updateMatrix();
    mesh.setMatrixAt(i, at.matrix as Matrix4);
    if (p.colour !== undefined) mesh.setColorAt(i, c.set(p.colour));
  });
  mesh.computeBoundingSphere();
  mesh.receiveShadow = true;
  return mesh;
}
