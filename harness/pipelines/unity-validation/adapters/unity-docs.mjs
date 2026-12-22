/**
 * harness/pipelines/unity-validation/adapters/unity-docs.mjs — a Unity project's scenes, prefabs and assets as objects,
 * read from their YAML text for the 2D and look-dev rules (unity-2d.mjs, unity-lookdev.mjs).
 *   projectFiles(dir, ext)   the files under Assets/ with these endings, with forward slashes, without folders Unity skips
 *   docsOf(text)             [{ cls, id, body }]: the class number, the file id and the fields as nested objects
 *   numberAt / isOn          one field by its path; a curve is its scalar (its largest value). Not there: null
 */
import fs from 'node:fs';
import path from 'node:path';
import { slash } from '../../../helpers.mjs';

/** Over this a file is not read, and whoever asked is told so. */
const TEXT_MAX = 256 * 1024 * 1024;

/** One file's text: { text } or { why } when there is none to judge (binary, too large). */
export function assetText(dir, rel) {
  const file = path.join(dir, rel);
  if (fs.statSync(file).size > TEXT_MAX) return { why: `it is over ${TEXT_MAX / 1048576} MB` };
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const isYaml = /^%YAML|^--- !u!|^fileFormatVersion/.test(text);
  return isYaml ? { text } : { why: 'it is not text (Edit > Project Settings > Editor: Force Text)' };
}

export function projectFiles(dir, ext) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (/^\.|~$/.test(e.name)) continue;
      if (e.isDirectory()) walk(path.join(rel, e.name));
      else if (ext.some((x) => e.name.toLowerCase().endsWith(x))) out.push(slash(path.join(rel, e.name)));
    }
  };
  if (fs.existsSync(path.join(dir, 'Assets'))) walk('Assets');
  return out.sort();
}

/** Indented "key: value" lines as nested objects. A list of maps is an array; a flow value like {x: 1} stays text. */
export function fieldsOf(lines) {
  let i = 0;
  const depth = (l) => l.length - l.trimStart().length;
  const block = (at) => {
    const out = {};
    while (i < lines.length && depth(lines[i]) >= at) {
      const line = lines[i];
      const m = /^\s*([^:{[]+?):(?:\s+(.*))?$/.exec(line);
      i += 1;
      if (!m || depth(line) > at) continue;
      const next = lines[i];
      const isList = next !== undefined && depth(next) >= at && /^\s*- /.test(next);
      if (m[2]) out[m[1]] = m[2].trim();
      else if (isList) out[m[1]] = list(depth(next));
      else out[m[1]] = next !== undefined && depth(next) > at ? block(depth(next)) : '';
    }
    return out;
  };
  const list = (at) => {
    const out = [];
    while (i < lines.length && depth(lines[i]) === at && /^\s*- /.test(lines[i])) {
      const item = lines[i].slice(at + 2);
      if (/^[^:{[]+:(\s|$)/.test(item)) {
        lines[i] = ' '.repeat(at + 2) + item;
        out.push(block(at + 2));
      } else { out.push(item.trim()); i += 1; }
    }
    return out;
  };
  return lines.length ? block(depth(lines[0])) : {};
}

/** A stripped document (a scene's stand-in for a part of a prefab) has no fields of its own and is left out. */
export function docsOf(text) {
  const parts = text.replace(/\r/g, '').split(/^--- /m).slice(1).filter((p) => !/^[^\n]* stripped/.test(p));
  return parts.map((part) => {
    const [head, , ...rest] = part.split('\n');
    const m = /^!u!(\d+) &(-?\d+)/.exec(head) || [];
    return { cls: Number(m[1]), id: m[2], body: fieldsOf(rest.filter((l) => l.trim())) };
  });
}

const at = (body, dotted) => dotted.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), body);

export function numberAt(body, dotted) {
  const v = at(body, dotted);
  const text = v && typeof v === 'object' ? v.scalar : v;
  return text === undefined || String(text).trim() === '' || !Number.isFinite(Number(text)) ? null : Number(text);
}

export const isOn = (body, dotted) => numberAt(body, dotted) === 1;

/** The parts of a flow map ("{fileID: 1, guid: ab}") as text. */
export const flow = (v) => Object.fromEntries([...String(v ?? '').matchAll(/(\w+):\s*([^,}\s]+)/g)].map((m) => [m[1], m[2]]));
export const guidOf = (dir, rel) => {
  const meta = path.join(dir, `${rel}.meta`);
  return fs.existsSync(meta) ? (/^guid:\s*([0-9a-f]{32})/m.exec(fs.readFileSync(meta, 'utf8')) || [])[1] || '' : '';
};
