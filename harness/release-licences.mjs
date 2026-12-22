/**
 * harness/release-licences.mjs — the last door for everything a store package takes along (harness/release-package.mjs).
 *   shippedLicences({ root, dir, declared }) -> { problems, why, notices(title) }   every file somebody made, every voice
 *       line and every code package has a recorded licence that lets it ship; notices is the text players get
 *   pathLeaks(dir, files) -> { problems, why }   no text file holds an absolute path of a user's folder
 * The licence words are the asset gate's (asset-gate.mjs classifyLicence, studio/game.json assets.licences). That gate and
 * the catalog judge what a task touched; this one judges all that is there, whoever put it there and when.
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetConfig, classifyLicence, IMAGE_EXT, isCcBy, isPreview, licenceYes, MODEL_EXT } from './asset-gate.mjs';
import { AUDIO_EXT } from './audio-wav.mjs';
import { isObj, relPosix, slash } from './helpers.mjs';
import { filesOf, hashFile, readCatalog } from './pipelines/asset/catalog.mjs';
import { readFileJson, voicePlaces, wavPathOf } from './pipelines/audio/voice/script.mjs';
import { shippedFiles, shippedPackages } from './pipelines/unity-validation/adapters/unity-release.mjs';
import { packageProblems } from './studio-packages.mjs';

export const NOTICES = 'THIRD-PARTY-NOTICES.txt';
/** Files somebody made and may own: pictures, models, sounds, films, fonts and compiled code. */
const CONTENT = [...MODEL_EXT, ...IMAGE_EXT, ...AUDIO_EXT, '.aif', '.aiff', '.mp4', '.webm', '.mov', '.ttf', '.otf', '.ttc',
  '.psd', '.psb', '.tif', '.tiff', '.gif', '.bmp', '.svg', '.dll', '.so', '.dylib', '.a', '.lib'];
const OWN = /^(?:studio-owned|own work|own)\b/i;
/** "Not for commercial use" holds the word the allow list looks for. */
const NOT_COMMERCIAL = /\b(?:no|not)(?:\s+(?:for|any|allowed|permitted))*\s+commercial\b/i;
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : []);
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const kindOf = (licence, lists) => {
  if (NOT_COMMERCIAL.test(licence)) return 'block';
  const kind = classifyLicence(licence, lists);
  return kind === 'unknown' && OWN.test(licence) ? 'allow' : kind;
};

/**
 * Why a licence does not let a thing ship, or ''. record: { licence, generated, voice, credit, creditRequired, yes }.
 * A made thing ships under the terms it was made on; those of a voice name a licence, those of another tool a plan.
 */
function refusal(record, lists) {
  const { generated } = record;
  const terms = text(generated?.terms);
  const made = Boolean(generated) || /^generated\b/i.test(record.licence);
  if (made && !terms) return 'it is made by a tool, and the terms it was made under are not recorded';
  const licence = made ? terms : text(record.licence);
  if (!licence) return 'no licence is recorded for it';
  const kinds = [...new Set([kindOf(licence, lists), ...(made ? [kindOf(text(record.licence), lists)] : [])])];
  if (kinds.includes('block')) return `its licence "${licence}" is blocked: non-commercial and no-derivatives terms never ship`;
  if (kinds[0] === 'ask' && !record.yes?.()) {
    return `its licence "${licence}" is share-alike or copyleft: it ships only with a person's recorded yes for these bytes`;
  }
  if (kinds[0] === 'unknown' && (!made || record.voice)) {
    return `its licence "${licence}" is not one the studio knows (studio/game.json assets.licences)`;
  }
  const uncredited = (isCcBy(licence) || record.creditRequired) && !text(record.credit);
  return uncredited ? `its licence "${licence}" needs a credit line, and none is recorded` : '';
}

