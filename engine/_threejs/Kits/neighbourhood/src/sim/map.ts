/** The street, in whole centimetres: the rules and the picture read the same map. x runs along the street, z across it. */
export type Need = 'food' | 'home' | 'care' | 'clean' | 'kids';
export const NEEDS: readonly Need[] = ['food', 'home', 'care', 'clean', 'kids'];
export type Box = readonly [x: number, z: number, wide: number, deep: number];
export interface Place {
  id: Need | 'site';
  x: number;
  z: number;
}

export const EDGE = { x: 4600, z: 830 };
export const PLACES: readonly Place[] = [
  { id: 'food', x: -2800, z: -640 },
  { id: 'home', x: -1400, z: 640 },
  { id: 'care', x: 1400, z: -640 },
  { id: 'kids', x: 2800, z: 640 },
  { id: 'clean', x: 4000, z: -640 },
  { id: 'site', x: 0, z: -640 },
];
const ROW = [-4050, -3150, -2250, -1350, 1350, 2250, 3150, 4050];
/** The houses behind the north pavement; the gap is the yard where the new building grows. In the south is the canal. */
export const HOUSES: readonly Box[] = ROW.map((x): Box => [x, -1300, 860, 900]);
/** Things on the pavement you walk round. */
export const PROPS: readonly Box[] = [
  [-2480, -760, 260, 110],
  [-1080, 760, 220, 120],
  [1080, -770, 200, 100],
  [3130, 770, 240, 100],
  [3680, -770, 220, 110],
  [-3660, -745, 90, 90],
  [760, -745, 90, 90],
  [2000, -745, 90, 90],
];
export const SOLID: readonly Box[] = [...HOUSES, ...PROPS];
