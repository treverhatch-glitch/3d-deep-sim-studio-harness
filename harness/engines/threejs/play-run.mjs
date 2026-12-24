/**
 * harness/engines/threejs/play-run.mjs — the built game in a real browser, in a process of its own (play.mjs starts it):
 *   node harness/engines/threejs/play-run.mjs '<{ dist, project, out, shots, tests, own, budgets, pictures }>'
 * `own` are the checks every game gets, whatever it is: it starts, it draws, a saved game opens as it was, a whole game can be played to
 * its end, a phone can play it, nothing piles up, nothing is asked of another address. Then the game's own tests, tests/play/*.test.ts:
 *   export default ({ test }: Play) => { test('…', async (game) => { … }) }
 * Writes to `out`: { results: [{ name, ok, why, ms }], stats, pictures, browser }.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBrowser, serve } from './browser.mjs';

const o = JSON.parse(process.argv[2]);
const PHONE = { width: 844, height: 390, phone: true };
const PLAYED_AT_ONCE = 2000;
/** Ticks after which no game is over yet. */
const SOON = 30;
const MOST_ROUNDS = 100;
const GROWTH = 1.15;

/** How many colours a picture has, in a grid of points: a blank or broken picture has a few. Decoded by the browser that made it. */
const coloursOf = (page, base64) =>
  page.run(`(async () => {
  const b = await createImageBitmap(await (await fetch('data:image/png;base64,${base64}')).blob());
  const c = new OffscreenCanvas(96, 54), x = c.getContext('2d'); x.drawImage(b, 0, 0, 96, 54);
  const d = x.getImageData(0, 0, 96, 54).data, s = new Set();
  for (let i = 0; i < d.length; i += 4) s.add((d[i] >> 4) * 256 + (d[i + 1] >> 4) * 16 + (d[i + 2] >> 4));
  return s.size; })()`);

