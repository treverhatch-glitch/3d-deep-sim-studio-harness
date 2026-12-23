#!/usr/bin/env node
// 2.30g: PreToolUse hook. Reads of generated folders (node_modules, build, dist, .import, Unity's Library) are
// denied before they cost tokens; the reason names the cheaper lookup. STUDIO_GUARD_PATHS=off disables.
// What a Bash or PowerShell command reads, and the two path rules, are harness/shell-reads.mjs.
import path from 'node:path';
import { blueStateDenied, holdoutDir, isBuilderSession } from '../../harness/holdout-dir.mjs';
import { GENERATED, ownRulesWrite, SECRET, readsOf, secretIn, sweptSecret } from '../../harness/shell-reads.mjs';

/** Claude Code has two shell tools; both give their command line in tool_input.command. */
const isShell = (tool) => tool === 'Bash' || tool === 'PowerShell';

/** The paths a tool call would read; for a shell only the arguments of read commands. */
export function targets(tool, input = {}) {
  if (isShell(tool)) return readsOf(input.command);
  return [input.file_path, input.path, input.pattern, input.notebook_path].filter(Boolean).map(String);
}

// Secrets. .env (not .env.example), the owner's approval key and the studio's signing keys are never read
// by an agent: a key in a transcript is a leaked key, and the owner key would let an agent approve itself.
const secretOf = (tool, input) => (isShell(tool) ? secretIn(input?.command) : targets(tool, input).find((p) => SECRET.test(p)));

// The held-out cases (STUDIO_HOLDOUT_DIR, harness/holdout-dir.mjs) are never read by a builder or a lane
// session; the reviewer, Producer, Director and owner may. This is a path deny: a Bash one-liner in another language can
// still read the folder, so the real protection is that it lies outside every lane's files (docs/HOLDOUT.md).
function holdoutHit(tool, input, env, start) {
  if (!isBuilderSession(start, env)) return null;
  const dir = holdoutDir(start, env).replace(/\\/g, '/').replace(/\/+$/, '');
  const low = (x) => String(x).replace(/\\/g, '/').toLowerCase();
  const d = low(dir);
  const base = low(path.basename(dir));
  const named = (t) => {
    const v = low(t);
    return v.includes(d) || v.includes(`${base}/`) || v.endsWith(base) || v.includes('studio_holdout_dir');
  };
  if (isShell(tool)) return named(String(input?.command || '')) ? dir : null;
  return targets(tool, input).find(named) ? dir : null;
}

export function decide(tool, input, env = process.env, start = env.CLAUDE_PROJECT_DIR || process.cwd()) {
  const ho = holdoutHit(tool, input, env, start);
  if (ho)
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          'The held-out check cases are hidden from builders on purpose; they run at the merge train and a failure there names only the case id and note. Do not read, list or guess them (docs/HOLDOUT.md).',
      },
    };
  // A blue playtester reads no playthrough state (the dumps, saves, track); a path deny (docs/PLAYTHROUGH.md).
  if (blueStateDenied(isShell(tool) ? String(input?.command || '') : targets(tool, input).join('\n'), start, env))
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          'You are playing a blue playthrough: you play from the screen only and do not read the game state (.studio/playthroughs/*/state/). Use what the game shows: npm run playthrough -- do <id> ui | shot.',
      },
    };
  const secret = secretOf(tool, input);
  if (secret)
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `${secret} holds keys or tokens; agents never read it. If a command needs a setting from it, the launcher passes that setting in the environment (STUDIO_<ROLE>_ENV).`,
      },
    };
  const no = (why) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });
  const swept = isShell(tool) && sweptSecret(input?.command, start);
  if (swept)
    return no(
      `this search reads every file under the folder, ${swept} too, which holds keys or tokens. Use rg without --hidden, or name the folders to look in, or leave it out (--exclude='.env*').`,
    );
  const rules = isShell(tool) && ownRulesWrite(input?.command);
  if (rules)
    return no(
      `${rules} is the rules agents work under; an agent does not change them. Hand it to the owner with the change you want and why.`,
    );
  const hit = targets(tool, input).find((p) => GENERATED.test(p));
  if (!hit) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `${hit} is a generated folder (node_modules, build, dist, .import or Unity's Library, but for Library/PackageCache/<package>/...); reading it wastes tokens. Find code with \`npm run map -- find <name>\`, or read the source file it came from.`,
    },
  };
}

if (process.env.STUDIO_GUARD_PATHS !== 'off' && process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\/\\]/).pop())) {
  let data = '';
  const quit = setTimeout(() => process.exit(0), 3000);
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    clearTimeout(quit);
    try {
      const i = JSON.parse(data);
      const d = decide(i.tool_name, i.tool_input);
      if (d) process.stdout.write(JSON.stringify(d));
    } catch {}
    process.exit(0);
  });
}
