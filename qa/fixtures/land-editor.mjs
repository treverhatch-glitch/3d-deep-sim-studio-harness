/**
 * qa/fixtures/land-editor.mjs — a stand-in Unity editor for qa/verify-land.mjs. It answers the validator batch and -runTests
 * as FAKE_EDITOR (JSON) says: { ids: [every validator], validators: { id: [problems] }, silent, compile: "error line",
 * tests: { EditMode: { name: ok }, PlayMode: {} }, empty: platform, skips: { platform: [names Unity reports as skipped] },
 * redIf: { test: file }, cut: platform (its results file ends in the middle), move: folder }. FAKE_EDITOR_LOG gets a line a start,
 * with the commit it saw.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i < 0 ? '' : argv[i + 1]; };
const say = JSON.parse(process.env.FAKE_EDITOR || '{}');
const project = arg('-projectPath');
const git = (cwd, ...a) => String(spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true }).stdout).trim();
const kind = arg('-testPlatform') || (arg('-studioValidatorOut') ? 'validators' : 'build');
fs.appendFileSync(process.env.FAKE_EDITOR_LOG, `${JSON.stringify({ kind, commit: git(project, 'rev-parse', 'HEAD'), filter: arg('-testFilter') })}\n`);
fs.mkdirSync(path.join(project, 'Library'), { recursive: true });
fs.writeFileSync(path.join(project, 'Library', 'warm.txt'), 'imported');
if (say.compile) { console.log(say.compile); process.exit(2); }
if (kind === 'validators') {
  if (say.silent) process.exit(0);
  const found = say.validators || {};
  const ids = say.ids || [];
  fs.writeFileSync(arg('-studioValidatorOut'), JSON.stringify({ results: ids.map((id) => ({ id, ok: !found[id], problems: found[id] || [], ms: 1 })) }));
  process.exit(Object.keys(found).length ? 1 : 0);
}
if (say.move && kind === 'EditMode') git(say.move, 'commit', '--allow-empty', '-qm', 'somebody else');
// redIf: { test: file }: that test is red in a tree that has the file, so a train can find which lane brought it.
const cases = Object.entries({ ...((say.tests || {})[kind] || { 'Game.Tests.Works': true }),
  ...Object.fromEntries(Object.entries(say.redIf || {}).map(([name, file]) => [name, !fs.existsSync(path.join(project, file))])) });
const red = cases.filter(([, good]) => !good).length;
const row = ([name, good]) => `<test-case fullname="${name}" name="${name}" result="${good ? 'Passed' : 'Failed'}">${good ? '' : '<failure><message>no</message></failure>'}</test-case>`;
const list = say.empty === kind ? [] : cases;
const skips = (say.skips || {})[kind] || [];
const ran = list.filter(([name]) => !skips.includes(name));
const skipped = skips.map((name) => `<test-case fullname="${name}" name="${name}" result="Skipped" label="Ignored"><reason><message>later</message></reason></test-case>`);
const count = ran.length + skips.length;
const xml = `<?xml version="1.0"?><test-run testcasecount="${count}" total="${count}" passed="${ran.length - red}" failed="${red}" skipped="${skips.length}" result="${red ? 'Failed' : 'Passed'}">${[...ran.map(row), ...skipped].join('')}</test-run>`;
fs.writeFileSync(arg('-testResults'), say.cut === kind ? xml.slice(0, xml.indexOf('</test-case>') + 12) : xml);
process.exit(red ? 2 : 0);
