// The first view of a new game: one sentence and a few chips become a direction, and four stages lead from it to a game worth
// building on. Nothing here asks a model or costs money but the buttons that say their price.
import { act, draw, h, picture } from './app.js';

const usd = (n) => `$${n.toFixed(2)}`;
const ASKS = [
  ['genre', 'What do you do in it?'],
  ['feel', 'How does it feel in the hand?'],
  ['setting', 'Where is it?'],
  ['art', 'How does it look?'],
  ['camera', 'How near is the camera?'],
];

/** The jobs at work, and one that failed, with their bars: above every view. */
export function jobList(s) {
  const show = (s.jobs || []).filter(
    (j, i) => j.status === 'running' || (i === 0 && j.status !== 'done' && Date.now() - Date.parse(j.endedAt) < 600000),
  );
  return show.map((j) => {
    const fill = h('i');
    fill.style.width = `${Math.round(Math.max(0.04, j.share) * 100)}%`;
    return h(
      'section',
      { class: `job ${j.status}`, 'aria-label': j.title },
      h(
        'div',
        { class: 'row' },
        h('strong', {}, j.title),
        h('span', { class: 'soft' }, j.status === 'running' ? j.line : `${j.status}: ${j.message}`),
        j.status === 'running' ? h('button', { class: 'no', onclick: () => act({ key: `job:${j.id}`, verb: 'stop' }) }, 'Stop') : null,
      ),
      j.status === 'running'
        ? h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': String(Math.round(j.share * 100)) }, fill)
        : null,
    );
  });
}

const swatches = (colours) =>
  h(
    'div',
    { class: 'swatches', 'aria-hidden': 'true' },
    colours.map((c) => {
      const i = h('i');
      i.style.background = c;
      return i;
    }),
  );

// ---------- saying what it is ----------

let shaping = 0;
/** Asks what the words and chips make, and shows it beside them; the newest answer wins. */
async function shape(ui, spot) {
  const mine = ++shaping;
  const r = await act({ key: 'new:game', verb: 'shape', value: ui.shape }, { quiet: true });
  if (mine !== shaping || !r.draft) return;
  ui.draft = r.draft;
  spot.replaceChildren(...sheet(ui));
  for (const b of document.querySelectorAll('[data-chip]')) mark(b, ui);
}

function mark(b, ui) {
  const [chip, id] = [b.dataset.chip, b.dataset.id];
  const chosen = ui.shape[chip] === id;
  b.setAttribute('aria-pressed', String(chosen));
  b.classList.toggle('heard', !chosen && !ui.shape[chip] && ui.draft?.direction?.[chip] === id);
}

/** What the direction comes to: its name, its colours, how it is won. */
function sheet(ui) {
  const d = ui.draft?.direction;
  if (!d?.sentence) return [h('p', { class: 'soft' }, 'Write a sentence and the game takes shape here.')];
  const name = h('input', { type: 'text', value: ui.shape.name || d.title, 'aria-label': 'The name of the game', maxlength: '40' });
  name.addEventListener('change', () => {
    ui.shape.name = name.value;
  });
  return [
    name,
    swatches(ui.draft.colours),
    h('p', {}, `You ${ui.draft.win}.`),
    h('p', { class: 'soft' }, ui.draft.controls.join(', ')),
    ui.draft.guessed && h('p', { class: 'stop' }, `No kind of game I can make is named in it. My guess: ${ui.draft.kind}.`),
    ui.draft.unheard?.length > 0 &&
      h('p', { class: 'soft' }, `Not in the first version, and a task of its own later: ${ui.draft.unheard.join(', ')}.`),
    ui.draft.problems.map((t) => h('p', { class: 'stop' }, t)),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'main',
          disabled: ui.draft.problems.length > 0,
          onclick: async () => {
            const r = await act({ key: 'new:game', verb: 'keep', value: ui.shape });
            if (r.ok) {
              ui.again = false;
              draw();
            }
          },
        },
        'Keep this direction',
      ),
      h('span', { class: 'soft' }, 'free, and you can change it'),
    ),
  ];
}

