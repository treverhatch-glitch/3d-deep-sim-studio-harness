/**
 * harness/config-schemas/unity-phase2.mjs — two opt-in helpers of a Unity engine in studio/game.json, both off when unset:
 *   engines.<x>.accelerator   { endpoint: "host:port" }: one import cache for all work copies (harness/engines/unity/accelerator.mjs)
 *   engines.<x>.mcp           { enabled: true }: an agent may drive the open editor (harness/engines/unity/mcp-guard.mjs)
 */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);

/** host:port, with an IPv6 host in brackets. No scheme, no path, nothing that reads as a flag. */
export function isEndpoint(v) {
  const m = /^(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\]):(\d{1,5})$/.exec(typeof v === 'string' ? v : '');
  return Boolean(m) && Number(m[1]) >= 1 && Number(m[1]) <= 65535;
}

const RULES = {
  accelerator: ['endpoint', isEndpoint, 'host:port'],
  mcp: ['enabled', (v) => typeof v === 'boolean', 'true or false'],
};

export default {
  id: 'unity-phase2',
  keys: Object.keys(RULES).map((k) => `engines.*.${k}`),
  starterDefaults: {},
  validate(cfg) {
    const engines = Object.entries(isObj(cfg?.engines) ? cfg.engines : {}).filter(([, e]) => isObj(e));
    return engines.flatMap(([x, e]) => Object.entries(RULES).flatMap(([key, [field, ok, want]]) => {
      const at = `engines.${x}.${key}`;
      if (e[key] === undefined) return [];
      if (!isObj(e[key])) return [`${at} ${said(e[key])} is not an object`];
      return Object.entries(e[key]).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => {
        if (k !== field) return [`${at}.${k} is not a setting (${field})`];
        return ok(v) ? [] : [`${at}.${field} ${said(v)} is not ${want}`];
      });
    }));
  },
};
