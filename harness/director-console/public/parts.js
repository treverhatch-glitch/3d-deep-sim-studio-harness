// The views of the Director Console. Each is { name, count(state), draw(state, ui) }; app.js draws the open one.
import { act, draw, h, picture, sound } from './app.js';
import { jobList, newGame } from './new.js';
import { setOf, takes } from './takes.js';
import { ago, many, plain, table, usd } from './words.js';

// ---------- what waits for a decision ----------

/** A button; one that needs words or a second thought opens a place for them under the card first. */
function decision(c, a, ui) {
  const open = () => {
    ui.open[c.key] = ui.open[c.key] === a.verb ? '' : a.verb;
    draw();
    document.getElementById(`say-${c.key}`)?.focus();
  };
  const cls = a.verb === 'approve' || a.main ? 'main' : a.verb === 'reject' ? 'no' : '';
  return h('button', { class: cls, onclick: a.note ? open : () => act({ key: c.key, verb: a.verb, value: a.value }) }, a.label);
}

function words(c, ui) {
  const a = c.actions.find((x) => x.verb === ui.open[c.key] && x.note);
  if (!a) return null;
  const box = h('textarea', {
    id: `say-${c.key}`,
    placeholder: a.note,
    'aria-label': a.note,
    oninput: (e) => {
      ui.drafts[c.key] = e.target.value;
    },
  });
  box.value = ui.drafts[c.key] || '';
  const go = () => act({ key: c.key, verb: a.verb, note: box.value });
  return h(
    'div',
    { class: 'say' },
    box,
    h(
      'div',
      { class: 'row' },
      h('button', { class: a.verb === 'reject' ? 'no' : 'main', onclick: go }, a.label),
      h(
        'button',
        {
          onclick: () => {
            ui.open[c.key] = '';
            draw();
          },
        },
        'Cancel',
      ),
    ),
  );
}

function card(c, ui) {
  const due = c.due
    ? h(
        'p',
        { class: 'soft' },
        `With no answer by ${new Date(c.due).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} it goes with "${c.fallback}".`,
      )
    : null;
  return h(
    'article',
    { class: c.image ? 'card pic' : 'card' },
    c.image ? picture(c.image, c.title) : null,
    h(
      'div',
      {},
      h('span', { class: 'soft' }, [c.kind, c.by && `from ${c.by}`, ago(c.at)].filter(Boolean).join(', ')),
      h('h3', {}, c.title),
      c.detail ? h('p', {}, c.detail) : null,
      c.sound ? sound(c.sound) : null,
      due,
      h(
        'div',
        { class: 'row' },
        c.actions.map((a) => decision(c, a, ui)),
      ),
      words(c, ui),
    ),
  );
}

const readyTakes = (s) => s.takes.filter((t) => t.status === 'ready');
const decide = {
  name: 'Decide',
  count: (s) => s.decide.length + readyTakes(s).length + s.commands.length,
  draw: (s, ui) => [
    s.decide.length || readyTakes(s).length
      ? null
      : h('p', {}, s.commands.length ? 'No decision here waits for you.' : 'Nothing waits for you.'),
    s.decide.map((c) => card(c, ui)),
    readyTakes(s).length ? [h('h2', {}, 'Takes ready to compare'), readyTakes(s).map((t) => setOf(t, ui))] : null,
    s.commands.length
      ? [h('h2', {}, 'Needs a command, because it needs your key or signature'), s.commands.map((l) => h('p', {}, h('code', {}, l)))]
      : null,
  ],
};

// ---------- takes ----------

