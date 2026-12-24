/** The new game in a browser. */
import assert from 'node:assert/strict';
import type { Play } from '../play.d.ts';

export default ({ test }: Play) => {
  test('the keys walk', async (game) => {
    await game.choose('new');
    const from = await game.state();
    await game.page.down('KeyD');
    await game.tick(20);
    await game.page.up('KeyD');
    assert.ok((await game.state()).x > from.x);
  });
};
