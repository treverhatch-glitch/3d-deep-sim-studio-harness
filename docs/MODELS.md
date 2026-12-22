# Model IDs

`harness/models.config.mjs` is the source of truth. Override with env vars when a provider changes names.

| Provider | Default model | Override |
|----------|----------------|----------|
| NVIDIA NIM | `nvidia/llama-3.3-nemotron-super-49b-v1.5` | `NVIDIA_GLM_MODEL` |
| Groq | `llama-3.3-70b-versatile` | `GROQ_MODEL` |
| Anthropic | `claude-sonnet-5-6` | `ANTHROPIC_MODEL` |
| OpenAI | `gpt-5` | `OPENAI_MODEL` |
| xAI | `grok-3-mini` | `XAI_MODEL` |
| Ollama | `qwen2.5-coder:14b` | `OLLAMA_MODEL` |

If a default id 404s, set the env override. Do not hardcode secrets.

## The Claude 5.6 ladder

`TIERS` in `harness/model-tiers.mjs` is the table; prices are in `CLAUDE_MODELS` (`harness/models.config.mjs`).

| Tier | Model and effort | Work | Fallback |
|------|------------------|------|----------|
| T1 light | `claude-sonnet-5-6`, low | scoped reading, search, docs, mechanical edits, lint and format fixes | `claude-sonnet-5-5` |
| T2 build | `claude-sonnet-5-6`, medium | well-specified build tasks and tests | `claude-sonnet-5-5` |
| T3 hard | `claude-opus-5-6`, low | a build task that failed T2 once, multi-file changes, debugging | `claude-opus-5-5` |
| T4 design | `claude-opus-5-6`, high | architecture, planning, cross-cutting changes, tricky bugs, security | `claude-opus-5-5` |
| T5 judge | `claude-opus-5-6`, xhigh | the final judge or release review only | `claude-opus-5-5` |

- This is the default: with no `studio/models.json` and no setting, the Claude pools run these models.
  `"routing": { "claudeGeneration": "5.5" }` in `studio/game.json` puts them back on 5.5, with no ladder. A model that
  `studio/models.json` names itself always wins.
- A failed try moves the work one tier up, to T4 at most, and the route's reason says so. T1 to T2 keeps the model and
  raises the effort; T3 changes the model. Opus goes from low to high: medium costs more than low for the same score.
- A refused 5.6 model gives way to its tier's 5.5 model.

Why Sonnet stops at medium (read on 22 December 2026):

| Effort | Opus 5.6: index, cost per task | Sonnet 5.6: index, cost per task |
|--------|--------------------------------|----------------------------------|
| low | 59, about $1.42 | 46, about $0.85 |
| medium | 59, about $1.6 to $2.1 | 49, about $0.7 to $1.1 |
| high | 61, about $2.1 | 54, about $2.2 |
| xhigh | 62, about $2.9 to $3.4 | 57, about $2.8 to $4.3 |
| max | 65, about $11.4 | 59, about $7.8 |

The index is Artificial Analysis Index v5.1, as several outlets report it; they differ on the dollars but agree on the
order. Opus at low scores higher than Sonnet at high for less money. Anthropic's own FrontierCode 2.0 figures: Sonnet 5.6
low 42% at $0.48 and medium 47% at $0.59, Opus 5.6 medium 56%; at xhigh Opus 57.6%, Sonnet 52.1%.
These figures are third-party or vendor benchmark costs, not the studio's own measurements.

Per million tokens: Opus 5.6 $4 in, $20 out, $0.20 cached input; Sonnet 5.6 $2 in, $10 out, $0.10 cached input.

## Effort: one policy for every model

`effortFor` (`harness/model-tiers.mjs`) picks the level and gives the reason; the levels are data in `CLAUDE_MODELS` and
`OTHER_MODELS` (`harness/models.config.mjs`). A level that could not be read in the provider's docs is never guessed.

| Model | Levels | API default | Sent as | What the harness picks |
|-------|--------|-------------|---------|------------------------|
| Opus 5.6, Opus 5.5 | low, medium, high, xhigh, max | medium | `output_config.effort`; `--effort` | low for debugging and a failed T2 task, high for design, xhigh for the judge only |
| Sonnet 5.6, Sonnet 5.5 | low, medium, high, xhigh, max | medium; 5.5 high | the same | low for light work, medium for the rest, never more |
| Fable 5.2 | low, medium, high, xhigh, max | high (Claude Code: medium) | the same | its default, and only when the owner names the model |
| Gemini 3.1 Pro preview | low, medium, high | high | `reasoning_effort` | by tier: low, medium, then high |
| Gemini 3 Flash preview | minimal, low, medium, high | high | `reasoning_effort` | the same |
| Gemini 2.5 Pro, 2.5 Flash | low, medium, high | on, no level named | `reasoning_effort` | the same |
| GPT-5 | minimal, low, medium, high | medium | `reasoning_effort` | the same (OpenAI lists this model as shut down: set `OPENAI_MODEL`) |
| Grok 3 mini, Nemotron, Llama, OpenRouter's free router, local Qwen | not verified | | nothing | nothing |

- `max` is never automatic, and only a judge gets `xhigh`. A landing's picture judge asks at T4 (high); only a release candidate's (`release: true`, no caller yet) at T5.
- Fable 5.2 is never picked by a tier, pool or chain. The third-party index puts Opus 5.6 at xhigh level with Fable's top
  score at about a tenth of the cost per task; that comparison came with the owner's brief and was not checked here.
- The task's own effort, or the studio's `studio/task-tune.json`, wins over the tier, up to Sonnet's medium.
- A Claude request never carries `temperature`, `top_p` or `top_k`: Sonnet 5.6 answers any of them with a 400, and models
  since 4.7 answer a non-default one with a 400.
- `codex`, `agy` and `grok` sessions get no effort flag. An `agy` model id already names its level (`…-high`).

Sources, read on 22 December 2026:
[Claude effort](https://platform.claude.com/docs/en/build-with-claude/effort),
[Claude Code models](https://code.claude.com/docs/en/model-config),
[Sonnet 5.6 migration](https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide),
[Gemini thinking](https://ai.google.dev/gemini-api/docs/thinking),
[Gemini's OpenAI endpoint](https://ai.google.dev/gemini-api/docs/openai),
[GPT-5](https://developers.openai.com/api/docs/models/gpt-5),
[Grok reasoning](https://docs.x.ai/docs/guides/reasoning) (it does not list Grok 3 mini).

## Measure it on your own work

The benchmark costs above are other people's. The studio's own log (`.studio/events.jsonl`) can replace them:

- `agent.task_tune`: the task, its effort, its tier and the reason. `route.attempt` has the same for a router call.
- `agent.session.end`: the task, the model, tokens in and out, and the cost when the tool reports one (`meta.costUsd`).
- `task.paused` (a failed hand-back) and the landing events: the outcome.

`npm run autonomy -- routing` joins them by task. Per task size and engine it prints, for each rung a task *started* on: how
many tasks, how many landed on the first try, and the dollars and hours per landed task. A task that fails at T2 and lands at
T3 counts whole under T2. Under 20 tasks it says "not enough"; a task without a cost row has its cost missing, never 0.
When one rung beats another on dollars and hours, it prints a proposal and changes nothing: a person changes `TIERS`.

The studio's own figures move a route only with `"routing": { "dataDriven": true }` in `studio/policy.json`; it is off by
default.
