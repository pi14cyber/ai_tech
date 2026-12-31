import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig, resolveModelSampling } from '../lib/core.js';

test('per-model sampling presets resolve, clamp and leave baseline untouched', () => {
  assert.deepEqual(resolveModelSampling(resolveConfig({}), 'gemma-4-12b-it-qat-ud-q4-k-xl'), {
    temperature: 0.1, frequencyPenalty: 0.6, presencePenalty: 0.4, repeatPenalty: 0, topP: 0, topK: 0, minP: -1, maxTokens: 0, seed: -1,
  });
  const cfg = resolveConfig({ operator: { modelPresets: { alpha: {
    temperature: 0.35, frequencyPenalty: 0.8, presencePenalty: 1.1, repeatPenalty: 1.08, topP: 0.9, topK: 20, minP: 0, maxTokens: 2048, seed: 42,
  }, beta: { temperature: 9, presencePenalty: -9 } } } });
  assert.deepEqual(resolveModelSampling(cfg, 'alpha'), {
    temperature: 0.35, frequencyPenalty: 0.8, presencePenalty: 1.1, repeatPenalty: 1.08, topP: 0.9, topK: 20, minP: 0, maxTokens: 2048, seed: 42,
  });
  assert.deepEqual(resolveModelSampling(cfg, 'beta'), {
    temperature: 2, frequencyPenalty: 0.6, presencePenalty: -2, repeatPenalty: 0, topP: 0, topK: 0, minP: -1, maxTokens: 0, seed: -1,
  });
  assert.equal(resolveModelSampling(cfg, 'unknown').temperature, 0.1);
});
