/**
 * harness/director-console/actions.mjs — what a button of the console does. Each goes through the studio's own command for it,
 * so its rules hold and its record is written as if the person had typed it; the console decides nothing itself.
 *   runAction({ key, verb, note, value }, { by, root, deps }) -> { ok, message }
 * What needs the owner's key (protected files, a signature) has no button here: the page shows the command.
 */
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cut, isObj } from '../helpers.mjs';

const HARNESS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const no = (message) => ({ ok: false, message });
const said = (r) => ({ ok: r.ok === true, message: String(r.message || r.next || r.why
  || (r.ok ? 'Done.' : 'It was refused, and did not say why.')) });
const NOTE_MAX = 1000;

/** A command of the studio, as a person types it. */
function command(file, args, { root }) {
  const r = spawnSync(process.execPath, [path.join(HARNESS, file), ...args], { cwd: root, encoding: 'utf8', windowsHide: true,
    timeout: 120000 });
  const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split('\n').filter((l) => l.trim()).slice(-3).join(' ');
  return { ok: r.status === 0, message: cut(text || (r.error ? r.error.message : `it ended with exit ${r.status}`), 500) };
}

const HANDLERS = {
  async ask(id, { verb, note, value }, { by, ask }) {
    const words = { approve: 'yes', reject: 'no', option: value, change: note }[verb];
    if (!words) return no('Say your answer.');
    const { answer, runAskAction } = ask || await import('../ask.mjs');
    const r = answer(id, words, by);
    if (!r.ok) return said(r);
    const next = await runAskAction(r.ask, by);
    return { ok: true, message: next?.next || `${id} is answered: ${words}` };
  },
  async design(id, { verb, note }, { by, art }) {
    const a = art || await import('../art.mjs');
    if (verb === 'approve') return said(await a.approve(id, by, note));
    if (verb === 'change') return note ? said(await a.changes(id, note, by)) : no('Say what to change.');
    return verb === 'reject' ? said(await a.reject(id, note, by)) : null;
  },
  held(id, { verb, note }, { by, root, run }) {
    if (verb === 'approve') return run('task.mjs', ['unhold', id, '--by', by], { root });
    if (verb === 'reject') return note ? run('task.mjs', ['drop', id, '--by', by, '--why', note], { root })
      : no('Say why: it is written on the task.');
    return null;
  },
  forced(id, { verb, note }, { by, root, run }) {
    if (verb === 'approve') return run('task.mjs', ['review', id, '--close', '--by', by, ...(note ? ['--note', note] : [])], { root });
    if (verb === 'change') return note ? run('task.mjs', ['review', id, '--reopen', '--by', by, '--note', note], { root })
      : no('Say what is missing.');
    return null;
  },
  async take(id, { verb, value }, { by, root, takes }) {
    const t = takes || await import('../takes.mjs');
    if (verb === 'pick') {
      const r = t.pickTake(id, String(value), { by, root });
      if (!r.ok) return no(r.why);
      const left = r.left.length ? ` These would not go: ${r.left.join(', ')}` : '';
      return { ok: true, message: `Take ${value} of ${id} is landing: every gate runs first.${left}` };
    }
    if (verb !== 'reject') return null;
    const r = t.dropTakes(id, { by, root });
    return r.ok ? { ok: true, message: `${id} is dropped.` } : no(r.why);
  },
  async takes(_id, { verb, note, value }, { by, root, takes }) {
    if (verb !== 'start') return null;
    const t = takes || await import('../takes.mjs');
    const r = t.startTakes({ prompt: note, count: value, by }, { root });
    return r.ok ? { ok: true, message: `${r.set.id}: ${r.set.takes.length} sessions are at work.` } : no(r.why);
  },
  async tune(id, { verb, value }, { by, root, tuning, run }) {
    const t = tuning || await import('../live-tuning.mjs');
    if (id === 'game' && verb === 'open') return run('live-tuning.mjs', ['open'], { root, wait: false });
    if (id === 'game' && verb === 'close') return run('live-tuning.mjs', ['close'], { root });
    if (id === 'game' && verb === 'keep') return kept(t, { root, by });
    if (verb !== 'set' || !Number.isFinite(value)) return null;
    const r = t.tune(t.openBox(root), { [id]: value }, { waitSec: 5 });
    if (r.error || r.refused.length) return no(r.error || r.refused.join('; '));
    return { ok: true, message: '', knob: r.knobs.find((k) => k.id === id) };
  },
};

function kept(t, { root, by }) {
  const live = t.tune(t.openBox(root));
  if (live.error) return no(live.error);
  const pick = (f) => Object.fromEntries(live.knobs.map((k) => [k.id, k[f]]));
  const r = t.keep({ root, values: pick('value'), defaults: pick('default'), by });
  if (r.error) return no(r.error);
  return r.same ? { ok: true, message: 'The game plays with these values already.' }
    : { ok: true, message: `Kept on the branch ${r.branch}. ${r.notes.join(' ')}`.trim(), diff: r.diff };
}

/** Starting a game takes a minute: the page sees it open on its next look. */
function start(file, args, { root }) {
  const child = spawn(process.execPath, [path.join(HARNESS, file), ...args], { cwd: root, detached: true, stdio: 'ignore',
    windowsHide: true });
  child.unref();
  return { ok: true, message: 'The game is starting. Its sliders show here when it is up.' };
}

export async function runAction(want, { by, root, deps = {} }) {
  if (!isObj(want) || typeof want.key !== 'string' || typeof want.verb !== 'string') return no('That is no action.');
  const [kind, id = ''] = want.key.split(':', 2);
  if (!Object.hasOwn(HANDLERS, kind) || !/^[\w.-]{0,80}$/.test(id)) return no(`There is nothing called ${cut(want.key, 60)}.`);
  const note = typeof want.note === 'string' ? want.note.trim().slice(0, NOTE_MAX) : '';
  const run = deps.run || ((file, args, o) => (o.wait === false ? start(file, args, o) : command(file, args, o)));
  try {
    return await HANDLERS[kind](id, { verb: want.verb, note, value: want.value }, { by, root, ...deps, run })
      || no(`${kind} has no action ${cut(want.verb, 40)}.`);
  } catch (e) { return no(cut(e.message, 400)); }
}
