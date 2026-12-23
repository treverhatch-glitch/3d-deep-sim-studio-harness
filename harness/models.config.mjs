/**
 * harness/models.config.mjs — Plug-and-Play Multi-Model Provider Chains
 *
 * Implements the `freecc:auto` pattern from UltraGameStudio adapted into a
 * zero-server Node module:
 *  - Every provider is optional and configured via environment variables.
 *  - Each studio role maps to an ordered failover chain (`freecc:auto`).
 *  - On HTTP 429 / 5xx / quota exhaustion, `harness/route.mjs` cools the channel
 *    down for >= 30 seconds and immediately tries the next channel in the chain.
 *  - The Executive Producer head agent is 100% swappable via `STUDIO_PRODUCER_PRESET`
 *    (`grok`, `claude`, `gemini`, `openai`, `cursor`, `ollama`, or `auto`).
 */

export const COOLDOWN_DEFAULTS = {
  rateLimitMs: 30_000,      // 30s minimum cooldown on HTTP 429
  serverErrorMs: 45_000,    // 45s cooldown on HTTP 5xx / network error
  quotaExhaustedMs: 300_000,// 5m cooldown on hard quota exhaustion
  requestTimeoutMs: 60_000, // Per-channel timeout before failing over
};

/**
 * How a model takes an effort level: levels it documents, its API default (cliDefault: Claude Code's, when it differs),
 * and param, how the level is sent: an API body path and the CLI flag of its tool (null: that road has none here).
 * sampling false: the model refuses temperature, top_p and top_k. Sources and dates: docs/MODELS.md.
 */
const effort = (levels, dflt, param, cliDefault = dflt) => Object.freeze({
  levels: Object.freeze(levels), default: dflt, cliDefault, param });
const CLAUDE_PARAM = Object.freeze({ api: 'output_config.effort', cli: '--effort' });
const COMPAT_PARAM = Object.freeze({ api: 'reasoning_effort', cli: null });
const FIVE = ['low', 'medium', 'high', 'xhigh', 'max'];
const claude = (family, generation, usd, prev, eff) => Object.freeze({ family, generation, ...usd, context: 1_000_000, prev,
  sampling: false, effort: eff });
const OPUS_USD = { in: 4, out: 20, cacheRead: 0.2 };
const SONNET_USD = { in: 2, out: 10, cacheRead: 0.1 };
/**
 * The Claude models: USD per million tokens (cacheRead: cached input). prev: the same family's model of the generation
 * before, which runs when this one is refused or unavailable. Fable is optIn: no tier, pool or chain ever picks it.
 */
