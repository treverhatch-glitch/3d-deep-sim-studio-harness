#!/usr/bin/env node
/**
 * qa/verify-model-routing.mjs — which model a task gets (harness/model-pools.mjs), which program runs a model
 * (harness/model-tool.mjs) and how each program is started (harness/tool-adapters.mjs). No session, no network.
 *   node qa/verify-model-routing.mjs
 */
import assert from 'node:assert/strict';
import { DEFAULT_MODELS, pickPool, poolState } from '../harness/model-pools.mjs';
import { toolForModel, toolMismatch } from '../harness/model-tool.mjs';
import { toolCommand } from '../harness/tool-adapters.mjs';

let failed = 0;
let n = 0;
const ok = (name, fn) => {
  n += 1;
  try { fn(); console.log(`PASS ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}: ${e.message}`); }
};
const cfg = DEFAULT_MODELS;
const pick = (ctx, over = {}) => pickPool(ctx, { cfg, state: poolState(cfg, over) });

ok('ROUTE-SIZE: small and normal work goes to Sonnet, hard work and a chain-breaker to Opus', () => {
  assert.equal(pick({ size: 'small' }).pool, 'claude-sonnet');
  assert.equal(pick({ size: 'normal' }).pool, 'claude-sonnet');
  assert.equal(pick({ size: 'hard' }).pool, 'claude-opus');
  assert.equal(pick({ size: 'small', chainBreaker: true }).pool, 'claude-opus');
});
ok('ROUTE-RED: after a red round the task is not given to the same model again', () => {
  assert.equal(pick({ size: 'small', failed: 2, lastFailedPool: 'claude-sonnet' }).pool, 'claude-opus');
});
ok('ROUTE-OUT: a pool out of quota is skipped with the reason', () => {
  const r = pick({ size: 'small' }, { marks: (k) => (/sonnet/.test(k) ? '2099-01-01T00:00:00Z' : null) });
  assert.equal(r.pool, 'claude-opus');
  assert.match(JSON.stringify(r.skipped), /claude-sonnet/);
});
ok('ROUTE-TOOL: a model id names its program', () => {
  const tool = (m) => toolForModel(m, { env: {}, models: cfg }).tool;
  assert.deepEqual(['claude-opus-5-6', 'gpt-6', 'google/gemini-3-flash-preview', 'gemini-3-flash', 'mystery-1'].map(tool), ['claude', 'codex', 'vertex', 'vertex', null]);
});
ok('ROUTE-MISMATCH: a program is refused a model it cannot run, by name', () => {
  assert.match(toolMismatch({ tool: 'claude', model: 'gpt-6', env: {}, models: cfg }), /gpt-6 runs on the codex tool, not claude/);
  assert.equal(toolMismatch({ tool: 'claude', model: 'claude-sonnet-5-6', env: {}, models: cfg }), '');
});
ok('ADAPTER-START: the prompt goes to claude and codex on stdin, to cursor and grok as one argument', () => {
  for (const t of ['claude', 'codex']) {
    const c = toolCommand(t, { model: 'm', prompt: 'the "prompt"', role: 'builder' });
    assert.equal(c.argv[0], t);
    assert.equal(c.stdin, 'the "prompt"');
    assert.ok(!c.argv.includes('the "prompt"'));
  }
  for (const t of ['cursor', 'grok']) { const c = toolCommand(t, { model: 'm', prompt: 'P' }); assert.equal(c.argv[c.promptAt], 'P'); }
});
ok('ADAPTER-GONE: a program the harness no longer starts has no command', () => {
  for (const t of ['agy', 'aider', 'nim', 'vertex', 'nonsense']) assert.equal(toolCommand(t, { model: 'm', prompt: 'P' }), null);
});
console.log(`MODEL-ROUTING verify summary: ${n - failed}/${n} PASS${failed ? `, ${failed} FAIL` : ''}`);
process.exit(failed ? 1 : 0);
