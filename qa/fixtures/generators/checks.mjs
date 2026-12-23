// qa/fixtures/generators/checks.mjs — the parts of qa/verify-generators.mjs that hold requests to the documented shapes here
// and prove resuming, retrying, retexture and retired models. The suite hands in its own helpers.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generate } from '../../../harness/generators.mjs';
import { retextureMeshy } from '../../../harness/generators-paid.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** A fetch that records every call and answers from a list (the last answer repeats). */
export function service(...answers) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {},
      body: init.body ? JSON.parse(init.body) : null });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    const [status, body, headers = {}] = next;
    const raw = Buffer.isBuffer(body) || typeof body === 'string';
    return new Response(raw ? body : JSON.stringify(body), { status, headers });
  };
  return { calls, fetchImpl };
}

export const fixture = (name) => JSON.parse(fs.readFileSync(path.join(HERE, 'qa', 'fixtures', 'generators', `${name}.json`), 'utf8'));
export const MESH = fixture('meshy-text-to-3d');

/** What a request body has that the documented shape does not allow, or lacks that it requires. */
export function wrongWith(shape, body) {
  const { allowed, required, requiredWhenTextured = [], textureOnly = [], models, promptMax, polycount } = shape.create;
  const textured = body.should_texture !== false;
  const out = Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `unknown field ${k}`);
  for (const k of [...required, ...(textured ? requiredWhenTextured : [])]) if (!(k in body)) out.push(`missing ${k}`);
  if (!textured) out.push(...textureOnly.filter((k) => k in body).map((k) => `${k} on a bare mesh`));
  if (models && !models.includes(body.model_id)) out.push(`model ${body.model_id}`);
  if (promptMax && String(body.prompt ?? body.texture_prompt).length > promptMax) out.push('prompt too long');
  if (polycount && !(body.target_polycount >= polycount[0] && body.target_polycount <= polycount[1])) out.push('polycount');
  return out;
}
export const posts = (s) => s.calls.filter((c) => c.method === 'POST');
const recordsIn = (root) => {
  try { return fs.readdirSync(path.join(root, '.studio', 'generator-tasks')); } catch { return []; }
};
/** A run that is killed at its first wait: a real process, so no cleanup of ours can run. */
function killedRun(root) {
  const script = `import { generate } from ${JSON.stringify(pathToFileURL(path.join(HERE, 'harness', 'generators.mjs')).href)};
    await generate({ root: ${JSON.stringify(root)}, kind: 'mesh', name: 'crate', prompt: 'a wooden crate', provider: 'meshy', by: 'x',
      fetchImpl: async () => { process.stdout.write('POST '); return new Response('{"id":"task-9"}', { status: 202 }); },
      sleep: async () => process.kill(process.pid, 'SIGKILL') });`;
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', stdio: 'pipe', windowsHide: true });
    return { killed: false };
  } catch (err) {
    return { killed: true, sent: String(err.stdout) };
  }
}

async function meshyResumes({ ok, studio, service, ask, usageOf, KEY, LINE, meshyRow, glb, succeeded }) {
  const root = studio('resume', { generators: { meshy: { ...meshyRow, maxPerDay: 1 } }, env: { [LINE]: KEY } });
  const first = killedRun(root);
  ok('a killed run has sent one request and left its task on disk', first.killed && first.sent === 'POST '
    && recordsIn(root).length === 1, [first, recordsIn(root)]);
  const s = service(succeeded, [200, glb()]);
  const r = await ask(root, s);
  ok('the next run reads that task and sends no second request, even with the day full', r.ok && !posts(s).length
    && s.calls[0].url.endsWith('/tasks/task-9') && r.taskId === 'task-9', [r.why, s.calls]);
  ok('the resumed task is one spend line, and its record goes once the GLB is down', usageOf(root).length === 1
    && !recordsIn(root).length, [usageOf(root), recordsIn(root)]);
  const flaky = studio('flaky', { generators: { meshy: meshyRow }, env: { [LINE]: KEY } });
  const down = service([202, { id: 't6' }], succeeded, [500, 'x']);
  const lost = await ask(flaky, down);
  const again = service(succeeded, [200, glb()]);
  ok('a download that failed is fetched again without paying', !lost.ok && (await ask(flaky, again)).ok
    && posts(down).length === 1 && !posts(again).length, [lost.why, again.calls]);
  await ask(flaky, service([202, { id: 't7' }], [200, { status: 'FAILED' }]));
  ok('a task that failed leaves no record', !recordsIn(flaky).length, recordsIn(flaky));
}

