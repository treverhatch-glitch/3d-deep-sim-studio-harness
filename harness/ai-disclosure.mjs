#!/usr/bin/env node
/**
 * harness/ai-disclosure.mjs — the text for Steam's content survey about AI, written from the asset ledger and the voice bank.
 *   node harness/ai-disclosure.mjs [--root <studio>] [--json]
 * aiDisclosure({ root, project }) -> { preGenerated: [{ kind, count, tools, files }], live, text, problems }
 * Pre-generated: every approved game row with `generated` and every line of the voice bank. Live-generated:
 * release.steam.liveAi (the guardrails, in words), which shipped code that names a model service needs.
 * What the ledger does not record is not in it, such as words an agent wrote into code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMAGE_EXT, MODEL_EXT } from './asset-gate.mjs';
import { AUDIO_EXT } from './audio-wav.mjs';
import { readJson } from './fsafe.mjs';
import { flagValueOf, isObj, slash } from './helpers.mjs';
import { readCatalog } from './pipelines/asset/catalog.mjs';
import { readFileJson, voicePlaces, wavPathOf } from './pipelines/audio/voice/script.mjs';
import { projectDirOf } from './pipelines/lane-hardware/lifecycle.mjs';
import { shippedFiles } from './pipelines/unity-validation/adapters/unity-release.mjs';

const KINDS = ['art', 'sound', 'music', 'text', 'voice'];
const NAMES = { art: 'Art', sound: 'Sound effects', music: 'Music', text: 'Text', voice: 'Voice' };
const TEXT_EXT = ['.txt', '.json', '.csv', '.md', '.po', '.xliff', '.xlf', '.yaml', '.yml'];
const PICTURE_EXT = [...IMAGE_EXT, ...MODEL_EXT];
const MODEL_HOSTS = ['api.openai.com', 'openai.azure.com', 'api.anthropic.com', 'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com', 'bedrock-runtime', 'api.mistral.ai', 'api.cohere.', 'openrouter.ai', 'api.groq.com',
  'api.together.xyz', 'api.deepseek.com', 'api.x.ai', 'api.replicate.com', 'api.stability.ai', 'api.elevenlabs.io',
  'api-inference.huggingface.co', 'api.inworld.ai', 'api.convai.com', 'localhost:11434'];
const NOTE = 'Code tools are not listed, because the form asks about content that players see or hear.';
const said = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : []);

const COMMENT_OR_TEXT = /(@"(?:[^"]|"")*"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
/** A C# file's code with its comments taken out. */
export const codeOf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(COMMENT_OR_TEXT, (_, t) => t || ' ');
/** The C# a build takes along: [{ file, code }], without Editor and Tests folders. */
export const shippedCode = (project) => (project ? shippedFiles(project, ['.cs']) : [])
  .map((file) => ({ file, code: codeOf(path.join(project, file)) }));

function kindOf(row) {
  const file = slash(said(row.file)).toLowerCase();
  const ext = path.extname(file);
  if (row.pack === 'voice' || row.kind === 'voice') return 'voice';
  if (row.kind === 'music' || (AUDIO_EXT.includes(ext) && /music/.test(`${file} ${said(row.pack)}`.toLowerCase()))) return 'music';
  if (row.kind === 'sound' || AUDIO_EXT.includes(ext)) return 'sound';
  if (row.kind === 'text' || (TEXT_EXT.includes(ext) && !PICTURE_EXT.includes(ext))) return 'text';
  return 'art';
}

const toolOf = (g) => {
  const name = said(g?.tool) || said(g?.provider) || 'a tool that is not recorded';
  return said(g?.model) ? `${name} (${said(g.model)})` : name;
};

/** The made things of the ledger and the voice bank: { items: [{ kind, tool, file, terms }], problems }. */
function made(root) {
  const cat = readCatalog(root);
  const rows = list(cat.ledger.assets).filter((r) => isObj(r) && (r.use === undefined || r.use === 'game') && !r.pending);
  const items = rows.filter((r) => r.generated || /^generated\b/i.test(said(r.licence || r.license)))
    .map((r) => ({ kind: kindOf(r), tool: toolOf(r.generated), file: slash(said(r.file)), terms: said(r.generated?.terms),
      sha: r.sha256 }));
  const places = voicePlaces(root);
  const bank = readFileJson(path.join(root, places.bankRel));
  const known = new Set(items.map((i) => i.sha).filter(Boolean));
  for (const l of list(bank.json?.lines).filter((x) => isObj(x) && !known.has(x.sha256))) {
    items.push({ kind: 'voice', tool: toolOf({ tool: l.madeBy?.provider, model: l.madeBy?.voice }),
      file: `${places.outDir}/${wavPathOf(l)}`, terms: said(l.madeBy?.terms) });
  }
  const problems = [cat.why, bank.why && `${places.bankRel} cannot be read: ${bank.why}`].filter(Boolean);
  for (const i of items.filter((x) => !x.terms)) {
    problems.push(`${i.file}: it is made by a tool, and the terms it was made under are not recorded`);
  }
  return { items, problems };
}

function liveParts(root, project) {
  const guardrails = said(readJson(path.join(root, 'studio', 'game.json'), null)?.release?.steam?.liveAi);
  const calls = shippedCode(project).map(({ file, code }) => ({ file, hosts: MODEL_HOSTS.filter((h) => code.includes(h)) }))
    .filter((c) => c.hosts.length);
  const problems = guardrails ? [] : calls.map((c) => `${c.file} calls a model service (${c.hosts.join(', ')}) and`
    + ' studio/game.json release.steam.liveAi does not say what guards what it makes');
  const hosts = [...new Set(calls.flatMap((c) => c.hosts))].sort();
  const live = guardrails || calls.length ? [{ guardrails, hosts, files: calls.map((c) => c.file) }] : [];
  return { live, problems };
}

function textOf(preGenerated, live, project) {
  const pre = preGenerated.map((p) => `- ${NAMES[p.kind]}: ${p.count} file${p.count === 1 ? '' : 's'}, made with ${p.tools.join(', ')}.`);
  const run = live.filter((l) => l.guardrails).map((l) => `The game makes content with a model while it runs.`
    + ` What guards it: ${l.guardrails}`);
  return [pre.length ? 'Pre-generated (made with a model before release and shipped with the game):'
    : 'Pre-generated: the asset record of this game lists no content that a model made.', ...pre, '',
  run.length ? `Live-generated: ${run.join(' ')}`
    : live.length ? 'Live-generated: not described yet (release.steam.liveAi is not set).'
      : project ? 'Live-generated: none. No model service was found in the code of the game.'
        : 'Live-generated: not checked, because no engine project was found.', '', NOTE].join('\n');
}

export function aiDisclosure({ root, project = projectDirOf(root) }) {
  const { items, problems } = made(root);
  const preGenerated = KINDS.map((kind) => {
    const of = items.filter((i) => i.kind === kind);
    return { kind, count: of.length, tools: [...new Set(of.map((i) => i.tool))].sort(), files: of.map((i) => i.file).sort() };
  }).filter((p) => p.count);
  const running = liveParts(root, project);
  return { preGenerated, live: running.live, text: textOf(preGenerated, running.live, project),
    problems: [...problems, ...running.problems] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const root = path.resolve(flagValueOf(argv)('root') || process.cwd());
  const r = aiDisclosure({ root });
  console.log(argv.includes('--json') ? JSON.stringify(r) : r.text);
  for (const p of r.problems) console.error(`[ai-disclosure] FAIL ${p}`);
  process.exitCode = r.problems.length ? 1 : 0;
}
