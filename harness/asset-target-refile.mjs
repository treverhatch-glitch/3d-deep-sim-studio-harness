/**
 * harness/asset-target-refile.mjs — `npm run asset -- target <name> --refile [--round <n>]`: file the contact sheet of an
 * existing paid round as the concept design, after converting what needs converting. No request, no spend line. A round
 * made by the stand-in is refused (it is never filed). The newest paid round is the default.
 */
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { writeJson } from './fsafe.mjs';
import { sha256File } from './helpers.mjs';
import { fileConcept, readTarget, refsDirOf } from './asset-target.mjs';
import { convertToPng, needsPngSentence } from './asset-target-image.mjs';

const say = (msg) => `[asset-target] ${msg}`;

/** { ok, code, lines, design } */
export async function refileTarget({ name, round, by }, { root = REPO_ROOT } = {}) {
  const fail = (msg, code = 1) => ({ ok: false, code, lines: [say(msg)], design: null });
  if (!/^[a-z0-9][a-z0-9_-]{0,60}$/i.test(String(name || ''))) {
    return fail('Name the asset: npm run asset -- target <name> --refile --by <who>.', 2);
  }
  if (!by) return fail('Say who asks for it: --by <who>.', 2);
  const led = readTarget(root, name);
  const paid = led.pictures.filter((p) => p.provider !== 'stand-in');
  const newest = Math.max(0, ...paid.map((p) => Number(p.round) || 0));
  const want = round === undefined || round === null || round === '' ? newest : Number(round);
  const rows = led.pictures.filter((p) => Number(p.round) === want);
  if (!rows.length) return fail(`${name} has no round ${want || ''} in its target ledger: nothing to file.`);
  if (rows.some((p) => p.provider === 'stand-in')) {
    return fail(`Round ${want} of ${name} is a stand-in round: a stand-in is never filed and never the target.`);
  }
  const dir = path.join(refsDirOf(root, name), 'target');
  const { studioRoot } = await import('./vertex.mjs');
  for (const p of rows) {
    if (p.needsPng !== true) continue;
    const from = path.join(refsDirOf(root, name), p.file);
    const to = from.replace(/\.[^.]+$/, '.png');
    if (!convertToPng(from, to, studioRoot())) return fail(`${needsPngSentence(name)}.`);
    Object.assign(p, { file: `${p.file.replace(/\.[^.]+$/, '')}.png`, original: p.file, pngSha256: sha256File(to) });
    delete p.needsPng;
  }
  const { provider, model } = rows[0];
  const filed = await fileConcept(root, { name, provider, pictures: rows, dir, round: want, tag: '', by, model });
  for (const p of rows) p.design = filed.design;
  writeJson(path.join(refsDirOf(root, name), 'target.json'), led);
  return { ok: Boolean(filed.design), code: filed.design ? 0 : 1, lines: filed.lines, design: filed.design };
}