/** What the ledger, the catalog and the voice bank say about files: { recordsOf(rel, sha), voices, problems }. */
function records(root, dir) {
  const cat = readCatalog(root);
  const rows = list(cat.ledger.assets).filter((r) => isObj(r) && (r.use === undefined || r.use === 'game') && !r.pending);
  const places = voicePlaces(root);
  const bank = readFileJson(path.join(root, places.bankRel));
  const lost = [cat.why, ...places.config.problems, bank.why && `${places.bankRel} cannot be read: ${bank.why}`,
    bank.json && !Array.isArray(bank.json.lines) && `${places.bankRel} has no list of lines`].filter(Boolean);
  const voices = list(bank.json?.lines).filter(isObj).map((l) => ({ file: `${places.outDir}/${wavPathOf(l)}`, sha256: l.sha256,
    voice: true, licence: 'generated', author: text(l.madeBy?.voice),
    generated: { tool: text(l.madeBy?.provider), terms: text(l.madeBy?.terms) } }));
  const entries = cat.entries.filter((e) => isObj(e) && e.status !== 'planned');
  const inCatalog = new Map(entries.flatMap((e) => filesOf(e).map((f) => [f.file, e])));
  const ofRow = (r) => ({ ...r, licence: text(r.licence || r.license), voice: r.pack === 'voice' });
  const recordsOf = (rel, sha) => {
    const at = relPosix(root, path.join(dir, rel));
    const same = (r) => (r.sha256 ? r.sha256 === sha : slash(r.file) === at);
    const found = [...rows.filter(same).map(ofRow), ...voices.filter((v) => v.sha256 === sha)];
    const entry = inCatalog.get(rel);
    // The entry's licence is a copy of its row's. Alone it counts too, as for an asset another game of the studio shares.
    if (entry) found.push({ ...found[0], licence: text(entry.provenance?.license) });
    return found.map((r) => ({ ...r, yes: () => licenceYes(at, sha) }));
  };
  return { recordsOf, voices, inCatalog, problems: lost };
}

