// Clips side by side in step: every take shows the same second of the same seed at the same moment. One clock drives them all.
import { ask, h } from './app.js';

const loaded = new Map();
const showing = new Set();
let playing = true;
let at = 0;

async function framesOf(id) {
  const raw = await (await ask(`/api/file/${id}`)).arrayBuffer();
  const v = new DataView(raw);
  const [fps, n] = [v.getUint32(4, true), v.getUint32(8, true)];
  let from = 12 + n * 4;
  const parts = [];
  for (let i = 0; i < n; i += 1) {
    const size = v.getUint32(12 + i * 4, true);
    parts.push(new Blob([raw.slice(from, from + size)], { type: 'image/jpeg' }));
    from += size;
  }
  return { fps, frames: await Promise.all(parts.map((b) => createImageBitmap(b))) };
}

/** A canvas that shows a clip; it plays with all the others. */
export function clip(id, alt) {
  const c = h('canvas', { class: 'shot', role: 'img', 'aria-label': alt, width: 640, height: 360 });
  if (!loaded.has(id)) loaded.set(id, framesOf(id));
  loaded.get(id).then(
    (film) => {
      c.film = film;
      showing.add(c);
      paint(c);
    },
    () => {
      c.replaceWith(h('div', { class: 'shot none' }, 'the clip could not be read'));
    },
  );
  return c;
}
function paint(c) {
  const { fps, frames } = c.film;
  const f = frames[Math.floor(at * fps) % frames.length];
  if (c.width !== f.width) {
    c.width = f.width;
    c.height = f.height;
  }
  c.getContext('2d').drawImage(f, 0, 0);
}
const longest = () => Math.max(1, ...[...showing].map((c) => c.film.frames.length / c.film.fps));

/** Play, pause and a bar to look at one moment in every take. */
export function transport() {
  const bar = h('input', { type: 'range', min: '0', max: '1000', 'aria-label': 'The moment in every clip' });
  const button = h(
    'button',
    {
      onclick: () => {
        playing = !playing;
        button.textContent = playing ? 'Pause' : 'Play';
      },
    },
    playing ? 'Pause' : 'Play',
  );
  bar.addEventListener('input', () => {
    playing = false;
    button.textContent = 'Play';
    at = (Number(bar.value) / 1000) * longest();
    for (const c of showing) paint(c);
  });
  bar.className = 'moment';
  return h('div', { class: 'row' }, button, bar);
}

let last = performance.now();
function tick(now) {
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  for (const c of showing) if (!c.isConnected) showing.delete(c);
  if (playing && showing.size) {
    at = (at + dt) % longest();
    for (const c of showing) paint(c);
    for (const b of document.querySelectorAll('.moment')) b.value = String((at / longest()) * 1000);
  }
  requestAnimationFrame(tick);
}
if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) playing = false;
requestAnimationFrame(tick);
