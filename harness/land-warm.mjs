/**
 * harness/land-warm.mjs — may this land ask an editor that stays open, instead of starting one for every stage? Off until studio/game.json
 * says engines.<engine>.landWarm: true. An editor that has been open for hours can say green for a reason that is not in the code, so:
 *   - one land a day is cold, start to end, on a commit the open editor would have judged
 *   - what the open editor calls red is judged again by a cold one, and only that verdict is a lane's
 *   - when the two disagree, every land is cold until a day has passed, and a person is told
 *   plan(root, engine, cfg) -> { warm, why }      settle(root, engine, { … })      the record: .studio/land/<engine>-warm.json
 */
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { agoText } from './helpers.mjs';

const DAY = 24 * 3600000;
const fileOf = (root, engine) => path.join(root, '.studio', 'land', `${engine}-warm.json`);
const read = (root, engine) => readJson(fileOf(root, engine), {}) || {};

export function plan(root, engine, cfg, now = Date.now()) {
  if (cfg.landWarm !== true) return { warm: false, why: '' };
  const k = read(root, engine);
  const apart = Date.parse(k.apartAt);
  if (now - apart < DAY) return { warm: false, why: `cold: the open editor and a cold one disagreed ${agoText(now - apart)} (${k.apart})` };
  const cold = Date.parse(k.coldAt);
  if (!(now - cold < DAY)) return { warm: false, why: "cold: the day's control of the open editor" };
  return { warm: true, why: `with the open editor; the last cold land was ${agoText(now - cold)}` };
}

/** What a land has shown: a whole cold one passed, or the open editor was wrong about a stage. */
export function settle(root, engine, { cold = false, apart = '' }, now = Date.now()) {
  const at = new Date(now).toISOString();
  writeJson(fileOf(root, engine), { ...read(root, engine), ...(cold ? { coldAt: at } : {}), ...(apart ? { apart, apartAt: at } : {}) });
  if (apart)
    emitEvent({
      type: 'land.warm.apart',
      agent: 'land',
      to: 'human',
      status: 'warn',
      msg: `the open editor called ${apart}, and a cold one did not: lands are cold for a day`,
    });
}
