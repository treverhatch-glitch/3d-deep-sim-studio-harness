/**
 * harness/visual-capture.mjs — 2.59.0: where a studio's game captures its pictures for a render task's visual proof
 * (harness/visual-proof.mjs), and what `task done` tells a render task to run (harness/verdict-split.mjs). A game that
 * isn't a Godot project names its own capture command in its check manifest: <root>/studio.gates.json
 * "visual": { "capture": "..." } (a protected file). Kept apart so the two modules don't import each other.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { activeGame } from './cartridge.mjs';

// A task's visual proof folder (before/ and after/). Here so visual-check and visual-proof share it without an import cycle.
export const proofDir = (task) => path.join(STUDIO_STATE_DIR, 'proof', task, 'visual');

const commandOf = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * The studio game's root and its visual capture command: its manifest's ("visual": { "capture" }), else its engine
 * track's (engine/<game>/engine.json "capture"). null when none. declared: the manifest names one, which is what turns
 * the task-done visual gate on; a track's own command only says how to capture.
 */
export function gameCapture() {
  let g = null;
  try { g = activeGame(); } catch { g = null; }
  const name = g?.name;
  if (!name) return { root: null, capture: null, manifest: null, declared: false };
  const track = commandOf(readJson(path.join(REPO_ROOT, 'engine', name, 'engine.json'), null)?.capture);
  const root = [`game/${name}`, `web/${name}`].find((r) => fs.existsSync(path.join(REPO_ROOT, r))) || null;
  if (!root) return { root: null, capture: track, manifest: null, declared: false };
  const manifest = `${root}/studio.gates.json`;
  const own = commandOf(readJson(path.join(REPO_ROOT, manifest))?.visual?.capture);
  return { root, capture: own || track, manifest, declared: Boolean(own), godot: fs.existsSync(path.join(REPO_ROOT, root, 'project.godot')) };
}

/** 2.59.0: what a render task without a visual result is told to run, for this studio's game (not always Godot). */
export function captureHint(task, t = {}) {
  const g = gameCapture();
  // A task on the Godot engine track captures its Godot project whatever the main game does.
  const godotTrack = /engine:godot/i.test(String(t.track || ''));
  if (godotTrack || (!g.capture && (g.godot || !g.root))) return `capture before/after (npm run visual -- capture ${task} before|after --godot <project>) and run npm run visual -- check ${task}`;
  if (g.capture) return `capture before/after (npm run visual -- capture ${task} before|after, the game's own capture command) and run npm run visual -- check ${task}`;
  return `this game has no capture command: the owner adds "visual": { "capture": "<a command that writes <camera>.png into {out}>" } to ${g.manifest} (a protected file), or the owner turns it off for this task (npm run task -- visual ${task} off --by <name> --why "…"); then npm run visual -- capture ${task} before|after and npm run visual -- check ${task}`;
}


/**
 * Is the render-task visual gate on? STUDIO_VISUAL_GATE=off turns it off and =on keeps it on whatever the game has.
 * Unset (the default): on, unless the studio's game is a web or engine game with its own folder that has no capture command
 * (no "visual": { "capture" } in its studio.gates.json and no Godot project): then the gate is off, with `note` saying so
 * (task done prints it once). { on, auto, note }. A task on the Godot engine track captures its Godot project: gate kept.
 */
export function visualGate(t = {}, env = process.env) {
  const v = String(env.STUDIO_VISUAL_GATE || '').trim().toLowerCase();
  if (v === 'off') return { on: false, auto: false, note: '' };
  if (v === 'on') return { on: true, auto: false, note: '' };
  const g = gameCapture();
  if (/engine:godot/i.test(String(t.track || '')) || g.declared || g.godot || !g.root) return { on: true, auto: true, note: '' };
  return { on: false, auto: true, note: `visual gate off: ${g.root} has no capture command (add "visual": { "capture": "..." } to ${g.manifest}, or set STUDIO_VISUAL_GATE=on to require one)` };
}
