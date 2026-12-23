/**
 * Queue one line for the owner's webhook (`.studio/comm/notices.jsonl`, posted by harness/report-post.mjs). A leaf, so any module
 * may import it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';

export function queueNotice({ key, text, kind = 'notice', root = REPO_ROOT } = {}) {
  const f = path.join(root, '.studio', 'comm', 'notices.jsonl');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, `${JSON.stringify({ key: key || `${kind}:${Date.now()}`, kind, text: String(text || '').slice(0, 1000), at: new Date().toISOString() })}\n`);
}
