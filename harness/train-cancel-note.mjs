/**
 * harness/train-cancel-note.mjs — what a train knows about its own cancel, and the one signal that records it.
 * A person's `train cancel` writes .studio/train/<engine>-cancel.json ({ train, by, why, at }) before it ends the
 * train; the run wrapper also leaves a cancel mark in a part's log. cancelFact reads that file for one train, so a
 * red can be classified with an explicit `cancelled: true` (harness/infra-red.mjs) instead of guessing from log text.
 * noteTrainCancelled writes the signal train_cancelled { engine, train, by, why, stage } once per cancel.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { signal as defaultSignal } from './signals.mjs';

/** The cancel file of an engine's train. */
export const cancelFileOf = (root, engine = 'unity') => path.join(root, '.studio', 'train', `${engine}-cancel.json`);

const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/**
 * Did a person cancel train `train`? The file must name that train (an older cancel of another train does not count).
 * { cancelled, by, why, at } (the last three null when not cancelled).
 */
export function cancelFact(root, engine, train) {
  const none = { cancelled: false, by: null, why: null, at: null };
  const j = readJson(cancelFileOf(root, engine), null);
  if (!j || typeof j !== 'object' || !train) return none;
  const named = [j.train, j.id, j.trainId].map((x) => (x == null ? '' : String(x)));
  if (!named.includes(String(train))) return none;
  return { cancelled: true, by: text(j.by, 60), why: text(j.why, 200), at: text(j.at, 40) };
}

/**
 * The same fact for a child process of the train: the run wrapper is given STUDIO_TRAIN_CANCEL as "<file>|<train id>".
 * The file is read at the time of the call. { cancelled, by, why, at }.
 */
export function cancelFactFromEnv(env = process.env) {
  const [file, id] = String(env.STUDIO_TRAIN_CANCEL || '').split('|');
  const none = { cancelled: false, by: null, why: null, at: null };
  if (!file || !id) return none;
  const j = readJson(file, null);
  if (!j || String(j.train ?? j.id ?? j.trainId ?? '') !== id) return none;
  return { cancelled: true, by: text(j.by, 60), why: text(j.why, 200), at: text(j.at, 40) };
}

/**
 * Writes signal train_cancelled. stage: what the train was doing (its lock record's stage). deps: { signal, emit }.
 * Returns the event written, or null.
 */
export function noteTrainCancelled({ engine, train, by = null, why = null, stage = null }, deps = {}) {
  const sig = deps.signal || defaultSignal;
  const meta = { engine: String(engine || ''), train: String(train || ''), by: by || null, why: why || null, stage: stage || null };
  const msg = `train ${meta.train} was cancelled${by ? ` by ${by}` : ''}${stage ? ` during ${stage}` : ''}`;
  return sig('train_cancelled', meta, { msg, emit: deps.emit });
}
