#!/usr/bin/env node
/**
 * harness/director-console/server.mjs — `npm run console [-- --port 4620] [--by <your name>]`: the studio on one page for the
 * person who directs it (docs/CONSOLE.md): what waits for a decision, takes side by side, the floor, the look, sliders, cost.
 * It answers only this machine (127.0.0.1), only a page that was opened with the address printed here: that address carries a
 * key made at each start. A decision is a person's, so an agent's session cannot start it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.mjs';
import { boardRoot } from '../event.mjs';
import { gitOut } from '../helpers.mjs';
import { personRefusal } from '../person.mjs';
import { runAction } from './actions.mjs';
import { consoleState, FileList } from './data.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PAGE = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/parts.js': ['parts.js', 'text/javascript'],
  '/new.js': ['new.js', 'text/javascript'], '/clip.js': ['clip.js', 'text/javascript'],
  '/takes.js': ['takes.js', 'text/javascript'], '/words.js': ['words.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'] };
const BODY_MAX = 65536;
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob:", 'media-src blob:',
    "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ') };

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { ...HEADERS, 'content-type': `${type}; charset=utf-8` });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const ownHosts = (port) => [`127.0.0.1:${port}`, `localhost:${port}`];

/** Another site in the same browser can reach 127.0.0.1 too: the address, the origin and the key must all be this console's. */
function refused(req, { port, token }) {
  const own = ownHosts(port);
  if (!own.includes(String(req.headers.host))) return [403, 'This address is not the console\'s.'];
  const from = req.headers.origin;
  if (from !== undefined && !own.some((h) => from === `http://${h}`)) return [403,
    'Another page asked. Open the console by its own address.'];
  return same(String(req.headers['x-console-key'] || ''), token) ? null
    : [401, 'Open the console with the whole address it printed when it started.'];
}

function bodyOf(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (d) => { size += d.length; if (size > BODY_MAX) { reject(new Error('too long')); req.destroy(); } else parts.push(d); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch { reject(new Error('not JSON')); } });
    req.on('error', reject);
  });
}

/** The console's server, not listening yet: { server, token }. deps: consoleState and runAction, for tests. */
export function createConsole({ root = boardRoot(), by, deps = {} }) {
  const token = crypto.randomBytes(24).toString('base64url');
  const files = new FileList(root);
  const state = deps.state || (() => consoleState({ root, files }));
  const act = deps.act || ((want) => runAction(want, { by, root }));
  let doing = Promise.resolve();
  const server = http.createServer((req, res) => {
    answer(req, res).catch((e) => { if (!res.headersSent) send(res, 400, { ok: false, message: String(e.message || e).slice(0, 300) });
      else res.destroy(); });
  });
  const answer = async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const page = req.method === 'GET' && Object.hasOwn(PAGE, url.pathname) ? PAGE[url.pathname] : null;
    if (page && ownHosts(server.address()?.port).includes(String(req.headers.host))) return send(res, 200,
      fs.readFileSync(path.join(PUBLIC, page[0])), page[1]);
    const why = refused(req, { port: server.address()?.port, token });
    if (why) return send(res, why[0], { ok: false, message: why[1] });
    if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, { ...(await state()), by });
    if (req.method === 'GET' && url.pathname.startsWith('/api/file/')) {
      const f = files.byId.get(url.pathname.slice(10));
      if (!f || !fs.existsSync(f.abs)) return send(res, 404, { ok: false, message: 'That file is gone.' });
      res.writeHead(200, { ...HEADERS, 'content-type': f.type });
      return fs.createReadStream(f.abs).on('error', () => res.destroy()).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/api/act') {
      if (!/^application\/json\b/.test(String(req.headers['content-type']))) return send(res, 415, { ok: false, message: 'JSON only.' });
      const want = await bodyOf(req);
      // One decision at a time, in the order they were made: two at once would write the same board.
      const mine = doing.then(() => act(want));
      doing = mine.catch(() => {});
      const r = await mine;
      return send(res, r.ok ? 200 : 409, r);
    }
    return send(res, 404, { ok: false, message: 'There is nothing here.' });
  };
  return { server, token };
}

function main() {
  const { values: o } = parseArgs({ strict: false, options: { port: { type: 'string', default: '4620' }, by: { type: 'string' } } });
  const root = boardRoot();
  const by = typeof o.by === 'string' && o.by.trim() ? o.by.trim() : gitOut(root, 'config', 'user.name');
  const why = personRefusal(by);
  if (why) { console.error(`[console] not started: ${why}`); process.exitCode = 1; return; }
  const { server, token } = createConsole({ root, by });
  server.on('error', (e) => {
    console.error(`[console] not started: ${e.code === 'EADDRINUSE' ? `port ${o.port} is taken: --port <another>` : e.message}`);
    process.exitCode = 1;
  });
  server.listen(Number(o.port), '127.0.0.1', () => {
    console.log(`Director Console for ${path.basename(root)}. Decisions are recorded as ${by}.`);
    console.log(`Open: http://127.0.0.1:${server.address().port}/#${token}\nCtrl+C closes it.`);
  });
}

if (isMain(import.meta.url)) main();
