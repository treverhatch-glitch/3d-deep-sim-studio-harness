/**
 * harness/tool-adapters.mjs — the one place that knows how each agent program is started. A new program is a case here, or an
 * entry of the owner's studio/tools.json (harness/tool-registry.mjs) that needs no code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR } from './event.mjs';
import { allowedToolsList, deniedToolsList } from './allowlist.mjs';
import { sessionLimits } from './session-cap.mjs';
import { BUNDLED_SKILLS, leanArgs } from './session-tools.mjs';
import { roleSettingsArgs } from './session-load.mjs';
import { agentClean, cleanMcp } from './agent-env.mjs';

/** The tools toolCommand can start. */
export const LAUNCHABLE = ['claude', 'codex', 'cursor', 'grok'];

/**
 * How each tool is started: an argv, the prompt on stdin (stdin) or as one argument (promptAt, its index in argv).
 * harness/launch.mjs starts the argv with no shell on every OS. The prompt goes on stdin for claude and codex;
 * cursor and grok take it as one argument; a prompt too long for the command line becomes an instruction to read the kickoff file.
 */
export function toolCommand(tool, { model, prompt, effort, addDirs = [], engineDir = null, role = null }) {
  const m = model && model !== 'unknown' ? model : null;
  // A session in a lane copy (.lanes/<agent>) reads studio/ and .studio/ through links to the main checkout; Claude Code
  // refuses a link target outside its working directory, so the launcher names the main checkout's real folders
  // (harness/worktree.mjs laneShareDirs) with --add-dir. Codex gets no flag (older Codex refuses it). Others: no flag.
  const dirs = (addDirs || []).filter(Boolean).flatMap((d) => ['--add-dir', d]);
  switch (tool) {
    case 'claude': {
      // Builders need Playwright, vite, ffmpeg and asset tools, so the list is wide. In a frozen test clone,
      // STUDIO_CLAUDE_BYPASS=1 skips permission prompts (the clone is the boundary). stream-json keeps every message in the log.
      const bypass = process.env.STUDIO_CLAUDE_BYPASS === '1' && fs.existsSync(path.join(STUDIO_STATE_DIR, 'harness-frozen'));
      // harness/allowlist.mjs: the same list the kickoff prints; each pattern is its own argument after the flag.
      // An engine pass may git add and commit in its own worktree; a role gets only its studio entries.
      const allowed = allowedToolsList({ engineDir, role });
      const denied = deniedToolsList({ engineDir });
      const ceiling = sessionLimits().ceilingTurns;
      const lean = agentClean() ? leanArgs({ role }) : []; // only the role's tools, the project's servers, no user plugin
      const servers = agentClean() ? cleanMcp({ root: REPO_ROOT, stateDir: STUDIO_STATE_DIR, role }).file : '';
      const mcp = servers ? ['--strict-mcp-config', '--mcp-config', servers, ...lean] : [];
      const may = bypass ? ['--dangerously-skip-permissions']
        : ['--permission-mode', 'acceptEdits', '--allowedTools', ...allowed, ...(denied.length ? ['--disallowedTools', ...denied] : [])];
      return { argv: ['claude', '-p', ...may, ...dirs, '--output-format', 'stream-json', '--verbose',
        ...(ceiling > 0 ? ['--max-turns', String(ceiling)] : []), ...(m ? ['--model', m] : []), ...(effort ? ['--effort', effort] : []),
        ...mcp, ...roleSettingsArgs({ role, bundled: lean.length ? BUNDLED_SKILLS : [] })], stdin: prompt };
    }
    case 'codex': {
      // In a frozen test clone, Codex's sandbox can't write .git or bind 127.0.0.1 on macOS; the clone itself is the boundary.
      const bypass = process.env.STUDIO_CODEX_BYPASS === '1' && fs.existsSync(path.join(STUDIO_STATE_DIR, 'harness-frozen'));
      const box = bypass ? ['--dangerously-bypass-approvals-and-sandbox']
        : ['--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true'];
      return { argv: ['codex', 'exec', '--json', ...box, ...(m ? ['-m', m] : []), '-'], stdin: prompt };
    }
    case 'cursor':
      return { argv: ['agent', '-p', '--force', '--output-format', 'text', prompt], promptAt: 5 };
    case 'grok':
      return { argv: ['grok', '-p', prompt, ...(m ? ['-m', m] : []), '--output-format', 'json', '--always-approve'], promptAt: 2 };
    default:
      return null;
  }
}
