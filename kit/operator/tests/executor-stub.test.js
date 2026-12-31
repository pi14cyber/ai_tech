import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBrief, normalizeOptions, resolveConfig, validateResult } from '../lib/core.js';
import { STUB_PLANTS_MARKDOWN, writeStubPlantsResult } from '../lib/executor-stub.js';

test('sandbox executor stub writes contract-valid result@1 and is disabled in production defaults', () => {
  assert.equal(resolveConfig({}).operator.stubExecutor, false);
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-vo-stub-'));
  try {
    const built = buildBrief({
      taskId: 'vo-stub-plants',
      ownerRequest: 'Создай plants.md: монстера, суккулент, фикус; свет, полив, влажность; признаки перелива.',
      options: normalizeOptions({ controlMode: 'deterministic' }),
      executor: { sessionId: 'sandbox', provider: 'router-local', model: 'gemma-4-12b-it-qat-ud-q4-k-xl' },
      workspace,
    });
    const paths = {
      workspace,
      resultJson: join(workspace, 'vo-stub-plants.result.json'),
      resultMd: join(workspace, 'vo-stub-plants.result.md'),
    };
    const { plantFile } = writeStubPlantsResult({ brief: built.brief, paths });
    assert.equal(readFileSync(plantFile, 'utf8'), STUB_PLANTS_MARKDOWN);
    const result = JSON.parse(readFileSync(paths.resultJson, 'utf8'));
    const validation = validateResult({ brief: built.brief, result, workspace });
    assert.equal(validation.ok, true, validation.issues.join('; '));
    assert.equal(validation.canClose, true, validation.issues.join('; '));
    assert.equal(validation.criteria.every((criterion) => criterion.status === 'met'), true);
    assert.equal(validation.artifacts[0].path, 'plants.md');
    assert.equal(validation.artifacts[0].sha256.length, 64);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