const mark = (v) => (/^(pass|ok|green)$/.test(v) ? 'go' : /^(fail|red|crash)/.test(v) ? 'stop' : 'wait');
function record(r) {
  const why = r.stages.find((x) => x.status === 'fail')?.why;
  return h(
    'div',
    { class: 'card' },
    h(
      'div',
      {},
      h('span', { class: mark(r.verdict) }, r.verdict),
      ' ',
      h('strong', {}, plain(r.domain)),
      h('span', { class: 'soft' }, ` ${r.key}, ${ago(r.at)}`),
      h(
        'div',
        { class: 'stages' },
        r.stages.map((x) => h('span', { class: mark(x.status), title: x.why }, plain(x.id))),
      ),
      why ? h('p', { class: 'stop' }, why) : null,
    ),
  );
}
const floor = {
  name: 'Floor',
  count: () => 0,
  draw: (s) => {
    const f = s.floor;
    return [
      h('h2', {}, 'At work now'),
      f.agents.length
        ? table(
            ['Who', 'Model', 'Task', 'Since'],
            f.agents.map((a) => [a.name, a.model || a.tool, a.task || 'none', ago(a.since)]),
          )
        : h('p', {}, 'No session is running.'),
      h('h2', {}, 'Landed in the last day'),
      f.landed.length
        ? table(
            ['Task', 'Where', 'When'],
            f.landed.map((l) => [l.task, l.engine || 'web', ago(l.at)]),
          )
        : h('p', {}, 'Nothing landed.'),
      h('h2', {}, 'Builds kept'),
      f.builds.length
        ? table(
            ['Build', 'Verdict', 'When'],
            f.builds.map((b) => [b.name, h('span', { class: mark(b.outcome) }, b.outcome), ago(b.at)]),
          )
        : h('p', {}, 'No build is kept (engines.<x>.builds.dir in studio/game.json).'),
      h('h2', {}, 'The last run of each pipeline'),
      f.records.length ? f.records.map(record) : h('p', {}, 'No pipeline has run yet.'),
    ];
  },
};

// ---------- before and after ----------

function wipe(p) {
  if (!p.after) return h('div', { class: 'shot none' }, 'no picture');
  if (!p.before) return [picture(p.after, plain(p.name), 'shot'), h('p', { class: 'soft' }, 'No approved picture to hold it against yet.')];
  const after = picture(p.after, `${plain(p.name)}, now`, 'shot after');
  const set = (v) => {
    after.style.clipPath = `inset(0 0 0 ${v}%)`;
  };
  set(50);
  return [
    h('div', { class: 'wipe' }, after, picture(p.before, `${plain(p.name)}, approved`, 'shot')),
    h('input', {
      type: 'range',
      min: '0',
      max: '100',
      value: '50',
      'aria-label': `${plain(p.name)}: approved on the left, now on the right`,
      oninput: (e) => set(e.target.value),
    }),
  ];
}
const look = {
  name: 'Look',
  count: () => 0,
  draw: (s) =>
    s.look
      ? [
          h(
            'p',
            {},
            `The newest tour, ${ago(s.look.at)}${s.look.commit ? `, commit ${s.look.commit.slice(0, 8)}` : ''}. Left of the slider: the approved picture. Right: now.`,
          ),
          s.look.problems.map((t) => h('p', { class: 'stop' }, t)),
          h(
            'div',
            { class: 'look' },
            s.look.shots.map((p) => h('figure', {}, wipe(p), h('figcaption', { class: 'soft' }, plain(p.name)))),
          ),
        ]
      : h('p', {}, 'No tour has been taken yet: it runs after a land that makes a build.'),
};

// ---------- sliders ----------