function form(s, ui) {
  ui.shape ||= s.direction.kept ? { sentence: s.direction.kept.sentence } : {};
  const spot = h('aside', { class: 'sheet', 'aria-live': 'polite' }, sheet(ui));
  const box = h('textarea', {
    class: 'idea',
    placeholder: 'A tiny fox leaps between frozen towers to bring back the sun',
    'aria-label': 'The game in one sentence',
    maxlength: '300',
  });
  box.value = ui.shape.sentence || '';
  let timer = 0;
  box.addEventListener('input', () => {
    ui.shape.sentence = box.value;
    clearTimeout(timer);
    timer = setTimeout(() => shape(ui, spot), 250);
  });
  const row = ([chip, asks]) =>
    h(
      'fieldset',
      {},
      h('legend', {}, asks),
      h(
        'div',
        { class: chip === 'genre' ? 'kinds' : 'chips' },
        s.direction.chips[chip].map((c) => {
          const b = h(
            'button',
            {
              type: 'button',
              'data-chip': chip,
              'data-id': c.id,
              onclick: () => {
                ui.shape[chip] = ui.shape[chip] === c.id ? '' : c.id;
                shape(ui, spot);
              },
            },
            c.picture ? picture(c.picture, `${c.label}, as it plays`) : null,
            h('span', {}, c.label),
            c.about ? h('small', {}, c.about) : null,
          );
          mark(b, ui);
          return b;
        }),
      ),
    );
  if (ui.shape.sentence && !ui.draft) shape(ui, spot);
  return h(
    'div',
    { class: 'making' },
    h(
      'div',
      {},
      h('label', { class: 'big' }, 'What is the game? One sentence.'),
      box,
      h('p', { class: 'soft' }, 'A chip you leave alone is taken from the sentence.'),
      ASKS.map(row),
    ),
    spot,
  );
}

// ---------- the four stages ----------

const running = (s, key) => s.jobs.some((j) => j.key === key && j.status === 'running');
const button = (label, verb, { main = false, off = false } = {}) =>
  h('button', { class: main ? 'main' : '', disabled: off, onclick: () => act({ key: 'new:game', verb }) }, label);
const priced = (p) => (p.usd === null ? h('span', { class: 'soft' }, p.why) : h('span', { class: 'soft' }, `costs ${usd(p.usd)}`));

/** What can be looked at or made in a stage before its yes. */
function inside(s, id) {
  const { kept, prices } = s.direction;
  const open = h('div', { class: 'row' }, button('Build and open the game', 'open', { off: !kept.made || running(s, 'new:open') }));
  if (id === 'concept')
    return h(
      'div',
      { class: 'row' },
      button('Make a concept picture', 'picture', { off: prices.picture.usd === null || running(s, 'new:picture') }),
      priced(prices.picture),
    );
  if (id === 'look')
    return [
      kept.made ? null : h('p', { class: 'stop' }, 'The first playable is not made yet.'),
      open,
      kept.made || running(s, 'new:make') ? null : button('Make the first playable', 'make'),
    ];
  if (id === 'sound')
    return [h('p', {}, 'Every sound is made by the game itself until you put your own in Assets/Game/Resources/Sounds.'), open];
  return [h('p', {}, 'Play it. Ask for takes of what you would change.'), open];
}

function stage(s, x, n) {
  const yes = () => act({ key: `new:${x.id}`, verb: 'approve' });
  return h(
    'li',
    { class: x.state, 'aria-current': x.state === 'now' ? 'step' : null },
    h('b', {}, String(n + 1)),
    h(
      'div',
      {},
      h('h3', {}, x.label),
      x.state === 'done'
        ? h('p', { class: 'go' }, `yes from ${x.by}`)
        : [
            h('p', {}, x.asks),
            x.stale ? h('p', { class: 'stop' }, 'It changed since your yes.') : null,
            x.state === 'now'
              ? [
                  inside(s, x.id),
                  h(
                    'div',
                    { class: 'row say' },
                    h(
                      'button',
                      { class: 'main', disabled: x.id !== 'concept' && !s.direction.kept.made, onclick: yes },
                      `Yes to the ${x.label.toLowerCase()}`,
                    ),
                    h('span', { class: 'soft' }, `opens ${x.opens}`),
                  ),
                ]
              : null,
          ],
    ),
  );
}

export const newGame = {
  name: 'New',
  count: () => 0,
  draw: (s, ui) => {
    const d = s.direction;
    if (!d) return h('p', {}, 'The direction could not be read.');
    if (!d.kept || ui.again) return form(s, ui);
    const change = () => {
      ui.again = true;
      ui.shape = Object.fromEntries(
        ['sentence', 'name', 'genre', 'feel', 'setting', 'art', 'camera'].map((k) => [k, k === 'name' ? d.kept.title : d.kept[k]]),
      );
      ui.draft = null;
      draw();
    };
    return [
      h(
        'div',
        { class: 'kept' },
        h(
          'div',
          {},
          h('h1', {}, d.kept.title),
          h('p', {}, d.kept.sentence),
          swatches(d.colours),
          h('p', { class: 'soft' }, `You ${d.win}. ${d.controls.join(', ')}.`),
        ),
        h('button', { onclick: change }, 'Change it'),
      ),
      h(
        'ol',
        { class: 'stages4' },
        d.stages.map((x, n) => stage(s, x, n)),
      ),
    ];
  },
};
