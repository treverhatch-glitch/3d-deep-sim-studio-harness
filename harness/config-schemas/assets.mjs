/**
 * harness/config-schemas/assets.mjs — studio/game.json `assets.sprites`: which textures a Unity project imports as sprites
 * (no mipmaps, no lossy compression) and how they are filtered. { filter: 'point' | 'bilinear' (default point), folders:
 * [folder names] }. Unset folders: every texture in a 2d game, the usual sprite folders in a 2.5d one, none in a 3d one.
 * Read by importSettings (harness/asset-intake.mjs). The rest of `assets` is harness/asset-gate.mjs assetConfig's.
 */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
const RULES = {
  filter: [(v) => v === 'point' || v === 'bilinear', "'point' or 'bilinear'"],
  folders: [(v) => Array.isArray(v) && v.length > 0 && v.every((f) => typeof f === 'string' && f.trim()), 'a list of folder names'],
};

export default {
  id: 'assets',
  keys: ['assets.sprites'],
  starterDefaults: {},
  validate(cfg) {
    const s = cfg?.assets?.sprites;
    if (s === undefined) return [];
    if (!isObj(s)) return [`assets.sprites ${said(s)} is not an object`];
    return Object.entries(s).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
      if (!RULES[k]) return [`assets.sprites.${k} is not a known key (${Object.keys(RULES).join(', ')})`];
      return RULES[k][0](v) ? [] : [`assets.sprites.${k} ${said(v)} is not ${RULES[k][1]}`];
    });
  },
};
