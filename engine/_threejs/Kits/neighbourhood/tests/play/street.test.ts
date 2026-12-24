/** The Neighbourhood in a browser: the keys walk, helping helps, the building is seen to grow, and it plays with modules off. */
import assert from 'node:assert/strict';
import type { Play } from '../play.d.ts';

export default ({ test }: Play) => {
  test('the keys walk down the street, and a wall stops them', async (game) => {
    await game.choose('new');
    const from = await game.state();
    await game.page.down('KeyD');
    await game.tick(40);
    await game.page.up('KeyD');
    const to = await game.state();
    assert.ok(to.x > from.x + 500, `walked from ${from.x} to ${to.x}`);
    await game.tick(300, { x: 0, z: -100, act: false });
    assert.ok((await game.state()).z >= -830, 'through the houses');
  });

  test('holding the key at a stall helps, and the numbers on the screen say so', async (game) => {
    await game.choose('new');
    await game.page.until('!document.querySelector(".kit-card")');
    for (let i = 0; i < 40 && !(await game.state()).helped; i += 1) await game.autoplay(30);
    const s = await game.state();
    assert.equal(s.helped, 1);
    assert.match(await game.text('.kit-energy'), new RegExp(`${s.energy}`));
    assert.match(await game.text('.kit-clean'), new RegExp(`${s.needs.clean}`));
  });

  test('the menu stops the clock and goes on from the same moment', async (game) => {
    await game.choose('new');
    await game.page.run('document.querySelector(".kit-menu").click()');
    await game.page.until('document.querySelector("[data-choice=on]")');
    const was = (await game.state()).tick;
    await new Promise((done) => setTimeout(done, 400));
    assert.equal((await game.state()).tick, was);
    await game.choose('on');
    await game.page.until(`window.studio.state().tick > ${was}`, 20000);
  });
};
