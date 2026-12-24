/**
 * harness/director-console/actions.mjs — what a button of the console does. Each goes through the studio's own command for it,
 * so its rules hold and its record is written as if the person had typed it; the console decides nothing itself.
 *   runAction({ key, verb, note, value }, { by, root, deps }) -> { ok, message }
 * What needs the owner's key (protected files, a signature) has no button here: the page shows the command.
 */
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cut, isObj } from '../helpers.mjs';

const HARNESS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const no = (message) => ({ ok: false, message });
const said = (r) => ({
  ok: r.ok === true,
  message: String(r.message || r.next || r.why || (r.ok ? 'Done.' : 'It was refused, and did not say why.')),
});
const NOTE_MAX = 1000;

/** The last lines a command said. */
const tail = (text) =>
  cut(
    text
      .trim()
      .split('\n')
      .filter((l) => l.trim())
      .slice(-3)
      .join(' '),
    500,
  );

/** A command of the studio, as a person types it. The server answers others while it runs. */
function command(file, args, { root, whole = false }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(HARNESS, file), ...args], { cwd: root, windowsHide: true, timeout: 120000 });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('error', (e) => resolve(no(cut(e.message, 500))));
    child.on('close', (status) => {
      const text = `${out}\n${err}`;
      resolve({ ok: status === 0, message: (whole ? text : tail(text)) || `it ended with exit ${status}` });
    });
  });
}

const HANDLERS = {
  idea(id, { verb, note }, { by, root, run }) {
    if (verb === 'approve') return run('task.mjs', ['yes', id, '--by', by], { root });
    return verb === 'reject' ? run('task.mjs', ['drop', id, '--by', by, '--why', note || 'not now'], { root }) : null;
  },
  async parked(id, { verb, note }, { by, root, run }) {
    if (verb === 'reject')
      return note ? run('task.mjs', ['drop', id, '--by', by, '--why', note], { root }) : no('Say why: it is written on the task.');
    if (verb === 'change') {
      const n = note ? await run('task.mjs', ['note', id, note, '--by', by], { root }) : no('Say what the next agent should know.');
      if (!n.ok) return n;
    }
    return ['approve', 'change'].includes(verb) ? run('task.mjs', ['unpark', id, '--by', by], { root }) : null;
  },
  async design(id, { verb, note }, { by, art }) {
    const a = art || (await import('../art.mjs'));
    if (verb === 'approve') return said(await a.approve(id, by, note));
    if (verb === 'change') return note ? said(await a.changes(id, note, by)) : no('Say what to change.');
    return verb === 'reject' ? said(await a.reject(id, note, by)) : null;
  },
  held(id, { verb, note }, { by, root, run }) {
    if (verb === 'approve') return run('task.mjs', ['unhold', id, '--by', by], { root });
    if (verb === 'reject')
      return note ? run('task.mjs', ['drop', id, '--by', by, '--why', note], { root }) : no('Say why: it is written on the task.');
    return null;
  },
  forced(id, { verb, note }, { by, root, run }) {
    if (verb === 'approve') return run('task.mjs', ['pending', id, '--close', '--by', by, ...(note ? ['--note', note] : [])], { root });
    if (verb === 'change')
      return note ? run('task.mjs', ['pending', id, '--reopen', '--by', by, '--note', note], { root }) : no('Say what is missing.');
    return null;
  },
  async take(id, { verb, value }, { by, root, takes }) {
    const t = takes || (await import('../takes.mjs'));
    if (verb === 'pick') {
      const r = t.pickTake(id, String(value), { by, root });
      if (!r.ok) return no(r.why);
      return { ok: true, message: `Take ${value} of ${id} is landing: every gate runs first. The other takes stay until it has landed.` };
    }
    if (verb !== 'reject') return null;
    const r = t.dropTakes(id, { by, root });
    return r.ok ? { ok: true, message: `${id} is dropped.` } : no(r.why);
  },
  async takes(_id, { verb, note, value }, { by, root, takes }) {
    if (verb !== 'start') return null;
    const t = takes || (await import('../takes.mjs'));
    const asked = isObj(value) ? value : { count: value };
    const r = t.startTakes({ prompt: note, count: asked.count, maxUsd: asked.maxUsd, by }, { root });
    return r.ok ? { ok: true, message: `${r.set.id}: ${r.set.takes.length} sessions are at work.` } : no(r.why);
  },
  /** The direction of a new game: shaped as the person types, kept, made, and said yes to stage by stage. */
  async new(id, { verb, value }, { by, root, jobs }) {
    const d = await import('../direction.mjs');
    const j = jobs || (await import('./jobs.mjs'));
    if (id === 'game' && verb === 'shape') return { ok: true, message: '', draft: draftOf(d, value) };
    if (id === 'game' && verb === 'keep') {
      const { direction, problems } = d.shape(isObj(value) ? value : {});
      return problems.length ? no(problems.join('; ')) : d.keepDirection(direction, { root, by });
    }
    if (id === 'game' && verb === 'make')
      return j.startJob({ root, key: 'new:make', title: 'Making the first playable', steps: [['../scripts/new-game.mjs', '--directed']] });
    if (id === 'game' && verb === 'open')
      return j.startJob({
        root,
        key: 'new:open',
        title: 'Building the game and opening it',
        steps: [
          ['engine.mjs', 'build'],
          ['live-tuning.mjs', 'open'],
        ],
      });
    if (id === 'game' && verb === 'picture') {
      const price = (await import('../estimate.mjs')).estimatePaid('image', 1, root);
      if (price.usd === null) return no(`${price.why}: a paid button here needs one.`);
      return j.startJob({
        root,
        key: 'new:picture',
        title: 'Making a concept picture',
        steps: [['assets.mjs', 'target', 'concept', '--views', 'front', '--by', by]],
      });
    }
    if (verb !== 'approve') return null;
    const r = d.approveStage(id, by, { root });
    if (r.ok && id === 'concept')
      j.startJob({ root, key: 'new:make', title: 'Making the first playable', steps: [['../scripts/new-game.mjs', '--directed']] });
    return r;
  },
  async job(id, { verb }, { by, root, jobs }) {
    const j = jobs || (await import('./jobs.mjs'));
    return verb === 'stop' ? j.stopJob(root, id, by) : null;
  },
  async tune(id, { verb, value }, { by, root, tuning, run }) {
    const t = tuning || (await import('../live-tuning.mjs'));
    if (id === 'game' && verb === 'open') return run('live-tuning.mjs', ['open'], { root, wait: false });
    if (id === 'game' && verb === 'close') return run('live-tuning.mjs', ['close'], { root });
    if (id === 'game' && verb === 'keep') return kept(t, { root, by, apart: !tuning });
    if (verb !== 'set' || !Number.isFinite(value)) return null;
    const r = await (t.tuneAsync || t.tune)(t.openBox(root), { [id]: value }, { waitSec: 5 });
    if (r.error || r.refused.length) return no(r.error || r.refused.join('; '));
    return { ok: true, message: '', knob: r.knobs.find((k) => k.id === id) };
  },
};

