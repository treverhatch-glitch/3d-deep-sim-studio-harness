/**
 * harness/config-schemas/l10n.mjs — studio/game.json `l10n` (harness/pipelines/unity-validation/adapters/unity-l10n.mjs):
 *   locales   the languages the game ships, the source language first (["en", "th", "ja"]). Unset: one language, and a
 *             text written in the code is a warning; set: it is a problem, and every table and font is held to the list
 *   pseudo    how much longer a text may get in translation when its place on the screen is measured (1.4)
 */
const TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 60);
export const PSEUDO = 1.4;

export default {
  id: 'l10n',
  keys: ['l10n'],
  starterDefaults: {},
  validate(cfg) {
    const l = cfg?.l10n;
    if (l === undefined) return [];
    if (!isObj(l)) return [`l10n ${said(l)} is not an object`];
    const out = Object.keys(l).filter((k) => !k.startsWith('_') && !['locales', 'pseudo'].includes(k))
      .map((k) => `l10n.${k} is not a setting (locales, pseudo)`);
    const { locales, pseudo } = l;
    const list = Array.isArray(locales) && locales.length > 0 && locales.every((x) => typeof x === 'string' && TAG.test(x));
    if (locales !== undefined && !list) {
      out.push(`l10n.locales ${said(locales)} is not a list of language codes such as "en" or "zh-Hans"`);
    } else if (locales && new Set(locales).size !== locales.length) out.push('l10n.locales names a language twice');
    if (pseudo !== undefined && !(typeof pseudo === 'number' && pseudo >= 1 && pseudo <= 3)) {
      out.push(`l10n.pseudo ${said(pseudo)} is not a number from 1 to 3`);
    }
    return out;
  },
};