async function meshyBusy({ ok, studio, service, ask, usageOf, KEY, LINE, meshyRow, glb, succeeded }) {
  const root = studio('busy', { generators: { meshy: meshyRow }, env: { [LINE]: KEY } });
  const s = service([429, 'slow down', { 'retry-after': '11' }], [202, { id: 't' }, { 'retry-after': '3' }], succeeded, [200, glb()]);
  const r = await ask(root, s);
  ok('a 429 with Retry-After is waited out and the request sent again', r.ok && posts(s).length === 2 && r.slept.join() === '11000,3000'
    && usageOf(root).length === 1, [r.why, r.slept]);
}

async function meshyBareAndRetexture({ ok, studio, service, ask, usageOf, KEY, LINE, meshyRow, glb, succeeded }) {
  const root = studio('bare', { generators: { meshy: { ...meshyRow, texture: false } }, env: { [LINE]: KEY } });
  const s = service([202, { id: 't' }], succeeded, [200, glb()]);
  const r = await ask(root, s);
  ok('"texture": false sends should_texture false and no texture field', r.ok && posts(s)[0].body.should_texture === false
    && !wrongWith(MESH, posts(s)[0].body).length, posts(s)[0]?.body);
  const shape = fixture('meshy-retexture');
  const again = service([202, { id: 'r1' }], succeeded, [200, glb()]);
  const ask2 = (more) => retextureMeshy({ root, name: 'crate', prompt: 'old oak', sourceTaskId: r.taskId, by: 'x',
    fetchImpl: again.fetchImpl, sleep: async () => {}, ...more });
  const t = await ask2();
  const body = posts(again)[0]?.body;
  ok('retexture: the source task id in a request of the documented shape', t.ok && t.ext === '.glb'
    && posts(again)[0].url === shape.create.url
    && !wrongWith(shape, body).length && body.input_task_id === 't' && usageOf(root).length === 2, [t.why, body]);
  const none = await ask2({ sourceTaskId: '' });
  ok('retexture with no source task is refused', !none.ok && /sourceTaskId/.test(none.why) && posts(again).length === 1, none);
}

async function retiredModels({ ok, studio, service, KEY, LINE, meshyRow }) {
  const s = service([200, {}]);
  for (const [id, field, model, kind, day] of [['meshy', 'model', 'meshy-6', 'mesh', '28 January 2027'],
    ['elevenlabs', 'musicModel', 'music_v1', 'music', '31 January 2027'],
    ['elevenlabs', 'soundModel', 'eleven_text_to_sound_v2', 'sound', '1 March 2027']]) {
    const root = studio(`retired-${model}`, { generators: { [id]: { ...meshyRow, [field]: model } }, env: { [LINE]: KEY } });
    const r = await generate({ root, kind, name: 'a', prompt: 'p', provider: id, by: 'x', fetchImpl: s.fetchImpl });
    ok(`${model} set in studio/vault.json is refused with its date`, !r.ok && r.why.includes(model) && r.why.includes(day), r);
  }
  ok('no retired model made a request', !s.calls.length, s.calls);
  const root = studio('chosen', { generators: { elevenlabs: { ...meshyRow, musicModel: 'music_v2' } }, env: { [LINE]: KEY } });
  const set = service([200, Buffer.alloc(4)]);
  await generate({ root, kind: 'music', name: 'a', prompt: 'p', provider: 'elevenlabs', by: 'x', fetchImpl: set.fetchImpl });
  ok('a model set in studio/vault.json is the one sent', set.calls[0]?.body.model_id === 'music_v2', set.calls);
}

export async function moreChecks(kit) {
  await meshyResumes(kit);
  await meshyBusy(kit);
  await meshyBareAndRetexture(kit);
  await retiredModels(kit);
}
