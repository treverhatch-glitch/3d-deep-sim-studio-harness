/**
 * harness/done-gates.mjs — the file gates of 3.8.0 that a task's close runs after the asset gate, in one call:
 * the audio gate (harness/audio-done.mjs) on the sound files the task changed, the dialogue check
 * (harness/dialogue-done.mjs) on its dialogue files, then the walkable gate (harness/world-done.mjs) for a level
 * whose folders it changed. The first refusal is returned; nothing to say: null.
 */
import { audioGateAtDone } from './audio-done.mjs';
import { dialogueAtDone } from './dialogue-done.mjs';
import { walkableAtDone } from './world-done.mjs';

export const fileGatesAtDone = (target, agent, checkOnly) => audioGateAtDone(target, agent, checkOnly)
  || dialogueAtDone(target) || walkableAtDone(target, { agent });