const GROUPS = { sim: 'Rules', camera: 'Camera', light: 'Light', move: 'Movement' };
function knob(k) {
  const now = h('input', {
    type: 'number',
    min: k.min,
    max: k.max,
    step: k.step || 'any',
    value: String(k.value),
    'aria-label': `${k.label}, number`,
  });
  const bar = h('input', { type: 'range', min: String(k.min), max: String(k.max), step: String(k.step || 'any'), 'aria-label': k.label });
  bar.value = k.value;
  let waiting = false;
  let next = null;
  const move = async (v) => {
    // one request at a time, and always the newest value
    next = Number(v);
    now.value = v;
    bar.value = v;
    if (waiting) return;
    waiting = true;
    while (next !== null) {
      const go = next;
      next = null;
      const r = await act({ key: `tune:${k.id}`, verb: 'set', value: go }, { quiet: true });
      if (r.knob) Object.assign(k, r.knob);
    }
    waiting = false;
  };
  bar.addEventListener('input', () => move(bar.value));
  now.addEventListener('change', () => move(now.value));
  return h(
    'div',
    { class: 'knob' },
    h('span', {}, k.label, k.atStart ? h('span', { class: 'soft' }, ' (new game)') : null),
    bar,
    now,
    h('button', { title: `Back to ${k.default}`, onclick: () => move(k.default) }, 'Reset'),
  );
}
const diffOf = (text) =>
  h(
    'pre',
    {},
    text.split('\n').map((l) => h('span', { class: /^\+(?!\+)/.test(l) ? 'add' : /^-(?!-)/.test(l) ? 'del' : null }, `${l}\n`)),
  );
const tuning = {
  name: 'Tune',
  count: () => 0,
  draw: (s, ui) => {
    const t = s.tuning;
    const kept = ui.diff ? [h('h2', {}, 'What was kept'), diffOf(ui.diff)] : null;
    if (!t.open)
      return [
        h('p', {}, "Move the running game's numbers and see it change. Nothing is written until you keep it."),
        h('button', { class: 'main', onclick: () => act({ key: 'tune:game', verb: 'open' }) }, 'Open the game'),
        kept,
      ];
    const groups = Object.groupBy
      ? Object.groupBy(t.knobs, (k) => k.id.split('.')[0])
      : t.knobs.reduce((o, k) => {
          (o[k.id.split('.')[0]] ||= []).push(k);
          return o;
        }, {});
    return [
      t.why ? h('p', { class: 'stop' }, t.why) : null,
      Object.entries(groups).map(([g, list]) => [h('h2', {}, GROUPS[g] || plain(g)), list.map(knob)]),
      h(
        'div',
        { class: 'row say' },
        h('button', { class: 'main', onclick: () => act({ key: 'tune:game', verb: 'keep' }) }, 'Keep these values'),
        h('button', { onclick: () => act({ key: 'tune:game', verb: 'close' }) }, 'Close the game'),
      ),
      kept,
    ];
  },
};

// ---------- cost ----------

const cost = {
  name: 'Cost',
  count: () => 0,
  draw: (s) => {
    if (!s.cost) return h('p', {}, 'The spend record could not be read.');
    const most = Math.max(0.01, ...s.cost.days.map((d) => d.usd));
    const bars = s.cost.days.map((d) => {
      const bar = h('i');
      bar.style.height = `${(d.usd / most) * 80}%`;
      return h('div', {}, usd(d.usd), bar, d.day);
    });
    const heads = ['Model', '#Sessions', '#Read', '#From cache', '#Written', '#Cost'];
    const rows = (l) => l.map((r) => [r.name, String(r.sessions), many(r.tokensIn), many(r.cacheRead), many(r.tokensOut), usd(r.usd)]);
    const part = (title, l) => [h('h2', {}, title), l.length ? table(heads, rows(l)) : h('p', {}, 'No session.')];
    return [
      h('h2', {}, 'The last seven days'),
      h('div', { class: 'days' }, bars),
      h('p', { class: 'soft' }, 'At the price of the API. Work in your own chats and IDE is not counted.'),
      part('Today, by model', s.cost.today),
      part('Seven days, by model', s.cost.week),
      s.cost.byTask.length ? [h('h2', {}, 'What the dearest tasks took'), table(['Task', ...heads.slice(1)], rows(s.cost.byTask))] : null,
      s.cost.budgets.length
        ? [
            h('h2', {}, 'Budgets'),
            table(
              ['For', '#Spent', '#Of', '#Share'],
              s.cost.budgets.map((b) => [b.name, usd(b.spent), usd(b.usd), `${Math.round(b.pct)}%`]),
            ),
          ]
        : null,
    ];
  },
};

export const VIEWS = { new: newGame, decide, takes, floor, look, tune: tuning, cost };
