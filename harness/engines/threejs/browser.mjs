/**
 * harness/engines/threejs/browser.mjs — a browser without a window, driven through its own debugging door (the DevTools protocol), so the
 * harness needs no package for it: Chrome, Edge or Chromium as installed, or STUDIO_BROWSER. Every page, console and network fault is kept.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { onPath } from '../../helpers.mjs';

const START_MS = 60000;
const NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome', 'msedge', 'microsoft-edge'];
const PLACES = {
  win32: ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((v) =>
    process.env[v]
      ? ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].map((p) => path.join(process.env[v], p))
      : [],
  ),
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
};
/** The browser's program, or ''. */
export function browserBin(env = process.env) {
  if (env.STUDIO_BROWSER) return fs.existsSync(env.STUDIO_BROWSER) || onPath(env.STUDIO_BROWSER) ? env.STUDIO_BROWSER : '';
  return (PLACES[process.platform] || []).find((f) => fs.existsSync(f)) || NAMES.find((n) => onPath(n)) || '';
}
export const NO_BROWSER = 'no browser is here: install Chrome, Edge or Chromium, or set STUDIO_BROWSER to its program';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2',
};
/** Shows a folder at an address of this machine only: { url, close() }. */
export async function serve(dir) {
  const top = fs.realpathSync(dir);
  const server = http.createServer((q, a) => {
    const rel = decodeURIComponent(new URL(q.url, 'http://x').pathname);
    const file = path.join(top, rel === '/' ? 'index.html' : rel);
    if (rel === '/favicon.ico') return a.writeHead(204).end();
    if (!file.startsWith(top + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return a.writeHead(404).end();
    a.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    return fs.createReadStream(file).pipe(a);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Ends a browser that did not go by itself, and what it started. */
function endTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else child.kill('SIGKILL');
}
/** Its folder. On Windows a helper of the browser may hold a file for a while: a folder in the temp folder is worth no waiting. */
function forget(home) {
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
  } catch {
    /* the system clears its temp folder */
  }
}

/** Opens the browser: { page(options), close() }. */
export async function openBrowser({ env = process.env } = {}) {
  const bin = browserBin(env);
  if (!bin) throw new Error(NO_BROWSER);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-browser-'));
  const root = process.platform === 'linux' && process.getuid?.() === 0;
  const child = spawn(
    bin,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${home}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--disable-background-networking',
      '--disable-component-update',
      '--mute-audio',
      '--hide-scrollbars',
      // The processor draws, on every machine: the same picture everywhere, a graphics card stays free for whoever works there, and Windows
      // without one is not left to its basic driver, which takes four times as long.
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      ...(root ? ['--no-sandbox'] : []),
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  let gone = '';
  child.on('error', (e) => (gone = e.message));
  child.on('exit', (code) => (gone ||= `it ended (exit ${code})`));
  const door = path.join(home, 'DevToolsActivePort');
  for (const until = Date.now() + START_MS; !fs.existsSync(door) || !fs.readFileSync(door, 'utf8').includes('\n');) {
    if (gone || Date.now() > until) throw new Error(`the browser did not start: ${gone || 'no answer in a minute'}`);
    await wait(50);
  }
  const [port, at] = fs.readFileSync(door, 'utf8').trim().split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${at}`);
  await new Promise((done, no) => Object.assign(socket, { onopen: done, onerror: () => no(new Error('the browser did not answer')) }));
  const asked = new Map();
  const heard = new Map();
  let n = 0;
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const [done, no] = asked.get(m.id) || [];
      asked.delete(m.id);
      if (m.error) no?.(new Error(m.error.message));
      else done?.(m.result);
    } else heard.get(m.sessionId)?.(m);
  };
  socket.onclose = () => asked.forEach(([, no]) => no(new Error('the browser is gone')));
  const send = (method, params = {}, sessionId = undefined) =>
    new Promise((done, no) => {
      asked.set((n += 1), [done, no]);
      socket.send(JSON.stringify({ id: n, method, params, sessionId }));
    });
  return {
    page: (o) => openPage(send, heard, o),
    async close() {
      const ended = new Promise((done) => (gone ? done() : child.once('exit', done)));
      await send('Browser.close').catch(() => {});
      await Promise.race([ended, wait(5000)]);
      if (!gone) endTree(child);
      forget(home);
    },
  };
}

const KEYS = {
  Space: ' ',
  Enter: 'Enter',
  Escape: 'Escape',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
};

/** One tab with nothing kept from another: size, phone or not, and everything that goes wrong in it. */
async function openPage(send, heard, { width = 1280, height = 720, phone = false, own = '', before = '' } = {}) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const ask = (m, p) => send(m, p, sessionId);
  const faults = [];
  const outside = [];
  const urls = new Map();
  const on = {
    'Runtime.exceptionThrown': (p) =>
      faults.push(`error: ${p.exceptionDetails.exception?.description?.split('\n').slice(0, 2).join(' ') || p.exceptionDetails.text}`),
    'Runtime.consoleAPICalled': (p) =>
      p.type === 'error' &&
      faults.push(
        `console.error: ${p.args
          .map((a) => a.value ?? a.description)
          .join(' ')
          .slice(0, 300)}`,
      ),
    'Network.requestWillBeSent': (p) => {
      urls.set(p.requestId, p.request.url);
      if (own && /^(?:https?|wss?):/.test(p.request.url) && !p.request.url.startsWith(own)) outside.push(p.request.url);
    },
    'Network.responseReceived': (p) => p.response.status >= 400 && faults.push(`${p.response.status}: ${p.response.url}`),
    'Network.loadingFailed': (p) => !p.canceled && faults.push(`did not load: ${urls.get(p.requestId)} (${p.errorText})`),
    'Inspector.targetCrashed': () => faults.push('the page crashed'),
  };
  heard.set(sessionId, (m) => on[m.method]?.(m.params));
  for (const d of ['Page', 'Runtime', 'Network', 'Inspector']) await ask(`${d}.enable`);
  await ask('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
  if (phone) await ask('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  if (before) await ask('Page.addScriptToEvaluateOnNewDocument', { source: before });
  const run = async (expression) => {
    const r = await ask('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || r.exceptionDetails.text);
    return r.result.value;
  };
  const key = (code, type) =>
    ask('Input.dispatchKeyEvent', {
      type,
      code,
      key: KEYS[code] || code.replace(/^Key/, '').toLowerCase(),
      ...(type === 'keyDown' && KEYS[code] === ' ' ? { text: ' ' } : {}),
    });
  return {
    faults,
    outside,
    run,
    width,
    height,
    open: (url) => ask('Page.navigate', { url }),
    async until(expression, ms = 60000, what = expression) {
      for (const end = Date.now() + ms; ;) {
        if (await run(`Boolean(${expression})`).catch(() => false)) return;
        if (Date.now() > end || (await run('Boolean(document.querySelector(".kit-fault"))').catch(() => false)))
          throw new Error(`not so: ${what}${faults.length ? ` (${faults[0]})` : ''}`);
        await wait(100);
      }
    },
    down: (code) => key(code, 'keyDown'),
    up: (code) => key(code, 'keyUp'),
    touch: (type, x, y) => ask('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] }),
    async picture(file = '') {
      const { data } = await ask('Page.captureScreenshot', { format: 'png' });
      if (file) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
      }
      return data;
    },
    close: () => send('Target.disposeBrowserContext', { browserContextId }),
  };
}