/** A running game as a test sees it. */
function gameOn(page) {
  const call = (what, ...args) => page.run(`window.studio.${what}(${args.map((a) => JSON.stringify(a)).join(', ')})`);
  return {
    page,
    state: () => call('state'),
    stats: () => call('stats'),
    outcome: () => call('outcome'),
    save: () => call('save'),
    load: () => call('load'),
    /** Steps the game by hand; with an input of the rules, else with what is pressed. */
    tick: (n, input) => (input === undefined ? call('tick', n) : call('tick', n, input)),
    autoplay: (n) => call('autoplay', n),
    press: (action) => call('press', action),
    modules: () => page.run('window.studio.modules'),
    text: (selector = '#ui') => page.run(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`),
    /** Answers the card on the screen. */
    async choose(id) {
      await page.until(`document.querySelector('[data-choice="${id}"]')`, 30000, `a button "${id}" on the screen`);
      await page.run(`document.querySelector('[data-choice="${id}"]').click()`);
    },
    async hold(code, ms) {
      await page.down(code);
      await new Promise((done) => setTimeout(done, ms));
      await page.up(code);
    },
  };
}

/** Tests of the rules' effects look at a simple picture, so a machine without a graphics card gets through them. */
const SIMPLE = `{ const get = Storage.prototype.getItem;
  Storage.prototype.getItem = function (n) { return get.call(this, n) ?? (n.endsWith('/settings') ? '{"quality":"low"}' : null); }; }`;

async function open(browser, url, size = {}) {
  const page = await browser.page({ width: 960, height: 540, before: size.best ? '' : SIMPLE, ...size, own: url });
  await page.open(url);
  try {
    await page.until('window.studio?.ready && document.querySelector("[data-choice]")', 90000, 'the game starts and shows its title');
  } catch (e) {
    await page.close().catch(() => {});
    throw e;
  }
  return gameOn(page);
}
/** What went wrong in the page while a check looked at something else. */
function clean(page) {
  assert.deepEqual([...new Set(page.outside)], [], 'the game asks another address');
  assert.deepEqual(page.faults, [], 'the page had faults');
}

const BEST = 'studio: the game starts, draws and stays inside its limits';
const own = {
  async [BEST]({ game, out }) {
    await game.choose('new');
    await game.tick(30);
    const colours = await coloursOf(game.page, await game.page.picture());
    assert.ok(colours > 12, `the picture is nearly empty: ${colours} colour(s)`);
    const s = await game.stats();
    out.stats = s;
    assert.ok(s.draws > 0 && s.triangles > 0, 'nothing is drawn');
    assert.ok(
      s.draws <= o.budgets.draws,
      `${s.draws} draw calls, and the limit is ${o.budgets.draws}: put things that never move into one mesh (src/kit/scenery.ts)`,
    );
    assert.ok(s.triangles <= o.budgets.triangles, `${s.triangles} triangles, and the limit is ${o.budgets.triangles}`);
  },
  async 'studio: a saved game opens as it was'({ game }) {
    if (!(await game.modules()).save) return;
    await game.choose('new');
    await game.autoplay(SOON);
    const was = await game.state();
    assert.ok((await game.save()) && (await game.save()), 'the save was not written');
    await game.autoplay(SOON);
    assert.ok(await game.load(), 'the save was not read');
    assert.deepEqual(await game.state(), was);
    await game.page.run('localStorage.setItem(Object.keys(localStorage).find((k) => k.endsWith("/save/auto")), "broken")');
    assert.ok(await game.load(), 'a damaged save took the one before it away as well');
  },
  async 'studio: a whole game can be played to its end, and again'({ game }) {
    await game.choose('new');
    for (let i = 0; i < MOST_ROUNDS && !(await game.outcome()); i += 1) await game.autoplay(PLAYED_AT_ONCE);
    assert.equal(await game.outcome(), 'won', 'the plain player of the rules does not win');
    const first = await game.stats();
    for (let i = 0; i < 2; i += 1) {
      await game.choose('again');
      await game.tick(2);
      assert.equal(await game.outcome(), '', 'a new game is over before it began');
      while (!(await game.outcome())) await game.autoplay(PLAYED_AT_ONCE * 10);
    }
    const last = await game.stats();
    for (const k of ['geometries', 'textures'])
      assert.ok(
        last[k] <= first[k] * GROWTH + 4,
        `${k} pile up: ${first[k]} after one game, ${last[k]} after three (dispose of what is taken away: src/kit/stage.ts)`,
      );
  },
  async 'studio: a phone can play it'({ phone, game: again }) {
    const game = await phone();
    const { page } = game;
    await game.choose('new');
    await game.tick(10);
    const wide = await page.run('document.documentElement.scrollWidth');
    assert.ok(wide <= page.width, `the page is ${wide} wide on a screen of ${page.width}`);
    const small = await page.run(
      `[...document.querySelectorAll('button')].map((b) => b.getBoundingClientRect())
        .filter((r) => r.width && Math.min(r.width, r.height) < 40).length`,
    );
    assert.equal(small, 0, 'buttons too small for a finger');
    if ((await game.modules()).touch) {
      const was = JSON.stringify(await game.state());
      await page.touch('touchStart', 160, 260);
      await page.touch('touchMove', 220, 260);
      assert.ok(await page.run(`Boolean(document.querySelector('.kit-stick.on'))`), 'the stick does not answer to a finger');
      await game.tick(15);
      await page.touch('touchEnd', 220, 260);
      assert.notEqual(JSON.stringify(await game.state()), was);
    }
    if (o.shots) await page.picture(path.join(o.shots, 'phone.png'));
    clean(page);
    await page.close();
    void again;
  },
};

/** The game's own tests: [[name, run]]. */
async function gameTests() {
  const dir = path.join(o.project, 'tests', 'play');
  const out = [];
  for (const f of o.tests && fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((x) => x.endsWith('.test.ts'))
        .sort()
    : []) {
    const { default: tell } = await import(pathToFileURL(path.join(dir, f)).href);
    assert.equal(typeof tell, 'function', `${f} has no default export: export default ({ test }) => { … }`);
    const test = (name, run) => out.push([name, run]);
    test.skip = (name) => out.push([name, null]);
    test.todo = test.skip;
    tell({ test });
  }
  return out;
}

async function pictures(browser, url) {
  const game = await open(browser, url, { width: 1600, height: 900, best: true });
  await game.page.picture(path.join(o.shots, '00-title.png'));
  await game.choose('new');
  await game.page.run(`document.querySelectorAll('.kit-news p').forEach((p) => p.remove())`);
  const made = ['00-title.png'];
  for (const [i, ticks] of o.pictures.entries()) {
    await game.autoplay(ticks);
    if (await game.outcome()) break;
    made.push(`${String(i + 1).padStart(2, '0')}-tick-${(await game.stats()).tick}.png`);
    await game.page.picture(path.join(o.shots, made.at(-1)));
  }
  await game.page.close();
  return made;
}

const site = await serve(o.dist);
const browser = await openBrowser();
const out = { results: [], stats: null, pictures: [] };
try {
  const checks = [...(o.own ? Object.entries(own) : []), ...(await gameTests())];
  for (const [name, run] of checks) {
    const t0 = Date.now();
    const done = (more) => out.results.push({ name, ms: Date.now() - t0, ...more });
    if (!run) {
      done({ ok: true, skipped: true });
      continue;
    }
    let game;
    try {
      game = await open(browser, site.url, { best: name === BEST });
      const phone = () => open(browser, site.url, PHONE);
      if (name.startsWith('studio: ')) await run({ game, out, phone });
      else await run(game, { phone });
      clean(game.page);
      done({ ok: true });
    } catch (e) {
      done({ ok: false, why: String(e.message).split('\n').filter(Boolean).slice(0, 4).join(' ').slice(0, 500) });
      if (o.shots && game) await game.page.picture(path.join(o.shots, `failed-${out.results.length}.png`)).catch(() => {});
    }
    await game?.page.close().catch(() => {});
  }
  if (o.pictures?.length) out.pictures = await pictures(browser, site.url);
} finally {
  await browser.close();
  site.close();
}
// Into a file, never a pipe: on Windows a helper of the browser can hold a pipe open, and who reads it would wait for good.
fs.writeFileSync(o.out, JSON.stringify(out));
process.exit(0);
