#!/usr/bin/env node
// 2.60.1 (B-40): PreToolUse hook. In a lane copy (.lanes/<agent>) studio/ is a link to the main checkout's, so an edit
// to studio config there lands straight in main. Edit/Write/MultiEdit/NotebookEdit of studio config are denied in a
// lane copy; the reason names the sanctioned route (harness/lane-studio.mjs). So are the files that judge the lane's own work
// (harness/lane-judges.mjs).
import { decideEdit } from '../../harness/lane-studio.mjs';
import { judgeEdit } from '../../harness/lane-judges.mjs';

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\/\\]/).pop())) {
  let data = '';
  const quit = setTimeout(() => process.exit(0), 3000);
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    clearTimeout(quit);
    try {
      const i = JSON.parse(data);
      const at = { dir: process.env.CLAUDE_PROJECT_DIR || i.cwd || process.cwd() };
      const d = decideEdit(i.tool_name, i.tool_input, at) || judgeEdit(i.tool_name, i.tool_input, at);
      if (d) process.stdout.write(JSON.stringify(d));
    } catch {}
    process.exit(0);
  });
}
