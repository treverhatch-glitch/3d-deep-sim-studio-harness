/**
 * qa/selftest-c4-practices.mjs — standard game-development practices in a builder's brief (harness/dev-practices.mjs).
 *   shipped list  parses, 18 to 24 practices, unique ids, length limits, regexes compile, no engine names
 *   selection     a UI task gets the string-table and resolution practices, not the asset budget; an art task gets the
 *                 asset budget; a "save" title gets versioned saves; never more than 8, matched ones first
 *   studio config drop removes a shipped one, add appears, a bad add is skipped and named
 *   section       heading, one bullet per practice, closing line, fits maxChars by whole bullets, '' for none
 *   wiring        a real brief for a UI task (lane src/ui/hud) carries the section
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const CLOSING = 'If one does not apply to this change, say so in your hand-in note in one line; do not skip it silently.';
const HEADING = '## Standard practice (do these as part of the task)';

export async function selftestC4Practices({ dir, report, tmpRoot }) {
  const mod = await import(pathToFileURL(path.join(dir, 'harness', 'dev-practices.mjs')).href);
  const { loadPractices, practicesFor, practicesSection } = mod;
  const ids = (list) => list.map((p) => p.id);
  const { list: shipped, notes: shipNotes } = loadPractices(dir);

  // (1) the shipped file
  {
    const raw = fs.readFileSync(path.join(dir, 'harness', 'dev-practices.json'), 'utf8');
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    const ok = Array.isArray(parsed) && parsed.length >= 18 && parsed.length <= 24;
    report('C4 practices (1a): harness/dev-practices.json parses and lists 18 to 24 practices', ok, `count ${parsed?.length}`);
    const uniq = Array.isArray(parsed) && new Set(parsed.map((p) => p.id)).size === parsed.length;
    const kebab = (parsed || []).every((p) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.id));
    report('C4 practices (1b): every practice id is unique and kebab-case', uniq && kebab);
    const lens = (parsed || []).every((p) => p.say && p.check && p.say.length <= 160 && p.check.length <= 120);
    report('C4 practices (1c): every say is at most 160 characters and every check at most 120', lens);
    const regexes = (parsed || []).flatMap((p) => p.when?.paths || []);
    const compiles = regexes.every((src) => { try { new RegExp(src); return true; } catch { return false; } });
    report('C4 practices (1d): every when.paths regex compiles', compiles && regexes.length > 0, `${regexes.length} regexes`);
    const engine = /unity|unreal|godot|phaser|gamemaker/i.exec(raw);
    report('C4 practices (1e): no practice text names a game engine', !engine, engine ? `found "${engine[0]}"` : '');
    const clean = shipped.length === parsed?.length && shipNotes.length === 0;
    report('C4 practices (1f): the shipped list loads with no notes', clean, shipNotes.join('; '));
  }

  // (2) a UI task
  const ui = practicesFor({ list: shipped, task: { title: 'Add the pause menu', lanePaths: ['src/ui/hud'], track: null } });
  const uiOk = ids(ui).includes('ui-string-table') && ids(ui).includes('ui-resolution-range') &&
    !ids(ui).includes('asset-budget');
  report('C4 practices (2): a UI task gets the string-table and resolution practices, not the asset budget',
    uiOk, ids(ui).join(','));

  // (3) an art task
  const art = practicesFor({
    list: shipped, task: { title: 'Import the hero sprites', lanePaths: ['art/characters/hero'], track: null },
  });
  report('C4 practices (3): an art task gets the asset-budget practice', ids(art).includes('asset-budget'), ids(art).join(','));

  // (4) a save task
  const save = practicesFor({ list: shipped, task: { title: 'Add save slots', lanePaths: [], track: null } });
  report('C4 practices (4): a task whose title says save gets the save-versioning practice',
    ids(save).includes('versioned-save'), ids(save).join(','));

  // (5) the cap of 8, matched ones first
  const busy = practicesFor({
    list: shipped,
    task: {
      title: 'save load pause menu ui text button fix bug speed spawn audio network',
      lanePaths: ['src/ui/hud'], track: null,
    },
  });
  report('C4 practices (5a): never more than 8 practices for one task', busy.length <= 8 && busy.length > 0, `${busy.length}`);
  const always = Array.from({ length: 10 }, (_, i) => ({ id: `always-${i}`, say: 'Always on.', check: 'Always shown.' }));
  const matched = [
    { id: 'matched-a', when: { words: ['pause'] }, say: 'Matched a.', check: 'Shown.' },
    { id: 'matched-b', when: { paths: ['^src/'] }, say: 'Matched b.', check: 'Shown.' },
  ];
  const capped = practicesFor({ list: [...always, ...matched], task: { title: 'Pause it', lanePaths: ['src/x'], track: null } });
  const cappedOk = capped.length === 8 && ids(capped).includes('matched-a') && ids(capped).includes('matched-b') &&
    ids(capped).includes('always-0') && !ids(capped).includes('always-6');
  report('C4 practices (5b): when more than 8 apply, the matched ones are kept before the always-on ones, in list order',
    cappedOk, ids(capped).join(','));

  // (6) studio config: drop, add, and a bad add
  const sdir = path.join(tmpRoot, 'c4-studio');
  fs.mkdirSync(path.join(sdir, 'harness'), { recursive: true });
  fs.mkdirSync(path.join(sdir, 'studio'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'harness', 'dev-practices.json'), path.join(sdir, 'harness', 'dev-practices.json'));
  fs.writeFileSync(path.join(sdir, 'studio', 'game.json'), JSON.stringify({
    practices: {
      drop: ['fixed-timestep'],
      add: [
        { id: 'studio-rule', say: 'Keep the frame budget in the data file.', check: 'Show the budget value.' },
        { id: 'bad-regex', when: { paths: ['([unclosed'] }, say: 'Bad.', check: 'Bad.' },
      ],
    },
  }));
  const cfg = loadPractices(sdir);
  const dropped = !ids(cfg.list).includes('fixed-timestep') && cfg.list.length === shipped.length;
  report('C4 practices (6a): a studio drop removes a shipped practice by id', dropped, `${cfg.list.length}`);
  report('C4 practices (6b): a studio add appears in the list', ids(cfg.list).includes('studio-rule'));
  const skipped = !ids(cfg.list).includes('bad-regex') && cfg.notes.some((n) => /regex/.test(n));
  report('C4 practices (6c): a bad added practice (regex does not compile) is skipped and named in notes',
    skipped, cfg.notes.join('; '));

  // (7) the section
  const three = shipped.slice(0, 3);
  const sec = practicesSection({ practices: three });
  const bullets = sec.split('\n').filter((l) => l.startsWith('- '));
  const secOk = sec.startsWith(HEADING) && bullets.length === 3 && sec.includes(CLOSING) &&
    bullets[0] === `- ${three[0].say} Show it: ${three[0].check}`;
  report('C4 practices (7a): the section has the heading, one bullet per practice, and the closing line', secOk, sec);
  const small = practicesSection({ practices: shipped, maxChars: 700 });
  const smallBullets = small.split('\n').filter((l) => l.startsWith('- ')).length;
  const fits = small.length <= 700 && smallBullets > 0 && smallBullets < shipped.length && small.includes(`- ${shipped[0].say}`);
  report('C4 practices (7b): a section over maxChars drops whole bullets from the end and fits',
    fits, `${small.length} chars, ${smallBullets} bullets`);
  report('C4 practices (7c): an empty list gives an empty string', practicesSection({ practices: [] }) === '');

  // (8) wiring: a real brief for a UI task
  const run = (args) => spawnSync(process.execPath, args, {
    windowsHide: true, cwd: dir, encoding: 'utf8', env: { ...process.env, STUDIO_PRODUCER_NAME: 'producer' },
  });
  const added = run(['harness/task.mjs', 'add', 'Add the pause menu', '--role', 'builder', '--lane', 'src/ui/hud']);
  let id = null;
  try { id = JSON.parse(added.stdout || '{}').id; } catch { id = null; }
  const focus = id ? run(['harness/focus.mjs', id, '--agent', 'builder-x']) : null;
  const briefFile = id ? path.join(dir, '.studio', 'briefs', `${id}.md`) : '';
  const brief = briefFile && fs.existsSync(briefFile) ? fs.readFileSync(briefFile, 'utf8') : '';
  const wired = brief.includes(HEADING) && brief.includes('string table');
  report('C4 practices (8): a real brief for "Add the pause menu" carries the standard practice section', wired,
    `task ${id || 'none'}: ${added.stderr || ''} ${focus?.stderr || ''}`.slice(0, 600));
}
