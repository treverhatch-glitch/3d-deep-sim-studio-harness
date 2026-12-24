/** harness/engines/unity/version-file.mjs — how a folder is known to be a Unity project. */
import fs from 'node:fs';
import path from 'node:path';

export const isUnityProject = (dir) => fs.existsSync(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'));
