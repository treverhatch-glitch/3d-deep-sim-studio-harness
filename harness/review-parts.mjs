/**
 * harness/review-parts.mjs — a task's diff as the requests a reviewer model gets, and what they covered. Pure: no I/O.
 * planParts splits the diff by file into at most maxParts requests under one size cap: sim and game code first, then
 * tests, config and data. Lockfiles, goldens, generated and binary files are listed by name and size; the builder's own
 * notes (hand-offs, memory, the board) are left out. partMessages writes one request, joinAnswers makes one answer of the
 * parts' (the worst verdict), coverageLine and coverageOf write and read the note's `Reviewed: <n> of <m> files` line.
 */
import { isGoldenPath, isTestPath } from './test-weakening.mjs';
import { fileKind } from './type-evidence.mjs';

const NOTES = /^(\.studio|qa\/reports)\//;
const TOLD = /^studio\/(reviews|handoffs|meetings|producer|memory|harness-notes|proof)\/.*\.(md|jsonl?|txt)$/;
const BOARD = /^studio\/((NEXT|DONE|CURRENT_TASK|HARNESS-TASKS)\.md|(task-types|pending-review|task-holds)\.json)$/;
const LOCK = /(^|\/)(package-lock|npm-shrinkwrap|packages-lock)\.json$|(^|\/)(pnpm-lock\.yaml|bun\.lockb|[^/]+\.lock)$/i;
const GENERATED = /(^|\/)(dist|generated|__generated__)\/|\.min\.(js|css)$|\.map$|\.(generated|g|designer)\.\w+$/i;
const BINARY = new RegExp(
  `\\.(${[
    'png|jpe?g|webp|gif|ico|bmp|tga|psd|exr|hdr|tiff?|dds|ktx2?|ogg|wav|mp3|flac|mp4|webm|mov',
    'glb|fbx|blend|bin|zip|gz|7z|pdf|ttf|otf|woff2?|dll|so|dylib|exe|wasm|pyc|uasset|umap|unitypackage|pck',
  ].join('|')})$`,
  'i',
);
const CODE = new RegExp(
  `\\.(${[
    'm?[jt]sx?|cjs|cts|mts|py|gd|cs|java|kts?|go|rs|rb|lua|c|cc|cpp|cxx|h|hpp|mm?|swift|php|scala|dart',
    'shader|hlsl|cginc|glsl|vert|frag|wgsl|gdshader|compute|sh|ps1|bat|cmd|sql|html?|s?css|vue|svelte|uss|uxml',
  ].join('|')})$`,
  'i',
);
const SIM = /(^|\/)(sim|simulation|core|rules)\//i;
const DATA_DIR = /(^|\/)(data|content|assets|levels|fixtures)\//i;
/** The order files are sent in. */
const SENT = ['sim', 'code', 'test', 'config', 'data'];

const slash = (f) =>
  String(f)
    .replace(/\\/g, '/')
    .replace(/^"(.*)"$/, '$1');
const size = (s) => Buffer.byteLength(s, 'utf8') + 1; // and its line end
const kbOf = (bytes) => Math.ceil(bytes / 1024);

/** What a changed file is: one of SENT, or lockfile, golden, generated, binary (listed by name), or notes (left out). */
export function kindOf(file) {
  const p = slash(file);
  if (NOTES.test(p) || TOLD.test(p) || BOARD.test(p)) return 'notes';
  if (LOCK.test(p)) return 'lockfile';
  if (isGoldenPath(p) && !CODE.test(p)) return 'golden';
  if (GENERATED.test(p)) return 'generated';
  if (BINARY.test(p)) return 'binary';
  if (isTestPath(p)) return 'test';
  if (CODE.test(p)) return SIM.test(p) ? 'sim' : 'code';
  return !DATA_DIR.test(p) && (fileKind(p) === 'config' || /(^|\/)package\.json$/.test(p)) ? 'config' : 'data';
}
/** The files of a list a reviewer has to see: no repeats, notes and by-name files left out. */
export const toReview = (files) => [...new Set((files || []).map(slash).filter(Boolean))].filter((f) => SENT.includes(kindOf(f)));

