// Takes: one wish, several versions of it side by side, and what they cost.
import { act, draw, h, picture } from './app.js';
import { clip, transport } from './clip.js';
import { ago, many, plain, usd } from './words.js';

function take(set, v, shot, ui) {
  const found = v.shots.find((x) => x.name === shot);
  const id = `take:${set.id}`;
  const sure = ui.open[id] === v.key;
  const pick = () => {
    if (sure) {
      ui.open[id] = '';
      act({ key: id, verb: 'pick', value: v.key });
    } else {
      ui.open[id] = v.key;
      draw();
    }
  };
  const rules = v.gates
    ? h('span', { class: v.gates.ok ? 'go' : 'stop' }, v.gates.ok ? 'rules green' : `rules red: ${v.gates.why[0]}`)
    : null;
  return h(
    'section',
    { class: `take${set.picked === v.key ? ' won' : ''}` },
    v.clip
      ? clip(v.clip, `take ${v.key}, ten seconds of play`)
      : found?.id
        ? picture(found.id, `take ${v.key}, ${shot}`, 'shot')
        : h('div', { class: 'shot none' }, v.status === 'working' ? 'at work' : v.why || 'no pictures'),
    h('span', { class: 'letter' }, v.key),
    h('p', {}, v.says || v.direction),
    v.says ? h('p', { class: 'soft' }, v.direction) : null,
    h(
      'p',
      { class: 'soft' },
      [
        v.changed && `${v.changed.files} files, +${v.changed.added} -${v.changed.removed}`,
        v.costUsd !== null ? usd(v.costUsd) : v.tokens ? `${many(v.tokens)} tokens` : '',
      ]
        .filter(Boolean)
        .join(', '),
    ),
    rules,
    v.rulesChanged.length
      ? h(
          'details',
          {},
          h('summary', { class: 'stop' }, `changes the rules: ${v.rulesChanged.length} recorded games end another way`),
          v.rulesChanged.map((x) => h('p', { class: 'soft' }, x)),
        )
      : null,
    ['ready', 'red'].includes(set.status) && v.status === 'made'
      ? h(
          'div',
          { class: 'row' },
          h('button', { class: 'main', onclick: pick }, sure ? `Land take ${v.key.toUpperCase()}, drop the others` : 'Pick this take'),
        )
      : null,
  );
}

export function setOf(set, ui) {
  const shots = [...new Set(set.takes.flatMap((v) => v.shots.map((x) => x.name)))];
  const shot = shots.includes(ui.shot[set.id]) ? ui.shot[set.id] : shots[0];
  const chips =
    shots.length > 1
      ? h(
          'div',
          { class: 'chips', role: 'group', 'aria-label': 'Shot' },
          shots.map((n) =>
            h(
              'button',
              {
                'aria-pressed': String(n === shot),
                onclick: () => {
                  ui.shot[set.id] = n;
                  draw();
                },
              },
              plain(n),
            ),
          ),
        )
      : null;
  return h(
    'article',
    { class: 'card' },
    h(
      'div',
      {},
      h('span', { class: 'soft' }, `${set.id}, ${set.status}, seed ${set.seed}, ${ago(set.at)}`),
      h('h3', {}, set.prompt),
      set.why ? h('p', { class: 'stop' }, `It did not land: ${set.why}`) : null,
      chips,
      set.takes.some((v) => v.clip) ? transport() : null,
      h(
        'div',
        { class: 'takes' },
        set.today
          ? h(
              'section',
              { class: 'take today' },
              clip(set.today, 'the game today, the same ten seconds'),
              h('p', {}, 'The game today'),
              h('p', { class: 'soft' }, 'the same seconds of the same seed'),
            )
          : null,
        set.takes.map((v) => take(set, v, shot, ui)),
      ),
      ['running', 'ready', 'failed', 'red'].includes(set.status)
        ? h(
            'div',
            { class: 'row say' },
            h('button', { class: 'no', onclick: () => act({ key: `take:${set.id}`, verb: 'reject' }) }, 'Drop all of them'),
          )
        : null,
    ),
  );
}

/** What a set of takes will cost and the most it may; the number is the person's to set. */
function takeMoney(s, n) {
  const e = s.takeCosts?.estimate;
  const count = () => Math.max(2, Number(n.value) || 3);
  const most = h('input', {
    type: 'number',
    min: '1',
    step: '1',
    value: String(Math.max(1, Math.ceil((e?.each || 1) * count() * 2.5))),
    'aria-label': 'The most it may cost, in dollars',
  });
  const line = h('span', { class: 'soft' });
  const say = () => {
    line.textContent = e ? `about ${usd(e.each * count())} (${e.from}); all sessions are ended at $` : 'all sessions are ended at $';
  };
  n.addEventListener('input', () => {
    most.value = String(Math.max(1, Math.ceil((e?.each || 1) * count() * 2.5)));
    say();
  });
  say();
  return { most, line };
}

export const takes = {
  name: 'Takes',
  count: () => 0,
  draw: (s, ui) => {
    const box = h('textarea', {
      placeholder: 'What should change in the game?',
      'aria-label': 'What should change in the game?',
      oninput: (e) => {
        ui.drafts['takes:new'] = e.target.value;
      },
    });
    box.value = ui.drafts['takes:new'] || '';
    const n = h('input', { type: 'number', min: '2', max: '5', value: '3', 'aria-label': 'How many takes' });
    const { most, line } = takeMoney(s, n);
    const go = () =>
      act({ key: 'takes:new', verb: 'start', note: box.value, value: { count: Number(n.value), maxUsd: Number(most.value) } });
    const a = s.takeCosts?.accepted;
    return [
      h('h2', {}, 'One wish, several takes of it'),
      h(
        'div',
        { class: 'card' },
        h(
          'div',
          {},
          box,
          h(
            'div',
            { class: 'row' },
            n,
            h('span', { class: 'soft' }, 'takes:'),
            line,
            most,
            h('button', { class: 'main', onclick: go }, 'Start'),
          ),
          a?.landed
            ? h('p', { class: 'soft' }, `So far ${a.landed} of ${a.sets} sets were kept: ${usd(a.each)} for each accepted take.`)
            : null,
        ),
      ),
      s.takes.map((t) => setOf(t, ui)),
    ];
  },
};

// ---------- the floor ----------