/** keep plays the recorded games again, which takes a while: in a process of its own, so that the page is answered meanwhile. */
async function keptApart({ root, by }) {
  const r = await command('live-tuning.mjs', ['keep', '--json', '--by', by], { root, whole: true });
  if (!r.ok) return no(tail(r.message));
  try {
    return JSON.parse(r.message.split('\n').find((l) => l.startsWith('{')));
  } catch {
    return { error: tail(r.message) };
  }
}

async function kept(t, { root, by, apart }) {
  if (apart) return keptAs(await keptApart({ root, by }));
  const live = await (t.tuneAsync || t.tune)(t.openBox(root));
  if (live.error) return no(live.error);
  const pick = (f) => Object.fromEntries(live.knobs.map((k) => [k.id, k[f]]));
  return keptAs(t.keep({ root, values: pick('value'), defaults: pick('default'), ranges: t.rangesOf?.(live.knobs), by }));
}

function keptAs(r) {
  if (r.ok === false) return r;
  if (r.error) return no(r.error);
  return r.same
    ? { ok: true, message: 'The game plays with these values already.' }
    : { ok: true, message: `Kept on the branch ${r.branch}. ${r.notes.join(' ')}`.trim(), diff: r.diff };
}

/** What a direction would be, to look at while it is typed. */
function draftOf(d, value) {
  const { direction, problems, unheard } = d.shape(isObj(value) ? value : {});
  const guessed = !direction.heard.includes('genre') && !value?.genre;
  if (problems.some((p) => p.includes('is not one of'))) return { direction, problems, colours: [] };
  const kit = d.kitFor(direction);
  return {
    direction,
    problems,
    unheard,
    guessed,
    kind: kit.title,
    colours: Object.values(d.rolesOf(direction)),
    win: kit.win,
    controls: kit.controls,
  };
}

/** How long a start is watched for an early end. */
const START_WATCH_MS = 4000;

/** Starting a game takes a minute: a failure that comes at once is said, else the page sees it open on its next look. */
function start(file, args, { root }) {
  const log = path.join(root, '.studio', 'console-start.log');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const fd = fs.openSync(log, 'w');
  const child = spawn(process.execPath, [path.join(HARNESS, file), ...args], {
    cwd: root,
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  fs.closeSync(fd);
  return new Promise((resolve) => {
    const later = () => resolve({ ok: true, message: 'The game is starting. Its sliders show here when it is up.' });
    const timer = setTimeout(() => {
      child.unref();
      later();
    }, START_WATCH_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve(no(cut(e.message, 500)));
    });
    child.on('exit', (status) => {
      clearTimeout(timer);
      if (status === 0) later();
      else resolve(no(tail(fs.readFileSync(log, 'utf8')) || `it ended with exit ${status}`));
    });
  });
}

export async function runAction(want, { by, root, deps = {} }) {
  if (!isObj(want) || typeof want.key !== 'string' || typeof want.verb !== 'string') return no('That is no action.');
  const [kind, id = ''] = want.key.split(':', 2);
  if (!Object.hasOwn(HANDLERS, kind) || !/^[\w.-]{0,80}$/.test(id)) return no(`There is nothing called ${cut(want.key, 60)}.`);
  const note = typeof want.note === 'string' ? want.note.trim().slice(0, NOTE_MAX) : '';
  const run = deps.run || ((file, args, o) => (o.wait === false ? start(file, args, o) : command(file, args, o)));
  try {
    return (
      (await HANDLERS[kind](id, { verb: want.verb, note, value: want.value }, { by, root, ...deps, run })) ||
      no(`${kind} has no action ${cut(want.verb, 40)}.`)
    );
  } catch (e) {
    return no(cut(e.message, 400));
  }
}
