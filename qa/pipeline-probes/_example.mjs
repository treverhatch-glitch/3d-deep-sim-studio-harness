/**
 * qa/pipeline-probes/_example.mjs — a worked R9 probe to copy to qa/pipeline-probes/<domain>.mjs when a row is closed.
 * qa/verify-pipeline-consolidation.mjs loads it as the audio probe of its made-up studio, so it runs on every check.
 * A probe runs the real gate caller (never the core alone) in a temp studio whose game.json sets no opt-in key, once
 * with a bad input and once with a good one. bad.ok: the gate refused AND the record says fail. good.ok: it let the
 * input through AND the record says pass. detail: what was seen. root: the checkout under test.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function probe({ root }) {
  const { completeTask } = await import(pathToFileURL(path.join(root, 'harness', 'task.mjs')).href);
  const studio = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-audio-'));
  const run = (id, text) => {
    fs.writeFileSync(path.join(studio, `${id}.wav`), text);
    const out = completeTask(id, { studio });
    const file = path.join(studio, '.studio', 'records', 'audio', `${id}.json`);
    const verdict = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).verdict : 'no record';
    return { out, verdict, detail: `${JSON.stringify(out)}, record: ${verdict}` };
  };
  try {
    const bad = run('T-1', 'clipped');
    const good = run('T-2', 'clean');
    return {
      bad: { ok: bad.out?.error === 'audio-gate' && bad.verdict === 'fail', detail: bad.detail },
      good: { ok: good.out?.closed === 'T-2' && good.verdict === 'pass', detail: good.detail },
    };
  } finally {
    fs.rmSync(studio, { recursive: true, force: true });
  }
}