const shown = (r) => (r.generated ? `made with ${text(r.generated.tool) || 'a tool'}; ${text(r.generated.terms)}` : r.licence);
const line = (name, licence, r) => [`${name}`, `  Licence: ${licence}`, ...(text(r?.author) ? [`  Author: ${text(r.author)}`] : []),
  ...(text(r?.credit) ? [`  Credit: ${text(r.credit)}`] : []),
  ...(/^https?:\/\//.test(text(r?.source)) ? [`  Source: ${text(r.source)}`] : [])].join('\n');

const NO_RECORD = 'no licence is recorded for it (its bytes): npm run asset -- add <file> --use game --owner "<who>"'
  + ' --licence "<terms>" --by <person>';

/** The files: each with its bytes' own record; an engine text file only when the catalog gives it a licence. */
function judgeFiles(root, dir, lists) {
  const known = records(root, dir);
  const problems = [...known.problems];
  const lines = [];
  const content = new Set(shippedFiles(dir, CONTENT).filter((f) => !isPreview(f)));
  const all = [...new Set([...content, ...shippedFiles(dir, ['']).filter((f) => known.inCatalog.has(f))])].sort(byName);
  const packed = new Set();
  for (const rel of all) {
    const sha = hashFile(path.join(dir, rel));
    const found = known.recordsOf(rel, sha);
    packed.add(sha);
    const why = found.length ? found.map((r) => refusal(r, lists)).find(Boolean) : NO_RECORD;
    if (why) problems.push(`${rel}: ${why}`);
    else lines.push(line(rel, shown(found[0]), found[0]));
  }
  for (const v of known.voices.filter((x) => !packed.has(x.sha256))) {
    const why = refusal(v, lists);
    if (why) problems.push(`voice line ${v.file}: ${why}`);
    else lines.push(line(`voice line ${v.file}`, shown(v), v));
  }
  return { problems, lines };
}

/** The code packages: what one says itself, else what release.packageLicences says. A block in its own words stands. */
function judgePackages(root, dir, lists, declared) {
  const { packages, problems } = shippedPackages(dir);
  const used = new Map(readCatalog(root).packages.map((p) => [p?.id, p]));
  const own = packageProblems({ root }).problems;
  const lines = [];
  const texts = [];
  for (const p of packages) {
    const shared = used.has(p.id) && !own.length && used.get(p.id).version === p.version;
    const itself = text(p.licence);
    const said = kindOf(itself, lists) === 'block' ? itself : text(declared?.[p.id]) || itself;
    const licence = p.terms || (shared ? 'studio-owned' : said);
    const why = p.terms ? '' : refusal({ licence, credit: `${p.id} ${p.version}` }, lists);
    if (why) {
      problems.push(`package ${p.id} ${p.version}: ${why}. Read its licence, then name it in studio/game.json release.packageLicences`);
      continue;
    }
    lines.push(line(`${p.id} ${p.version}`, licence));
    const plain = (t) => t.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    texts.push(...p.texts.map((t) => `---- ${p.id}: ${t.name} ----\n${plain(t.text)}`));
  }
  return { problems, lines, texts };
}

export function shippedLicences({ root, dir, declared = {} }) {
  const lists = assetConfig(root).licences;
  const files = judgeFiles(root, dir, lists);
  const packages = judgePackages(root, dir, lists, declared);
  const part = (name, x) => [name, '='.repeat(name.length), '', ...(x.length ? x : ['none']).flatMap((t) => [t, ''])];
  return { problems: [...files.problems, ...packages.problems].map((p) => `licences: ${p}`),
    why: `${files.lines.length} files and voice lines, ${packages.lines.length} packages`,
    notices: (title) => `${[`${title}: what it is made with, and under what licence`, '', ...part('Files and voices', files.lines),
      ...part('Code packages', packages.lines), ...(packages.texts.length ? part('Licence texts', packages.texts) : []),
    ].join('\n').trim()}\n` };
}

// ---------- paths of the machine it was made on ----------

const NAME = String.raw`(?!(?:Public|Shared|Default|All Users)[\\/])[^\\/\s"'<>|:*?$%{}][^\\/"'<>|:*?$%{}\r\n]{0,63}`;
const USER_PATH = new RegExp(String.raw`(?<![\w.~-])(?:[A-Za-z]:[\\/]+[Uu][Ss][Ee][Rr][Ss]|(?:/[a-z])?[\\/]+Users|[\\/]+home)`
  + String.raw`[\\/]+${NAME}[\\/]`);
const WEB_ADDRESS = /\b(?!file:)[a-z][a-z0-9+.-]+:\/\/[^\s"'<>]*/gi;
/** Over this a text is not read, and that is said as a problem: what is in it is unknown. */
const TEXT_MAX = 256 * 1048576;

/** The text of a file, null for a binary one. UTF-16 counts as text when it starts with its mark. */
function textOf(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(8000);
  let n = 0;
  try { n = fs.readSync(fd, head); } finally { fs.closeSync(fd); }
  const wide = n > 1 && head[0] === 0xff && head[1] === 0xfe;
  if (!wide && head.subarray(0, n).includes(0)) return null;
  if (fs.statSync(file).size > TEXT_MAX) throw new Error(`it is a text of over ${TEXT_MAX / 1048576} MB`);
  return fs.readFileSync(file, wide ? 'utf16le' : 'utf8');
}

export function pathLeaks(dir, files) {
  const problems = [];
  let binary = 0;
  for (const rel of files) {
    let words;
    try { words = textOf(path.join(dir, rel)); } catch (err) {
      problems.push(`path-leaks: ${rel} cannot be read: ${err.message}`);
      continue;
    }
    if (words === null) { binary += 1; continue; }
    const at = words.split(/\r\n|\r|\n/).flatMap((t, i) => (USER_PATH.test(t.replace(WEB_ADDRESS, ' ')) ? [i + 1] : []));
    if (at.length) {
      problems.push(`path-leaks: ${rel}:${at[0]} holds an absolute path of a user's folder (a path of the PC it was made on)`
        + `${at.length > 1 ? `; ${at.length} lines in all` : ''}`);
    }
  }
  return { problems, why: `${files.length - binary} text files read; ${binary} binary files skipped, not read for paths` };
}