export const CLAUDE_MODELS = Object.freeze({
  'claude-opus-5-6': claude('opus', '5.6', OPUS_USD, 'claude-opus-5-5', effort(FIVE, 'medium', CLAUDE_PARAM)),
  'claude-sonnet-5-6': claude('sonnet', '5.6', SONNET_USD, 'claude-sonnet-5-5', effort(FIVE, 'medium', CLAUDE_PARAM)),
  'claude-opus-5-5': claude('opus', '5.5', OPUS_USD, null, effort(FIVE, 'medium', CLAUDE_PARAM)),
  'claude-sonnet-5-5': claude('sonnet', '5.5', SONNET_USD, null, effort(FIVE, 'high', CLAUDE_PARAM, 'medium')),
  'claude-fable-5-2': Object.freeze({ ...claude('fable', '5.2', { in: 8, out: 40 }, null, effort(FIVE, 'high', CLAUDE_PARAM, 'medium')),
    optIn: true }),
});
/** The other providers' models of PROVIDERS. effort null: no level could be read in the provider's docs, so none is sent. */
export const OTHER_MODELS = Object.freeze({
  'gemini-3.1-pro-preview': { family: 'gemini', effort: effort(['low', 'medium', 'high'], 'high', COMPAT_PARAM) },
  'gemini-3-flash-preview': { family: 'gemini', effort: effort(['minimal', 'low', 'medium', 'high'], 'high', COMPAT_PARAM) },
  'gemini-2.5-pro': { family: 'gemini', effort: effort(['low', 'medium', 'high'], null, COMPAT_PARAM) },
  'gemini-2.5-flash': { family: 'gemini', effort: effort(['low', 'medium', 'high'], null, COMPAT_PARAM) },
  'gpt-5': { family: 'gpt', effort: effort(['minimal', 'low', 'medium', 'high'], 'medium', COMPAT_PARAM) },
  'grok-3-mini': { family: 'grok', effort: null },
  'llama-3.3-70b-versatile': { family: 'llama', effort: null },
  'openrouter/free': { family: 'openrouter', effort: null },
  'qwen2.5-coder:14b': { family: 'qwen', effort: null },
});
/** A model's catalogue row by its exact id (google/ and anthropic/ prefixes dropped), or null. */
export const modelRow = (model) => {
  const id = String(model || '').trim().replace(/^(google|anthropic|models)\//, '');
  return (Object.hasOwn(CLAUDE_MODELS, id) && CLAUDE_MODELS[id]) || (Object.hasOwn(OTHER_MODELS, id) && OTHER_MODELS[id]) || null;
};

/** 2.79.1 (a): the Vertex OpenAI-compatible base for the router (the same rule as harness/vertex.mjs vertexUpstream). */
function vertexBase(env = process.env) {
  const set = String(env.STUDIO_VERTEX_BASE_URL || '').trim().replace(/\/+$/, '');
  if (set && (/^https:\/\//i.test(set) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(set))) return set;
  return `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(env.VERTEX_PROJECT_ID || 'unset')}/locations/global/endpoints/openapi`;
}

/**
 * Provider endpoint registry.
 * Almost all providers expose an OpenAI-compatible `/chat/completions` endpoint;
 * Anthropic uses its native `/v1/messages` format (handled transparently by `route.mjs`).
 */
export const PROVIDERS = {
  // 2.79.1 (a, the crew's local patch folded in): Vertex AI's OpenAI-compatible endpoint on the owner's project credit
  // (VERTEX_API_KEY, VERTEX_PROJECT_ID; location global: the key works only there). The key goes as x-goog-api-key
  // (protocol vertex-openai, harness/route.mjs). Model and base are getters: .env is loaded after this module is imported.
  // STUDIO_VERTEX_BASE_URL replaces the base (https, or http on 127.0.0.1), as for the studio's Vertex proxy.
  'vertex-ai-pro': {
    id: 'vertex-ai-pro',
    label: 'Vertex Gemini Pro (project credit; set GEMINI_PRO_MODEL)',
    tier: 'credit',
    protocol: 'vertex-openai',
    get model() { return `google/${String(process.env.GEMINI_PRO_MODEL || 'gemini-3.1-pro-preview').replace(/^google\//, '')}`; },
    envKeys: ['VERTEX_API_KEY'],
    get baseUrl() { return vertexBase(); },
  },
  'vertex-ai-flash': {
    id: 'vertex-ai-flash',
    label: 'Vertex Gemini Flash (project credit; set GEMINI_FLASH_MODEL)',
    tier: 'credit',
    protocol: 'vertex-openai',
    get model() { return `google/${String(process.env.GEMINI_FLASH_MODEL || 'gemini-3-flash-preview').replace(/^google\//, '')}`; },
    envKeys: ['VERTEX_API_KEY'],
    get baseUrl() { return vertexBase(); },
  },
  'vertex-gemini-pro': {
    id: 'vertex-gemini-pro',
    label: 'Gemini Pro (set GEMINI_PRO_MODEL)',
    tier: 'credit-free',
    protocol: 'gemini-openai',
    model: process.env.GEMINI_PRO_MODEL || 'gemini-2.5-pro',
    envKeys: ['GEMINI_API_KEY', 'VERTEX_ACCESS_TOKEN'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  },
  'vertex-gemini-flash': {
    id: 'vertex-gemini-flash',
    label: 'Gemini Flash (set GEMINI_FLASH_MODEL)',
    tier: 'free',
    protocol: 'gemini-openai',
    model: process.env.GEMINI_FLASH_MODEL || 'gemini-2.5-flash',
    envKeys: ['GEMINI_API_KEY', 'VERTEX_ACCESS_TOKEN'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  },
  'groq-llama-70b': {
    id: 'groq-llama-70b',
    label: 'Groq (Llama 3.3 70B Versatile)',
    tier: 'free',
    protocol: 'openai',
    model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    envKeys: ['GROQ_API_KEY', 'GROQ_API_KEY_2'],
    baseUrl: 'https://api.groq.com/openai/v1',
  },
  'openrouter-free': {
    id: 'openrouter-free',
    label: 'OpenRouter (Free Router Channel)',
    tier: 'free',
    protocol: 'openai',
    model: process.env.OPENROUTER_FREE_MODEL || 'openrouter/free',
    envKeys: ['OPENROUTER_API_KEY'],
    baseUrl: 'https://openrouter.ai/api/v1',
    extraHeaders: {
      'HTTP-Referer': 'https://github.com/treverhatch-glitch/3d-deep-sim-studio-harness',
      'X-Title': '3D Deep-Sim AI Studio Harness',
    },
  },
  'xai-grok': {
    id: 'xai-grok',
    label: 'xAI Grok (set XAI_MODEL)',
    tier: 'byok',
    protocol: 'openai',
    model: process.env.XAI_MODEL || 'grok-3-mini',
    envKeys: ['XAI_API_KEY'],
    baseUrl: 'https://api.x.ai/v1',
  },
  'anthropic-claude': {
    id: 'anthropic-claude',
    label: 'Anthropic Claude',
    tier: 'byok',
    protocol: 'anthropic',
    model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-6',
    envKeys: ['ANTHROPIC_API_KEY'],
    baseUrl: 'https://api.anthropic.com/v1',
  },
  'openai-gpt': {
    id: 'openai-gpt',
    label: 'OpenAI (set OPENAI_MODEL)',
    tier: 'byok',
    protocol: 'openai',
    model: process.env.OPENAI_MODEL || 'gpt-5',
    envKeys: ['OPENAI_API_KEY'],
    baseUrl: 'https://api.openai.com/v1',
  },
  'ollama-local': {
    id: 'ollama-local',
    label: 'Local Ollama Worker (Offline $0)',
    tier: 'local',
    protocol: 'ollama',
    model: process.env.OLLAMA_MODEL || 'qwen2.5-coder:14b',
    envKeys: [],
    baseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1',
  },
};

/**
 * Swappable Executive Producer presets.
 * Users can set `STUDIO_PRODUCER_PRESET=grok|claude|gemini|openai|ollama|auto`.
 */
export const PRODUCER_PRESET_CHAINS = {
  auto: [
    'vertex-ai-pro',
    'vertex-gemini-pro',
    'xai-grok',
    'groq-llama-70b',
    'openrouter-free',
    'anthropic-claude',
    'openai-gpt',
    'ollama-local',
  ],
  grok: [
    'xai-grok',
    'vertex-ai-pro',
    'vertex-gemini-pro',
    'groq-llama-70b',
    'openrouter-free',
    'ollama-local',
  ],
  gemini: [
    'vertex-ai-pro',
    'vertex-gemini-pro',
    'vertex-gemini-flash',
    'groq-llama-70b',
    'ollama-local',
  ],
  claude: [
    'anthropic-claude',
    'vertex-ai-pro',
    'vertex-gemini-pro',
    'groq-llama-70b',
    'ollama-local',
  ],
  openai: [
    'openai-gpt',
    'vertex-ai-pro',
    'vertex-gemini-pro',
    'groq-llama-70b',
    'ollama-local',
  ],
  ollama: [
    'ollama-local',
    'vertex-ai-flash',
    'vertex-gemini-flash',
    'groq-llama-70b',
  ],
};

/**
 * Default role chains (`freecc:auto`).
 * Any custom role created in `studio/roles/<slug>.md` can either specify its
 * own `modelChain` in YAML frontmatter or inherit `ROLE_CHAINS.default`.
 */
export const ROLE_CHAINS = {
  producer: PRODUCER_PRESET_CHAINS[process.env.STUDIO_PRODUCER_PRESET || 'auto'] || PRODUCER_PRESET_CHAINS.auto,
  'designer-calibrator': [
    'vertex-ai-pro',
    'vertex-gemini-pro',
    'groq-llama-70b',
    'openrouter-free',
    'xai-grok',
    'anthropic-claude',
    'ollama-local',
  ],
  builder: [
    'vertex-ai-pro',
    'vertex-gemini-pro',
    'groq-llama-70b',
    'openrouter-free',
    'anthropic-claude',
    'openai-gpt',
    'ollama-local',
  ],
  'qa-playtester': [
    'vertex-ai-flash',
    'vertex-gemini-flash',
    'groq-llama-70b',
    'openrouter-free',
    'ollama-local',
  ],
  reviewer: [
    'vertex-ai-pro',
    'vertex-gemini-pro',
    'xai-grok',
    'anthropic-claude',
    'groq-llama-70b',
    'openrouter-free',
    'ollama-local',
  ],
  default: [
    'vertex-ai-flash',
    'vertex-gemini-flash',
    'groq-llama-70b',
    'openrouter-free',
    'ollama-local',
  ],
};

export function getChainForRole(role = 'default', customChain = null) {
  if (Array.isArray(customChain) && customChain.length > 0) {
    return customChain;
  }
  if (role === 'producer') {
    const preset = (process.env.STUDIO_PRODUCER_PRESET || 'auto').toLowerCase();
    return PRODUCER_PRESET_CHAINS[preset] || PRODUCER_PRESET_CHAINS.auto;
  }
  return ROLE_CHAINS[role] || ROLE_CHAINS.default;
}
