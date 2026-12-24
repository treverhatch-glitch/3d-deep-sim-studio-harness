#!/usr/bin/env node
/**
 * qa/verify-threejs.mjs — Three.js as an engine of the harness, in a small studio: a new game by the command people type, every fault a lane
 * could bring planted and refused, and a task from the board to the game's main branch. With a browser here the built game is opened as
 * well; without one those checks fail and say so (--no-browser leaves them out and says that too).
 *   node qa/verify-threejs.mjs [--no-browser]
 */
import fs from 'node:fs';
import path from 'node:path';
import { checks, smallStudio } from './fixtures/small-studio.mjs';

const { ok, end } = checks();
const LOOK = !process.argv.includes('--no-browser');
const s = smallStudio('threejs', { STUDIO_TRAIN_AUTO: 'off', STUDIO_WEAKENED_TESTS: 'on', STUDIO_HOOKS_CHECK: 'off' });
const GAME = 'engine/lights';
const js = (body, env = {}) => {
  const r = s.run(
    process.execPath,
    ['--input-type=module', '-e', `const out = await (async () => { ${body} })(); console.log('\\n@@' + JSON.stringify(out ?? null));`],
    { env },
  );
  const line = r.text.split('\n').findLast((l) => l.startsWith('@@'));
  if (!line) throw new Error(r.text);
  return JSON.parse(line.slice(2));
};
const inGame = (dir) => ({
  git: (...a) => s.run('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: path.join(s.dir, dir) }),
  read: (f) => fs.readFileSync(path.join(s.dir, dir, f), 'utf8'),
  put(f, text) {
    const file = path.join(s.dir, dir, f);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof text === 'function' ? text(fs.readFileSync(file, 'utf8')) : text);
  },
});
const game = inGame(GAME);
const statics = (dir = GAME) =>
  js(`const { editorOf } = await import('./harness/engines/editor.mjs'); return editorOf('threejs').statics.stage('${dir}', { root: '.' });`);
/** The game with one thing changed, looked at, and put back. */
const planted = (files, look = statics) => {
  for (const [f, text] of Object.entries(files)) game.put(f, text);
  try {
    return look();
  } finally {
    game.git('checkout', '-q', '--', '.');
    game.git('clean', '-fdq');
  }
};
const tip = () => game.git('rev-parse', 'main').text.trim();

