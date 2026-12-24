#!/usr/bin/env node
/**
 * scripts/new-studio.mjs — start another game next to this one, inside the harness.
 * npm run new-studio -- --name "Moss Garden" [--dir ../moss-garden] [--from origin|local] [--no-install]
 * It clones the harness next to this folder (from GitHub, or this clone with --from local); copies this studio's .env;
 * installs, runs setup, makes it safe (preflight --fix) and starts a fresh
 * studio with the name; writes START-HERE.md with the exact next commands. Nothing in this studio changes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applySetup, saveSetup } from './studio-setup.mjs';
import { flagOf } from '../harness/helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = flagOf(argv);
if (flag('save-setup')) {
  const r = saveSetup(flag('save-setup'), ROOT);
  console.log(
    r.ok
      ? `[new-studio] Saved this studio's setup (${r.saved} file(s), ${r.settings} setting(s), no keys) to ${r.dir}.\nStart a game with it: npm run new-studio -- --name "<game>" --setup ${r.dir}`
      : r.message,
  );
  process.exit(r.ok ? 0 : 1);
}
const name = flag('name');
if (!name) {
  console.error('Name the new game: npm run new-studio -- --name "<game name>" [--dir <folder>] [--setup <folder>|this]');
  process.exit(1);
}
const setupFrom = flag('setup');
if (setupFrom && setupFrom !== 'this' && !fs.existsSync(path.resolve(setupFrom))) {
  console.error(`No setup folder at ${setupFrom}. Make one with: npm run new-studio -- --save-setup <folder>`);
  process.exit(1);
}
const slug =
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'new-game';
const dir = path.resolve(flag('dir') || path.join(path.dirname(ROOT), slug));
if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
  console.error(`${dir} already exists and isn't empty. Pick another --dir.`);
  process.exit(1);
}
const sh = (cmd, args, cwd = ROOT, quiet = false) => {
  // Only npm needs a shell on Windows (npm.cmd); with a shell, arguments with spaces would split.
  const r = spawnSync(cmd, args, {
    windowsHide: true,
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32' && cmd === 'npm',
    stdio: quiet ? 'pipe' : 'inherit',
  });
  return r;
};
const step = (msg) => console.log(`\n[new-studio] ${msg}`);

// 1. Clone. From GitHub by default, so the new studio gets the harness without this game's files.
const origin = (sh('git', ['remote', 'get-url', 'origin'], ROOT, true).stdout || '').trim();
const from = flag('from') || (origin ? 'origin' : 'local');
step(`Cloning the harness ${from === 'origin' ? `from ${origin}` : 'from this clone'} into ${dir}`);
let cloned = from === 'origin' && origin ? sh('git', ['clone', '--quiet', origin, dir]) : { status: 1 };
if (cloned.status !== 0) {
  if (from === 'origin') console.log('[new-studio] Cloning from GitHub failed; using this clone instead.');
  cloned = sh('git', ['clone', '--quiet', ROOT, dir]);
  if (cloned.status === 0 && origin) {
    sh('git', ['remote', 'set-url', 'origin', origin], dir, true);
    // This clone's own idea of main can be months old. A new studio's work is counted from where the studio began.
    sh('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], dir, true);
  }
}
if (cloned.status !== 0) {
  console.error('[new-studio] git clone failed; nothing else was done.');
  process.exit(1);
}

// 2. Settings: this studio's .env and the game's own results folder note.
const envFile = path.join(ROOT, '.env');
let env = fs.existsSync(envFile)
  ? fs.readFileSync(envFile, 'utf8')
  : fs.existsSync(path.join(dir, '.env.example'))
    ? fs.readFileSync(path.join(dir, '.env.example'), 'utf8')
    : '';
env = `${env.replace(/^HUB_PORT=.*(\r?\n|$)/m, '').replace(/\s*$/, '\n')}`;
env += `# ${name}: a separate studio.\n`;
fs.writeFileSync(path.join(dir, '.env'), env);
step(`.env copied${fs.existsSync(envFile) ? ' from this studio' : ' from .env.example'}`);

// 3. Install, set up, make safe, fresh studio.
if (!argv.includes('--no-install')) {
  step('npm install');
  if (sh('npm', ['install', '--no-audit', '--no-fund'], dir).status !== 0)
    console.log('[new-studio] npm install failed; run it yourself in the new folder.');
}
step('Setup, a fresh studio, and preflight');
sh(process.execPath, ['scripts/setup.mjs'], dir, true);
const reset = sh(process.execPath, ['scripts/studio-reset.mjs', '--name', name, '--yes'], dir, true);
if (reset.status !== 0) console.log(`[new-studio] studio:reset said:\n${reset.stdout}${reset.stderr}`);
// A setup (yours, your agent's, or this studio's with --setup this): roles, skills, departments, budget,
// pace, a game template, intake answers. Never keys, never the harness.
let intakeDone = false;
if (setupFrom) {
  let src = setupFrom;
  if (setupFrom === 'this') {
    src = path.join(dir, '.studio', 'setup-from-parent');
    saveSetup(src, ROOT);
  }
  const r = applySetup(src, dir);
  step(
    `Setup ${setupFrom === 'this' ? `from ${path.basename(ROOT)}` : path.basename(path.resolve(src))}: ${r.ok ? `${r.copied.length} part(s) copied` : r.message}`,
  );
  if (r.skipped?.length)
    console.log(`[new-studio] Skipped (not part of a setup): ${r.skipped.slice(0, 10).join(', ')}${r.skipped.length > 10 ? ', …' : ''}`);
  if (r.dropped?.length) console.log(`[new-studio] Not copied from settings.env (keys never travel): ${r.dropped.join(', ')}`);
  if (r.intake) {
    const ir = sh(process.execPath, ['harness/intake.mjs', '--answers', 'studio/intake-answers.json'], dir, true);
    intakeDone = ir.status === 0;
    step(
      intakeDone
        ? "Intake filled from the setup's answers (a person still signs the Bible)"
        : `Intake answers didn't apply:\n${ir.stdout}${ir.stderr}`,
    );
  }
}
if (!argv.includes('--no-install')) sh(process.execPath, ['scripts/preflight.mjs', '--fix'], dir);

// 4. Where to go next.
const start = `# ${name}: start here

This folder is its own studio (its own Game Bible, board and agents), made with
\`npm run new-studio\` from ${path.basename(ROOT)}. Work on ${name} happens here, never in the other folder.

1. \`npm run preflight\` until it says READY.
2. ${intakeDone ? 'The intake was filled from the setup: read studio/bible/BIBLE.md with the game dev, finish it with `npm run bible -- intake`, and sign it.' : '`npm run bible -- intake` with the game dev: the idea, the pace, the play length.'}
3. The Producer: \`npm run kickoff -- --role producer --agent producer-1 --model <model>\`, and follow it. It opens departments and hires (\`npm run agent -- hire …\`).
4. Unattended: \`npm run studio -- start --until 23:00\`. Each studio runs its own supervisor; \`--install\` registers this folder separately.

Both studios can run at once; \`npm run studio -- status\` shows this one.
`;
fs.writeFileSync(path.join(dir, 'START-HERE.md'), start);
console.log(`\n[new-studio] Ready: ${dir}\n\n${start}`);
