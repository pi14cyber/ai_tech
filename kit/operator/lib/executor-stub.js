/**
 * Contract test double for the isolated voice-evaluation sandbox only.
 * Enabled explicitly by operator.stubExecutor=true in the sandbox profile.
 * It writes the same result@1 files a real executor must write; it never
 * bypasses completeTask()/validateResult@1 and is never enabled by default.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const STUB_PLANTS_MARKDOWN = [
  '# Памятка по уходу за комнатными растениями',
  'Монстера: яркий рассеянный свет и умеренный полив после просыхания верхнего слоя почвы.',
  'Суккулент: много света и редкий полив после полного просыхания субстрата.',
  'Фикус: стабильная влажность, без сквозняков и резкой смены места.',
  'Признаки перелива: жёлтые листья, мягкие стебли и плесень на поверхности почвы.',
  '',
].join('\n');

export function buildStubPlantsResult(brief) {
  return {
    protocol: 'result@1',
    task_id: String(brief?.task_id || ''),
    brief_sha256: String(brief?.brief_sha256 || ''),
    status: 'completed',
    spoken_summary: 'Памятка готова. Файл plants.md создан, содержит сведения о монстере, суккуленте и фикусе, а также признаки перелива.',
    criteria: [
      { id: 'A1', status: 'met', evidence_type: 'schema', ref: 'result.json', quote: 'result@1' },
      { id: 'A2', status: 'met', evidence_type: 'file_line', ref: 'plants.md:2-4', quote: 'Монстера' },
      { id: 'A3', status: 'met', evidence_type: 'file_line', ref: 'plants.md:5-5', quote: 'Признаки перелива' },
    ],
    artifacts: [{ path: 'plants.md' }],
    unverified: [],
  };
}

export function writeStubPlantsResult({ brief, paths }) {
  if (!brief?.task_id || !brief?.brief_sha256) throw new Error('stub executor: missing brief');
  const workspace = String(paths?.workspace || '');
  if (!workspace) throw new Error('stub executor: missing workspace');
  const plantFile = join(workspace, 'plants.md');
  mkdirSync(workspace, { recursive: true });
  writeFileSync(plantFile, STUB_PLANTS_MARKDOWN, 'utf8');
  const result = buildStubPlantsResult(brief);
  mkdirSync(dirname(paths.resultJson), { recursive: true });
  writeFileSync(paths.resultJson, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  if (paths.resultMd) {
    mkdirSync(dirname(paths.resultMd), { recursive: true });
    writeFileSync(paths.resultMd, [
      '# Памятка по уходу за комнатными растениями',
      '',
      'Файл результата: `plants.md`.',
      '',
      'Монстера, суккулент и фикус описаны по свету, поливу и влажности.',
      'Добавлен раздел «Признаки перелива».',
      '',
    ].join('\n'), 'utf8');
  }
  return { plantFile, result };
}
