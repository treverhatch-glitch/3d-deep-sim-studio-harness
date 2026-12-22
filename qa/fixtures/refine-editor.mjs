/**
 * qa/fixtures/refine-editor.mjs — a stand-in Unity editor for qa/verify-prefab-refinery.mjs. It answers the orders in
 * Library/StudioRefinery as FAKE_EDITOR (JSON) says: { problems: [..] } refuses them, { silent } answers nothing,
 * { stale } answers another order, { exit: n } ends that way. Otherwise it writes the prefab and a material as text.
 * What the real editor does with an order is qa/fixtures/unity-live/Assets/Tests/Live/RefineryLiveTests.cs.
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const say = JSON.parse(process.env.FAKE_EDITOR || '{}');
const project = argv[argv.indexOf('-projectPath') + 1];
const dir = path.join(project, 'Library', 'StudioRefinery');
fs.appendFileSync(process.env.FAKE_EDITOR_LOG, `${argv.join(' ')}\n`);
if (say.exit) { console.log('the editor fell over'); process.exit(say.exit); }
if (say.silent) process.exit(0);
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.order.json'))) {
  const o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const prefab = `${path.posix.dirname(o.source)}/${o.id}.prefab`;
  const parts = [`${path.posix.dirname(o.source)}/${o.id}.mat`];
  if (!say.problems) for (const p of [prefab, ...parts]) fs.writeFileSync(path.join(project, p), `%YAML 1.1\n# ${o.sha256}\n`);
  const answer = { id: o.id, order: say.stale ? 'another' : o.order, ok: !say.problems, prefab: say.problems ? '' : prefab,
    parts: say.problems ? [] : parts, problems: say.problems || [] };
  fs.writeFileSync(path.join(dir, `${o.id}.report.json`), JSON.stringify(answer));
  fs.rmSync(path.join(dir, f));
}
process.exit(say.problems ? 1 : 0);