const HEAD = /^diff --(git|cc|combined) /;
const HUNK = /^@@+ /;
function nameOf(head) {
  const at = (rx) => head.map((l) => l.match(rx)?.[1]).find((x) => x && x !== '/dev/null');
  const same = head[0].match(/^diff --git "?a\/(.+?)"? "?b\/\1"?$/)?.[1];
  const raw = at(/^\+\+\+ (.+?)\t?$/) || at(/^rename to (.+)$/) || same || at(/^--- (.+?)\t?$/) || head[0].replace(HEAD, '');
  const bare = slash(raw);
  return raw === at(/^rename to (.+)$/) || raw === same ? bare : bare.replace(/^[ab]\//, '');
}

/** A git patch's sections: [{ name, head, hunks: [[line]] }]. Text before the first one (a commit's message) is dropped. */
function sections(diff) {
  const out = [];
  let cur = null;
  for (const l of String(diff || '').split('\n')) {
    if (HEAD.test(l)) {
      cur = { name: '', lines: [l], hunks: [] };
      out.push(cur);
    } else if (cur && HUNK.test(l)) cur.hunks.push([l]);
    else if (cur) (cur.hunks.at(-1) || cur.lines).push(l);
  }
  for (const s of out) {
    s.name = nameOf(s.lines);
    s.head = s.lines.join('\n').trimEnd();
  }
  return out;
}

const textOf = (sec) => [sec.head, ...sec.hunks.map((h) => h.join('\n'))].join('\n');
/** The files of a patch, each once (its sections of every commit together): [{ file, kind, secs, bytes }]. */
function filesOf(diff, clean) {
  const files = new Map();
  for (const s of sections(diff)) files.set(s.name, [...(files.get(s.name) || []), s]);
  return [...files].map(([file, raw]) => {
    const kind = kindOf(file);
    const text = raw.map(textOf).join('\n');
    const secs = SENT.includes(kind) ? sections(clean(text)) : [];
    const own = secs.reduce((n, s) => n + size(s.head) + s.hunks.reduce((m, h) => m + size(h.join('\n')), 0), 0);
    return { file, kind, secs, bytes: secs.length ? own : size(text) };
  });
}

/** The requests being filled: { parts, last, open, put, room }. open() is null once maxParts are open. */
function makeBox(cap, maxParts) {
  const parts = [];
  const open = () => (parts.length >= maxParts ? null : (parts.push({ text: [], bytes: 0, files: new Set() }), parts.at(-1)));
  const put = (p, file, text) => {
    p.text.push(text);
    p.bytes += size(text);
    p.files.add(file);
  };
  return { parts, cap, open, put, last: () => parts.at(-1) || open(), room: (p) => cap - p.bytes };
}

const LEAST = 200; // bytes: less room than this is not worth a cut line
/** One hunk that no request holds whole, cut between its lines (a line longer than a request is cut too). */
function putLines(box, f, sec, hunk, on) {
  const lines = hunk.slice(1);
  let title = hunk[0];
  for (let i = 0; ;) {
    const p = box.last();
    const lead = `${on.part === p ? '' : `${sec.head}\n`}${title}`;
    let room = box.room(p) - size(lead);
    const take = [];
    for (; i < lines.length && size(lines[i]) <= room; i += 1) {
      take.push(lines[i]);
      room -= size(lines[i]);
    }
    if (i < lines.length && room >= LEAST && size(lines[i]) > box.cap - size(`${sec.head}\n${hunk[0]} (continued)`)) {
      const some = Buffer.from(lines[i], 'utf8')
        .subarray(0, room - 1)
        .toString('utf8')
        .replace(/\uFFFD$/, '');
      take.push(some);
      lines[i] = `${lines[i][0]}${lines[i].slice(some.length)}`;
    }
    if (take.length) {
      box.put(p, f.file, [lead, ...take].join('\n'));
      on.part = p;
      f.sent += size(take.join('\n'));
    }
    if (i >= lines.length) return true;
    if ((!take.length && !p.bytes) || !box.open()) return false;
    title = `${hunk[0]} (continued)`;
  }
}

/** One file, cut between hunks (tight: also inside one, so every request is filled). False when the requests are full. */
function putCut(box, f, tight) {
  for (const sec of f.secs) {
    const on = { part: null };
    for (const hunk of sec.hunks.length ? sec.hunks : [null]) {
      const text = hunk ? hunk.join('\n') : '';
      const whole = (p) => (on.part === p ? 0 : size(sec.head)) + (hunk ? size(text) : 0);
      let p = box.last();
      if (whole(p) > box.room(p) && (!tight || !hunk) && size(sec.head) + size(text) <= box.cap) p = box.open();
      if (!p) return false;
      if (whole(p) <= box.room(p)) {
        box.put(p, f.file, [...(on.part === p ? [] : [sec.head]), ...(hunk ? [text] : [])].join('\n'));
        on.part = p;
        f.sent += size(text);
      } else if (!hunk || !putLines(box, f, sec, hunk, on)) return false;
    }
  }
  return true;
}

/** Fill the requests: 'files' keeps a file whole where one request holds it, 'hunks' cuts at hunks, 'lines' anywhere. */
function pack(files, { cap, maxParts, by }) {
  const box = makeBox(cap, maxParts);
  const whole = (p, f) => {
    box.put(p, f.file, f.secs.map(textOf).join('\n'));
    f.sent = f.bytes;
    f.done = true;
  };
  let full = false;
  for (const f of files) {
    f.sent = 0;
    let p = box.last();
    if (full) p = box.parts.find((x) => f.bytes <= box.room(x));
    else if (f.bytes > box.room(p) && by === 'files' && f.bytes <= cap) p = box.open();
    if (p && f.bytes <= box.room(p)) {
      whole(p, f);
      continue;
    }
    f.done = Boolean(p) && !full && putCut(box, f, by === 'lines');
    if (!f.done) full = true;
  }
  return { parts: box.parts, all: files.every((f) => f.done) };
}

/**
 * The requests for one diff: { parts: [{ text, files }], files, coverage }. cap: bytes of diff a request; files: the names
 * git says the task changed (one the diff lacks counts as not shown); clean(text): takes secrets out of a file's patch.
 * coverage: { files, seen, kb, kbSent, partial, left: [{ file, bytes }], listed: [{ file, kind, bytes }], notes, cap, maxParts }.
 */
export function planParts(diff, { cap, maxParts, files = [], clean = (t) => t }) {
  const all = filesOf(diff, clean);
  const have = new Set(all.map((f) => f.file));
  const gone = toReview(files)
    .filter((f) => !have.has(f))
    .map((file) => ({ file, kind: kindOf(file), bytes: 0 }));
  const send = SENT.flatMap((k) => all.filter((f) => f.kind === k));
  let got = null;
  for (const by of ['files', 'hunks', 'lines']) {
    got = pack(send, { cap, maxParts, by });
    if (got.all) break;
  }
  const left = [...send.filter((f) => !f.done).map(({ file, bytes }) => ({ file, bytes })), ...gone];
  const total = send.reduce((n, f) => n + f.bytes, 0);
  const sent = send.reduce((n, f) => n + (f.done ? f.bytes : Math.min(f.sent, f.bytes - 1)), 0);
  const parts = got.parts.map((p) => ({ text: p.text.join('\n'), files: [...p.files] }));
  return {
    parts: parts.length ? parts : [{ text: '(no file to show: see the list above)', files: [] }],
    files: [...all.filter((f) => f.kind !== 'notes').map(({ file, kind, bytes }) => ({ file, kind, bytes })), ...gone],
    coverage: {
      files: send.length + gone.length,
      seen: send.length - (left.length - gone.length),
      partial: left.length > 0,
      left,
      kb: kbOf(total),
      kbSent: sent < total ? Math.floor(sent / 1024) : kbOf(total),
      cap,
      maxParts,
      listed: all.filter((f) => !SENT.includes(f.kind) && f.kind !== 'notes').map(({ file, kind, bytes }) => ({ file, kind, bytes })),
      notes: all.filter((f) => f.kind === 'notes').length,
    },
  };
}

// A task id in a file name reads T_102 here: a note is matched to a task by the ids in its text.
const unId = (f) => f.replace(/\b([A-Z]+)-(\d+)\b/g, '$1_$2');
const more = (list, most) => (list.length > most ? ` and ${list.length - most} more` : '');
const some = (list, say, most = 10) => `${list.slice(0, most).map(say).join(', ')}${more(list, most)}`;

/** The note's line: `Reviewed: 4 of 9 files, 90 of 410 KB; not sent: ...; listed by name only: ...`. */
export function coverageLine(c) {
  const out = [`Reviewed: ${c.seen} of ${c.files} files, ${c.kbSent} of ${c.kb} KB`];
  const unsent = (f) => `${unId(f.file)} (${f.bytes ? `${kbOf(f.bytes)} KB` : 'git gave no diff of it'})`;
  if (c.left.length) out.push(`not sent whole: ${some(c.left, unsent)}`);
  if (c.listed.length) out.push(`listed by name only: ${some(c.listed, (f) => `${unId(f.file)} (${f.kind}, ${kbOf(f.bytes)} KB)`)}`);
  if (c.notes) out.push(`left out: ${c.notes} of the builder's own notes`);
  return out.join('; ');
}
const LINE = /^[ \t>*_#-]*reviewed[ \t*_]*:[ \t*_]*(\d+) of (\d+) files?(?:,\s*([\d.]+) of ([\d.]+) KB)?.*$/gim;
/** What a note's last such line says: { seen, files, kbSent, kb }, or null when it has none. */
export function coverageOf(text) {
  const m = [...String(text || '').matchAll(LINE)].at(-1);
  return m ? { seen: Number(m[1]), files: Number(m[2]), kbSent: Number(m[3] ?? 0), kb: Number(m[4] ?? 0) } : null;
}
/** A model's answer without lines that look like the harness's own. */
export const dropCoverage = (text) =>
  String(text || '')
    .replace(LINE, '')
    .trim();

const REGRESSION = /^\s*\[( |x)\] Regression fails on the code before the fix(?::\s*(.*))?$/m;
/** The done-check's rows as the harness's facts; for a bug, whether its regression fails on the code before the fix. */
export function harnessFacts(summary, type = '') {
  const s = String(summary || '').trim();
  const m = s.match(REGRESSION);
  const row = !m
    ? 'not known (the done-check has no such row)'
    : m[1] === 'x'
      ? 'it fails there, as it should'
      : `NOT shown to fail there${m[2] ? ` (${m[2].slice(0, 300)})` : ''}`;
  return [
    "From the harness (its own checks, run for this review; not the builder's words). The done-check's summary:",
    s.slice(-4000) || '(the done-check printed nothing)',
    ...(type === 'bug' ? [`The bug's regression on the code before the fix: ${row}`] : []),
  ].join('\n');
}

const SYSTEM = [
  'You review work for a small game studio. The game logic must be deterministic: seeded random numbers only, no clock, no browser objects inside the simulation, a fixed tick.',
  " Be strict about bugs, determinism, missing tests and unclear hand-offs; don't nitpick style. Answer in this exact shape:\n",
  'VERDICT: APPROVE or VERDICT: CHANGES\nWHY: two or three sentences.\nISSUES:\n- file and line or area: the problem, and the fix (or "- none")',
].join('');
const NAMES_MOST = 300;
/** The two messages of request `i`: the task, the spec, every file's name, the harness's facts and that part of the diff. */
export function partMessages({ task, type, builder, spec = '', commits = 1, plan, i = 0, facts = '' }) {
  const { parts, files, coverage: c } = plan;
  const part = parts[i];
  const named = (f) => `- ${f.file} (${SENT.includes(f.kind) ? '' : `${f.kind}, by name only, `}${kbOf(f.bytes)} KB)`;
  const names = `${files.slice(0, NAMES_MOST).map(named).join('\n') || '- none'}${more(files, NAMES_MOST)}`;
  const cut = !c.partial
    ? ''
    : [
        ` (the diff was cut at ${Math.round(c.cap / 102.4) / 10} KB a request, at most ${c.maxParts} requests`,
        ` (review.maxParts in studio/game.json): ${c.left.length} of ${c.files} files are not shown whole;`,
        ' say in WHY if what you see is not enough to judge)',
      ].join('');
  const of =
    parts.length === 1
      ? ''
      : [
          `\nThis is part ${i + 1} of ${parts.length} of one diff: ${part.files.join(', ')}.`,
          ' The other parts are reviewed on their own: judge this one, and say in WHY what it needs from another.',
        ].join('');
  const user = [
    `Task ${task.id} (${type}): ${task.title}\nBuilt by: ${builder}`,
    ...(spec ? [`Spec:\n${spec}`] : []),
    `Every file this task changed:\n${names}`,
    ...(facts ? [facts] : []),
    `Changes (${commits} commit${commits === 1 ? '' : 's'})${cut}:${of}\n${part.text}`,
  ];
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: user.join('\n\n') },
  ];
}

const VERDICTS = ['changes', null, 'unsure', 'approve'];
/** The worst of the parts' verdicts: changes, then no verdict (null), then unsure, then approve. */
export const worstVerdict = (list) => VERDICTS.find((v) => list.some((x) => (x || null) === v)) ?? null;
/** One answer from the parts' [{ text, verdict, model }]: the worst verdict on its own line (none when that is null), then each part. */
export function joinAnswers(plan, answers) {
  if (answers.length === 1) return dropCoverage(answers[0].text);
  const worst = worstVerdict(answers.map((a) => a.verdict));
  const say = { approve: 'OK', changes: 'asks for changes', unsure: 'unsure' };
  const by = (a) => (a.model ? ` (${a.model})` : '');
  const body = answers.map((a, i) =>
    [
      `### Part ${i + 1} of ${answers.length}${by(a)}: ${say[a.verdict] || 'no verdict'}`,
      some(plan.parts[i].files, unId),
      '',
      dropCoverage(a.text)
        .replace(/^[ \t>*_#-]*verdict\**\s*:.*$/gim, '')
        .trim(),
    ].join('\n'),
  );
  return `${worst ? `VERDICT: ${worst}\n` : ''}${body.join('\n\n')}`;
}
