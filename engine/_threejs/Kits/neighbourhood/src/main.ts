/** The Neighbourhood starter: which rules, which view, which words. */
import { start } from './kit/boot.ts';
import rules, { type Input, type State } from './sim/index.ts';
import tuning from './sim/tuning.json';
import en from './text/en.json';
import game from './game.json';
import { createView } from './view/index.ts';

document.title = game.title;
void start<State, Input>({
  id: game.id,
  seed: game.seed,
  version: 1,
  rules,
  tuning,
  texts: { en: { ...en, title: game.title } },
  controls: { actions: { act: ['Space', 'KeyE', 'Enter'] }, pad: { act: 0 } },
  read: (did) => ({ x: did.x, z: did.z, act: did.held.includes('act') || did.pressed.includes('act') }),
  view: (kit) => createView(kit, tuning),
});
