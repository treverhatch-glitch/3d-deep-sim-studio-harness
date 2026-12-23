/**
 * harness/unity-meta.mjs — .meta files with stable guids for files a program writes into a Unity project. Unity makes a
 * random guid for a file that has no .meta, so two lanes that open one new project disagree about every script. The guid
 * here is made from the file's path: the same file has the same guid in every copy.
 *   metaText(rel, { folder })            the text of one .meta
 *   writeMissingMetas(projectDir, opts)  [paths written]; an existing .meta is never touched
 *   node harness/unity-meta.mjs <project folder> [--check]   write what is missing, or only say what is (exit 1)
 * With check every asset without its .meta is listed. Only the kinds in IMPORTED are never written here: their .meta comes from
 * the editor, or from the tool that made the file.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TAIL = '  externalObjects: {}\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n';
const TEXT = new Set(['.json', '.txt', '.md', '.xml', '.csv', '.bytes', '.yaml', '.yml', '.html']);
/** Files whose .meta holds import settings: only the editor (or the tool that made the file) can write those. */
const IMPORTED = new Set(['.png', '.jpg', '.jpeg', '.tga', '.exr', '.hdr', '.webp', '.psd', '.fbx', '.glb', '.gltf', '.obj', '.wav',
  '.ogg', '.mp3', '.ttf', '.otf', '.shader', '.shadergraph', '.mixer', '.unity', '.prefab', '.asset', '.mat', '.anim', '.controller',
  '.inputactions', '.dll']);

export const guidFor = (rel) => crypto.createHash('md5').update(`studio-meta:${rel.replace(/\\/g, '/')}`).digest('hex');

export function metaText(rel, { folder = false } = {}) {
  const head = `fileFormatVersion: 2\nguid: ${guidFor(rel)}\n`;
  if (folder) return `${head}folderAsset: yes\nDefaultImporter:\n${TAIL}`;
  const ext = path.extname(rel).toLowerCase();
  if (ext === '.cs') return head;
  if (ext === '.asmdef') return `${head}AssemblyDefinitionImporter:\n${TAIL}`;
  if (ext === '.asmref') return `${head}AssemblyDefinitionReferenceImporter:\n${TAIL}`;
  if (TEXT.has(ext)) return `${head}TextScriptImporter:\n${TAIL}`;
  return `${head}DefaultImporter:\n${TAIL}`;
}

/** Unity ignores a name that starts with a dot or ends with ~, and gives it no .meta. */
const ignored = (name) => name.startsWith('.') || name.endsWith('~') || name === 'cvs' || name.endsWith('.tmp');

export function writeMissingMetas(projectDir, { check = false, root = 'Assets' } = {}) {
  const missing = [];
  const visit = (rel) => {
    for (const e of fs.readdirSync(path.join(projectDir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (ignored(e.name) || e.name.endsWith('.meta')) continue;
      const at = `${rel}/${e.name}`;
      if (!fs.existsSync(path.join(projectDir, `${at}.meta`))) {
        const editors = !e.isDirectory() && IMPORTED.has(path.extname(e.name).toLowerCase());
        if (check || !editors) {
          missing.push(`${at}.meta`);
          if (!check) fs.writeFileSync(path.join(projectDir, `${at}.meta`), metaText(at, { folder: e.isDirectory() }));
        }
      }
      if (e.isDirectory()) visit(at);
    }
  };
  if (fs.existsSync(path.join(projectDir, root))) visit(root);
  return missing;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir || dir.startsWith('--')) { console.error('Usage: node harness/unity-meta.mjs <project folder> [--check]'); process.exit(2); }
  const check = process.argv.includes('--check');
  const list = writeMissingMetas(dir, { check });
  console.log(`[unity-meta] ${list.length} .meta file(s) ${check ? 'missing' : 'written'}`);
  if (check && list.length) { for (const f of list.slice(0, 20)) console.error(`  ${f}`); process.exit(1); }
}
