/**
 * harness/pipelines/audio/lane.mjs — the audio pipeline for a project in a repository of its own: task done judges the
 * studio's files (core.mjs) and never sees a sound a lane puts there, so the train's lane check asks here before it lands.
 *   laneSounds({ root, repo, head, paths, scratch }, project) -> { problems, warnings }
 * The sounds the lane's commit adds or changes are written out of git (Git LFS files as their content) and judged by the
 * gate's own checkFiles, with this studio's studio/audio.json.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { audioConfig, checkFiles, isSoundFile } from '../../audio-gate.mjs';

const SOUND_MAX = 512 * 1048576;
const LFS_POINTER = 'version https://git-lfs.github.com/spec/';

function git(repo, args) {
  const r = spawnSync('git', args, { cwd: repo, windowsHide: true, timeout: 120000, maxBuffer: SOUND_MAX });
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]}: ${String(r.error?.message || r.stderr).trim().slice(0, 200)}`);
  return r.stdout;
}

export function laneSounds({ root, repo, head, paths, scratch }, project) {
  const changed = (paths || []).filter((f) => f.startsWith(project) && isSoundFile(f));
  if (!changed.length) return { problems: [], warnings: [] };
  const there = new Set(String(git(repo, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', head, '--', ...changed])).split('\0'));
  const dir = path.join(scratch, 'sounds');
  const [files, away] = [[], []];
  for (const f of changed.filter((x) => there.has(x))) {
    const bytes = git(repo, ['cat-file', '--filters', `${head}:${f}`]);
    const rel = f.slice(project.length);
    if (bytes.subarray(0, LFS_POINTER.length).toString('latin1') === LFS_POINTER) { away.push(rel); continue; }
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), bytes);
    files.push(rel);
  }
  const res = checkFiles(dir, files, { cfg: audioConfig(root) });
  const said = (key) => res.files.flatMap((f) => f[key].map((x) => `sound: ${f.file}: ${x.check}: ${x.why}`));
  const unread = away.map((f) => `sound: ${f}: not judged: only its Git LFS pointer is here`);
  return { problems: said('fails'), warnings: [...said('warnings'), ...unread] };
}