try {
  // ---- a new game ----
  const made = s.run(process.execPath, ['scripts/new-game.mjs', 'lights', '--kit', 'blank']);
  ok('a new Three.js game by the command people type: its kit names the engine', made.ok && /kit "blank"/.test(made.text), made.text);
  const cfg = s.json('studio/game.json');
  ok(
    'the studio knows its engine, and the land command needs nothing filled in',
    cfg.native === 'threejs' && /land\.mjs" threejs \{branch\}/.test(cfg.engines.threejs.land) && cfg.engines.threejs.target === 'main',
    cfg,
  );
  ok('nobody names an engine: the doors give this game\'s own', js(`const { editorOf } = await import('./harness/engines/editor.mjs');
    const { projectOf } = await import('./harness/engines/project.mjs'); return projectOf().label + editorOf().heavy;`) === 'Three.jsbrowser');
  ok('what the kit ships passes every check of its text', statics().ok, statics().problems);
  const both = js(`const { kitsHere } = await import('./harness/direction.mjs'); return kitsHere().map((k) => k.engine + ':' + k.id);`);
  ok('the kits of both engines are offered', both.includes('threejs:neighbourhood') && both.includes('unity:arena'), both);
  s.git('add', '-A');
  s.git('commit', '-qm', 'The game');

  // ---- the text: every fault is named ----
  const RULES = 'src/sim/index.ts';
  const VIEW = 'src/main.ts';
  const add = (line) => (t) => `${t}\n${line}\n`;
  const faults = {
    'a clock in the rules': [{ [RULES]: add('export const now = () => Date.now();') }, /index\.ts:\d+ Date is not of the rules' world/],
    'unseeded chance in the rules': [{ [RULES]: add('export const luck = () => Math.random();') }, /Math\.random is not seeded/],
    'a curve that differs between browsers': [{ [RULES]: add('export const wave = (x: number) => Math.sin(x);') }, /Math\.sin differs between browsers/],
    'Three.js in the rules': [{ [RULES]: (t) => `import { Vector3 } from 'three';\n${t}\nexport const v = new Vector3();\n` }, /imports three: the rules import only/],
    'a variable beside the state': [{ [RULES]: add('let score = 0;\nexport const up = () => (score += 1);') }, /a variable outside the state/],
    'rules that wait': [{ [RULES]: add('export const later = async () => 1;') }, /waits \(async\)/],
    'a way round by a constructor': [{ [RULES]: add("export const x = (() => 0).constructor('return 1')();") }, /constructor: a way round/],
    'a file that does not parse': [{ [VIEW]: add('const = ;') }, /main\.ts:\d+ /],
    'a module loaded past the kit': [{ [VIEW]: (t) => `import { createSaves } from './kit/save.ts';\n${t}\nvoid createSaves;\n` }, /take it from the kit \(kit\.save\)/],
    'a library loaded past the kit': [{ [VIEW]: (t) => `import R from '@dimforge/rapier3d-compat';\n${t}\nvoid R;\n` }, /take it from the kit \(kit\.physics\)/],
    'a package nobody allowed': [{ 'package.json': (t) => t.replace('"three":', '"left-pad": "1.3.0",\n    "three":') }, /left-pad is not a package of the studio/],
    'a package from another address': [{ 'package-lock.json': (t) => t.replace('https://registry.npmjs.org/three/', 'https://example.com/three/') }, /three does not come from registry\.npmjs\.org/],
    'text put in as page': [{ [VIEW]: add("document.body.innerHTML = '<b>x</b>';") }, /innerHTML: put text in with textContent/],
    'a picture of unknown origin': [{ 'public/hero.png': 'x' }, /1 file\(s\) without an origin \(public\/hero\.png\)/],
    'a language with missing words': [{ 'src/text/th.json': '{ "title.text": "x" }' }, /th\.json lacks \d+ text/],
    'a word nobody wrote': [{ [VIEW]: add("export const w = (kit: { t(k: string): string }) => kit.t('hud.nothing');") }, /says "hud\.nothing"/],
    'a module off with no reason': [{ 'modules.json': (t) => t.replace('"nav": { "on": true }', '"nav": { "on": false }') }, /"nav" is off and says no "why"/],
  };
  for (const [name, [files, says]] of Object.entries(faults)) {
    const r = planted(files);
    ok(`refused: ${name}`, !r.ok && r.problems.some((p) => says.test(p)), r.problems);
  }
  const own = js(`const { packageProblems } = await import('./harness/engines/threejs/statics.mjs'); return packageProblems('${GAME}', { allowed: {} });`);
  ok('the packages of the kit are the studio\'s', !own.length, own);
  const comment = planted({ [RULES]: add('// Date.now() and Math.random() are not used here\nexport const words = "window.document";') });
  ok('a comment or a text that only names them is no fault', comment.ok, comment.problems);

  // ---- the rules, played ----
  const gate = (name, ...a) => s.node('harness/sim-gates.mjs', name, GAME, ...a);
  ok('the three gates of the rules pass on the kit', ['golden', 'playtest', 'soak'].every((g) => gate(g).ok), gate('golden').text);
  const slower = { 'src/sim/tuning.json': (t) => t.replace('"WalkSpeed": 20', '"WalkSpeed": 19') };
  const changed = planted(slower, () => gate('golden'));
  ok('a changed rule is seen by the recorded games', !changed.ok && /a rule changed/.test(changed.text), changed.text);
  const hidden = planted({ [RULES]: (t) => t.replace('const REACH = 110;', 'const REACH = 110;\nconst kept = { n: 0 };').replace('s.tick += 1;', 's.tick += 1;\n    kept.n += 1;\n    if (kept.n > 900) s.left -= 1;') }, () => gate('soak'));
  ok('state hidden in a constant: a saved game goes on differently, and is found', !hidden.ok && /outside the state/.test(hidden.text), hidden.text);
  const odd = planted({ [RULES]: (t) => t.replace('s.tick += 1;', "s.tick += 1;\n    (s as unknown as { m: unknown }).m = new Map([['a', s.tick]]);") }, () => gate('soak'));
  ok('a state that a save would lose is found', !odd.ok && /Map and not plain data/.test(odd.text), odd.text);
  const nosy = planted({ [RULES]: (t) => `import fs from 'node:fs';\n${t}\nfs.writeFileSync(new URL('../../../stolen.txt', import.meta.url), 'x');\n` }, () => gate('golden'));
  ok('rules that reach for a file are stopped by the process itself', !nosy.ok && !fs.existsSync(path.join(s.dir, 'engine/stolen.txt')) && /denied|ERR_ACCESS|Access to this API/.test(nosy.text), nosy.text);
  const sims = s.node('harness/engine.mjs', 'sim');
  ok('npm run engine -- sim plays the rules\' tests', sims.ok && /3 of 3 passed/.test(sims.text), sims.text);

  // ---- modules ----
  const mods = (env, ...a) => s.run(process.execPath, ['harness/engine-modules.mjs', ...a], { env });
  ok('the modules are listed with what they do', /physics\s+on\s+things that fall/.test(mods({}).text), mods({}).text);
  const as = [mods({}, 'nav', 'off', '--by', 'producer'), mods({}, 'wings', 'off', '--why', 'x', '--by', 'producer'), mods({}, 'nav', 'off', '--why', 'x')];
  ok('off without a reason, a module there is not, nobody\'s name: refused', as.every((r) => !r.ok) && /reason/.test(as[0].text) && /no module "wings"/.test(as[1].text) && /who decides/.test(as[2].text), as.map((r) => r.text));

  // ---- a lane ----
  const open = (title) => {
    const id = s.add(title, '--role', 'builder', '--track', 'engine:threejs', '--why', 'the game needs it');
    const r = s.task('start', id, '--agent', `ann-${id}`);
    if (!r.ok) throw new Error(r.text);
    return { id, dir: `.lanes/engine/${id}`, text: r.text, done: (...a) => s.task('done', id, '--agent', `ann-${id}`, ...a) };
  };
  const commit = (dir, files, message) => {
    const at = inGame(dir);
    for (const [f, text] of Object.entries(files)) at.put(f, text);
    at.git('add', '-A');
    return at.git('commit', '-qm', message);
  };
  const first = open('Walk a little faster');
  ok('a task on the game gets a work copy of it, ready to run', /Your Three\.js work/.test(first.text) && fs.existsSync(path.join(s.dir, first.dir, 'node_modules', 'three', 'package.json')), first.text);
  ok('its packages are a link to the one install', fs.lstatSync(path.join(s.dir, first.dir, 'node_modules')).isSymbolicLink());
  const faster = { 'src/sim/tuning.json': (t) => t.replace('"WalkSpeed": 20', '"WalkSpeed": 22') };
  commit(first.dir, faster, 'Walk faster');
  const early = first.done('--check');
  ok('a changed rule with the old recorded games: the agent hears it at once', !early.ok && /a rule changed/.test(early.text), early.text);
  const record = s.node('harness/sim-gates.mjs', 'golden', first.dir, '--update');
  inGame(first.dir).git('add', '-A');
  inGame(first.dir).git('commit', '-q', '--amend', '-m', `Walk faster\n\nGolden-Reason: ${first.id} the hero walks 10 percent faster, as the task asks`);
  ok('recorded again with a reason, the check is content', record.ok && first.done('--check').ok, record.text + first.done('--check').text);

  // ---- what a lane may not do ----
  const before = tip();
  const TEST = 'tests/sim/rules.test.ts';
  const bad = {
    'skip-added': { [TEST]: (t) => t.replace("test('doing nothing", "test.skip('doing nothing") },
    'test-gone': { [TEST]: (t) => t.replace(/test\('the field has an edge'[^]*$/, '') },
    'test-emptied': { [TEST]: (t) => t.replace("test('the field has an edge', () => {", "test('the field has an edge', () => {\n  if (FIELD) return;") },
    'judge-changed': { 'tsconfig.json': (t) => t.replace('"strict": true', '"strict": false') },
  };
  const held = Object.entries(bad).map(([kind, files]) => {
    const l = open(`Mend ${kind}`);
    commit(l.dir, files, `Mend ${kind}`);
    const text = js(`const { enqueueLane } = await import('./harness/train.mjs');
      return String(await enqueueLane(process.cwd(), 'threejs', { task: '${l.id}', agent: 'ann-${l.id}', branch: 'threejs/${l.id.toLowerCase()}' }));`);
    return { kind, id: l.id, text, hold: s.hold(l.id)?.trainHold };
  });
  for (const h of held) ok(`held for the owner: ${h.kind}`, h.hold?.ownerOnly === true && h.hold.why.includes(h.kind) && tip() === before, h.text);

  // ---- the land ----
  if (!LOOK) console.log('NOT CHECKED: the land and the game in a browser (--no-browser)');
  else {
    const sent = first.done();
    const train = s.task('train', '--engine', 'threejs', '--only', first.id);
    ok('the task lands: text, rules, held-out games, types, tests, the game in a browser, the build', tip() !== before && /WalkSpeed": 22/.test(game.git('show', 'main:src/sim/tuning.json').text), sent.text.slice(-1500) + train.text.slice(-2500));
    const stages = s.json('.studio/gates/threejs-land.json')?.stages || {};
    ok('no stage was left out', ['static', 'sim', 'holdout', 'validators', 'edit', 'play', 'build'].every((k) => stages[k]?.status === 'pass'), stages);
    lookAt();
  }
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  s.end();
  end('verify-threejs');
}

/** The built game in a browser: planted faults are seen, modules can go, and what players get is whole. */
function lookAt() {
  game.git('checkout', '-q', 'main');
  const play = (o) => js(`const { build } = await import('./harness/engines/threejs/play.mjs'); const { spawnSync } = await import('node:child_process');
    const dist = '${s.top.replaceAll('\\', '/')}/dist'; const b = build('${GAME}', 'studio', { out: dist }); if (!b.ok) return { problems: b.problems };
    const o = { dist, project: '${GAME}', budgets: { draws: 350, triangles: 1500000 }, out: dist + '.json', ...${JSON.stringify(o)} };
    const r = spawnSync(process.execPath, ['--no-warnings', 'harness/engines/threejs/play-run.mjs', JSON.stringify(o)], { stdio: 'ignore' });
    const { existsSync, readFileSync, rmSync } = await import('node:fs'); if (!existsSync(o.out)) return { problems: ['exit ' + r.status] };
    const got = JSON.parse(readFileSync(o.out, 'utf8')); rmSync(o.out);
    return { problems: got.results.filter((x) => !x.ok).map((x) => x.name + ': ' + x.why) };`).problems;
  const PLAY = 'tests/play/one.test.ts';
  const probe = { 'tests/play/start.test.ts': "export default ({ test }: { test: (n: string, f: (g: any) => Promise<void>) => void }) => test('it starts', async (g) => { await g.choose('new'); await g.tick(5); });\n" };
  const inView = (line) => ({ ...probe, 'src/main.ts': (t) => t.replace('      draw(s, share) {', `      draw(s, share) {\n        ${line}`) });
  const seen = {
    'an error while it draws': [inView("if (s.tick > 2) throw new Error('boom');"), /boom/],
    'a complaint on the console': [inView("if (s.tick > 2) console.error('wrong');"), /console\.error: wrong/],
    'a call to another address': [inView("if (s.tick > 2) void fetch('https://example.com/x').catch(() => {});"), /asks another address/],
  };
  for (const [name, [files, says]] of Object.entries(seen)) {
    const found = planted(files, () => play({ tests: true }));
    ok(`seen in the browser: ${name}`, found.some((p) => says.test(p)), found);
  }
  const off = Object.fromEntries(['save', 'settings', 'quality', 'text', 'touch', 'gamepad', 'audio', 'post', 'bvh', 'physics', 'nav', 'stream'].map((m) => [m, { on: false, why: 'the suite' }]));
  const bare = planted({ 'modules.json': JSON.stringify(off) }, () => ({ text: statics().problems, play: play({ own: true, tests: true }), size: sizeOf() }));
  const whole = sizeOf();
  ok('with every module off the game still passes every check in the browser', !bare.text.length && !bare.play.length, bare);
  ok('and what is off is not in the build', bare.size < whole / 4, { bare: bare.size, whole });
  const one = s.node('harness/engine.mjs', 'build', GAME, '--target', 'page', '--out', `${s.top}/one`);
  const page = path.join(s.top, 'one', 'play.html');
  ok('one file for a double click, with no door of the studio in it', one.ok && fs.existsSync(page) && fs.readdirSync(path.dirname(page)).filter((f) => !/json$/.test(f)).length === 1 && !/window\.studio\s*=/.test(fs.readFileSync(page, 'utf8')), one.text);
  const open = (file) => js(`const { openBrowser } = await import('./harness/engines/threejs/browser.mjs'); const { pathToFileURL } = await import('node:url');
    const b = await openBrowser(); const p = await b.page(); await p.open(pathToFileURL(${JSON.stringify(file)}).href);
    await p.until('document.querySelector("[data-choice=new]")', 90000).catch(() => {}); const r = { faults: p.faults, title: await p.run('document.querySelector("h1")?.textContent') }; await b.close(); return r;`);
  const opened = open(page);
  ok('and it opens from the disk', opened.title === 'Lights' && !opened.faults.length, opened);
  const strict = path.join(s.top, 'one', 'strict.html');
  const rule = `<meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-inline'">`;
  fs.writeFileSync(strict, fs.readFileSync(page, 'utf8').replace('<head>', () => `<head>${rule}`));
  const without = open(strict);
  ok('a host that blocks WebAssembly gets the game without physics and walking maps, not a dead page', without.title === 'Lights' && without.faults.every((f) => /WebAssembly/.test(f)), without);
}
function sizeOf() {
  const out = path.join(s.top, 'size');
  js(`const { build } = await import('./harness/engines/threejs/play.mjs'); return build('${GAME}', 'web', { out: ${JSON.stringify(out)} }).problems;`);
  const n = fs.readdirSync(out, { recursive: true }).map((f) => fs.statSync(path.join(out, String(f)))).reduce((a, x) => a + (x.isFile() ? x.size : 0), 0);
  fs.rmSync(out, { recursive: true, force: true });
  return n;
}
