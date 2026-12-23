// The Director Console's page: asks the server for the studio's state, draws the open view, sends decisions.
// Everything the studio says is put on the page as text, never as HTML: agents wrote much of it.
import { jobList } from './new.js';
import { VIEWS } from './parts.js';

const key = location.hash.slice(1) || sessionStorage.getItem('console-key') || '';
if (location.hash) {
  sessionStorage.setItem('console-key', key);
  history.replaceState(null, '', location.pathname);
}

const ui = { state: null, view: sessionStorage.getItem('console-view') || '', open: {}, shot: {}, drafts: {}, diff: '' };
const pictures = new Map();
const $ = (id) => document.getElementById(id);

export async function ask(path, body) {
  const r = await fetch(path, {
    headers: { 'x-console-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  return r.headers.get('content-type')?.startsWith('application/json') ? r.json() : r.blob();
}

/** An element with its properties and children; a string becomes text. */
export function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false && x !== ''));
  return e;
}

/** A picture the state named by id; it is asked for once. */
export function picture(id, alt, cls = '') {
  const img = h('img', { alt, class: cls });
  if (!pictures.has(id))
    pictures.set(
      id,
      ask(`/api/file/${id}`).then((b) => (b instanceof Blob ? URL.createObjectURL(b) : '')),
    );
  pictures.get(id).then((url) => {
    if (url) img.src = url;
  });
  return img;
}
export const sound = (id) => {
  const a = h('audio', { controls: true });
  ask(`/api/file/${id}`).then((b) => {
    if (b instanceof Blob) a.src = URL.createObjectURL(b);
  });
  return a;
};

function notice(text, good = true) {
  $('notice').textContent = text;
  $('notice').className = good ? '' : 'bad';
  $('notice').hidden = !text;
}

/** Sends a decision and says what came of it. */
export async function act(want, { quiet = false } = {}) {
  let r;
  try {
    r = await ask('/api/act', want);
  } catch {
    r = { ok: false, message: 'The console does not answer. Is it still running?' };
  }
  if (!quiet || !r.ok) notice(r.message, r.ok);
  if (r.diff) ui.diff = r.diff;
  if (r.ok) delete ui.drafts[want.key];
  if (!quiet) await refresh(true);
  return r;
}

function drawTabs() {
  $('tabs').replaceChildren(
    ...Object.entries(VIEWS).map(([id, v]) => {
      const n = v.count?.(ui.state) || 0;
      return h(
        'button',
        { 'aria-current': id === ui.view ? 'page' : null, onclick: () => show(id) },
        v.name,
        n ? h('b', {}, String(n)) : null,
      );
    }),
  );
}

export function draw() {
  if (!ui.state || !VIEWS[ui.view]) return;
  $('game').textContent = ui.state.game;
  $('who').textContent = `you decide as ${ui.state.by}`;
  document.title = `${VIEWS.decide.count(ui.state) ? `(${VIEWS.decide.count(ui.state)}) ` : ''}${ui.state.game} console`;
  drawTabs();
  const at = window.scrollY;
  $('view').replaceChildren(
    ...[jobList(ui.state)].flat(9).filter(Boolean),
    ...[VIEWS[ui.view].draw(ui.state, ui)].flat(9).filter(Boolean),
    ...(ui.state.trouble.length ? [h('h2', {}, 'Could not be read'), ...ui.state.trouble.map((t) => h('p', { class: 'stop' }, t))] : []),
  );
  window.scrollTo(0, at);
}

function show(id) {
  ui.view = id;
  sessionStorage.setItem('console-view', id);
  notice('');
  draw();
  $('view').focus({ preventScroll: true });
}

let last = '';
/** A person who types or drags is not interrupted by a redraw. */
const busy = () => ['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName);
async function refresh(now = false) {
  let s;
  try {
    s = await ask('/api/state');
  } catch {
    notice('The console does not answer. Is it still running?', false);
    return;
  }
  if (s.ok === false) {
    notice(s.message, false);
    return;
  }
  const text = JSON.stringify({ ...s, at: 0 });
  if (!now && (text === last || busy())) return;
  last = text;
  ui.state = s;
  draw();
}

await refresh(true);
/** Where a person starts: at the new game while there is none or its stages wait, else at what waits for a decision. */
const first = (d) => (d && (d.kept ? d.stages.some((x) => x.state !== 'done') : !d.game) ? 'new' : 'decide');
if (!VIEWS[ui.view]) {
  ui.view = first(ui.state?.direction);
  draw();
}
/** While a job runs its bar moves; else a look every five seconds is enough. */
const soon = () => (ui.state?.jobs?.some((j) => j.status === 'running') ? 1000 : 5000);
const look = () =>
  setTimeout(async () => {
    if (!document.hidden) await refresh();
    look();
  }, soon());
look();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
