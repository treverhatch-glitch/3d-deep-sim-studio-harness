/** harness/loop-install.mjs — `npm run studio -- install | uninstall`: the studio's loop at login (launchd, Task Scheduler or systemd). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mainRoot } from './main-root.mjs';

const DOCTYPE = '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">';
/** Start at login: the system's own way of keeping a program there. */
export function install(remove) {
  const root = mainRoot();
  const slug = path
    .basename(root)
    .replace(/[^a-z0-9-]/gi, '-')
    .toLowerCase();
  const args = [process.execPath, path.join(root, 'harness', 'loop.mjs'), 'start', '--foreground'];
  const xml = (a) => String(a).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const os1 = (c, ...a) => spawnSync(c, a, { windowsHide: true, encoding: 'utf8' });
  if (process.platform === 'win32') {
    const r = remove
      ? os1('schtasks', '/Delete', '/F', '/TN', `Studio ${slug}`)
      : os1('schtasks', '/Create', '/F', '/SC', 'ONLOGON', '/TN', `Studio ${slug}`, '/TR', args.map((a) => `"${a}"`).join(' '));
    return r.status === 0
      ? `Scheduled task "Studio ${slug}" ${remove ? 'removed' : 'made: the loop starts when you log in'}.`
      : `Task Scheduler said: ${(r.stderr || r.stdout).trim()}`;
  }
  const mac = process.platform === 'darwin';
  const file = mac
    ? path.join(os.homedir(), 'Library', 'LaunchAgents', `com.studio.${slug}.plist`)
    : path.join(os.homedir(), '.config', 'systemd', 'user', `studio-${slug}.service`);
  if (mac) os1('launchctl', 'unload', '-w', file);
  else if (remove) os1('systemctl', '--user', 'disable', '--now', path.basename(file));
  if (remove) {
    fs.rmSync(file, { force: true });
    return `Removed ${file}.`;
  }
  const env = { PATH: process.env.PATH || '', HOME: os.homedir() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    mac
      ? `<?xml version="1.0" encoding="UTF-8"?>\n${DOCTYPE}\n<plist version="1.0"><dict>` +
          `<key>Label</key><string>com.studio.${slug}</string>` +
          `<key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join('')}</array>` +
          `<key>WorkingDirectory</key><string>${xml(root)}</string><key>EnvironmentVariables</key><dict>${Object.entries(env)
            .map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`)
            .join('')}</dict><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict></dict></plist>\n`
      : `[Unit]\nDescription=Game studio (${slug})\n\n` +
          `[Service]\nWorkingDirectory=${root}\nEnvironment="PATH=${env.PATH}" "HOME=${env.HOME}"\n` +
          `ExecStart=${args.map((a) => `"${a}"`).join(' ')}\nRestart=on-failure\n\n` +
          `[Install]\nWantedBy=default.target\n`,
  );
  if (mac) os1('launchctl', 'load', '-w', file);
  else {
    os1('systemctl', '--user', 'daemon-reload');
    os1('systemctl', '--user', 'enable', '--now', path.basename(file));
  }
  return `Installed ${file}: the loop starts at login. npm run studio -- uninstall removes it.`;
}
