#!/usr/bin/env node
// Патч dsh-telegram: /compact получает compaction из preset-контура живого агента.
//
// В Desktop compaction-basic выключен на host-плоскости и живёт внутри
// изолированного preset-контура каждого Agent. Поэтому ctx.get('compaction')
// из host-plugin tg-bus всегда null, а добавление 'compaction' в export inject
// заставляет плагин ждать несуществующий host-сервис и не загружаться.
// Официальный доступ к сервису preset-контура: ctx.get('agentPresets').serviceFor(agent, name).
// Патч сохраняет export inject без изменений; при обновлении dsh-telegram примените снова.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION_LINE = "const VERSION = '1.8.13';";
export const MARKER = 'preset-compaction-v4';
export const COMPACT_MARKER = 'preset-compaction-v1';

function indentOf(line) {
  return (String(line).match(/^\s*/) || [''])[0];
}

/**
 * Применить патч к исходнику lib/index.js dsh-telegram.
 * Идемпотентно; export inject и model-lock не меняет.
 * @returns {{changed:boolean,text:string}}
 */
function patchHostAgent(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => /^  const hostAgent = async \(sessionId\) => \{$/.test(line));
  if (start < 0) throw new Error('не найден якорь hostAgent в index.js dsh-telegram');
  let end = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i] === '  };') { end = i; break; }
  }
  if (end < 0) throw new Error('не найден конец hostAgent в index.js dsh-telegram');
  const oldBlock = lines.slice(start, end + 1).join('\n');
  if (oldBlock.includes('presets.presetForSession')) return source;
  if (!oldBlock.includes('agents.resume({ resumeSessionId: sessionId })')) {
    throw new Error('hostAgent не похож на штатный resume без preset-контура — патч не применён');
  }
  const block = [
    '  // preset-compaction-v2: холодный resume обязан собрать preset-контур Agent.',
    '  const hostAgent = async (sessionId) => {',
    '    const agents = ctx.get(\'agents\');',
    '    if (!agents) throw new Error(\'agents service is unavailable\');',
    '    const live = agents.get?.(sessionId);',
    '    if (live) return live;',
    '    if (typeof agents.resume !== \'function\') throw new Error(\'agents.resume is unavailable\');',
    '    const presets = ctx.get(\'agentPresets\');',
    '    let setup;',
    '    if (presets && typeof presets.mount === \'function\') {',
    '      setup = async (agentCtx, agent) => {',
    '        let presetId;',
    '        try { presetId = presets.presetForSession?.(agent.session) || undefined; } catch { /* default preset */ }',
    '        await presets.mount(agentCtx, presetId);',
    '      };',
    '    }',
    '    const handle = await agents.resume({ resumeSessionId: sessionId, ...(setup ? { setup } : {}) });',
    '    return handle?.agent ?? handle;',
    '  };',
  ];
  lines.splice(start, end - start + 1, ...block);
  return lines.join(eol);
}

function patchSummaryBudget(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*if \(typeof compaction\.compactNow === 'function'\) \{$/.test(line));
  if (start < 0) throw new Error('не найден якорь compactNow в index.js dsh-telegram');
  const nextAt = lines.findIndex((line, i) => i > start && line.trim() === "if (typeof compaction.compactIfNeeded === 'function') {");
  const indent = start < 0 ? '' : indentOf(lines[start]);
  if (start < 0) throw new Error('не найден якорь compactNow в index.js dsh-telegram');
  if (nextAt < 0 || lines[nextAt - 1] !== `${indent}}`) throw new Error('не найден конец ветки compactNow в index.js dsh-telegram');
  const end = nextAt - 1;
  const oldBlock = lines.slice(start, end + 1).join('\n');
  if (!oldBlock.includes('await compaction.compactNow(')) throw new Error('ветка compactNow не похожа на штатную — патч бюджета не применён');
  const block = [
    indent + 'if (typeof compaction.compactNow === \'function\') {',
    indent + '  // preset-compaction-v4: reasoning model loops at 65k/131k on a 1M+ context.',
    indent + '  // Use Kimi K3 as the summary model for this one call; restore shared config in finally.',
    indent + '  const SUMMARY_PROVIDER = "opencode-go";',
    indent + '  const SUMMARY_MODEL = "kimi-k3";',
    indent + '  const SUMMARY_MAX_TOKENS = 131072;',
    indent + '  const previousConfig = compaction.config;',
    indent + '  let raisedConfig = false;',
    indent + '  if (previousConfig && typeof previousConfig === \'object\' && Number.isFinite(Number(previousConfig.maxTokens)) && Number(previousConfig.maxTokens) > 0 && Number(previousConfig.maxTokens) < SUMMARY_MAX_TOKENS) {',
    indent + '    try {',
    indent + '      compaction.config = { ...previousConfig, summarizationProvider: SUMMARY_PROVIDER, summarizationModel: SUMMARY_MODEL, maxTokens: SUMMARY_MAX_TOKENS };',
    indent + '      raisedConfig = true;',
    indent + '      log(\'info\', \`compact: бюджет summary для \${shortId(sessionId)} временно поднят \${previousConfig.maxTokens} → \${SUMMARY_MAX_TOKENS} токенов\`);',
    indent + '    } catch (error) {',
    indent + '      log(\'warn\', \`compact: не удалось поднять бюджет summary: \${error?.message ?? error}\`);',
    indent + '    }',
    indent + '  }',
    indent + '  try {',
    indent + '    const result = await compaction.compactNow(agent, controller.signal, \`bus-compact-\${Date.now()}\`);',
    indent + '    if (!result) {',
    indent + '      log(\'warn\', \`compact: нечего безопасно сокращать для \${shortId(sessionId)} (compactNow вернул null)\`);',
    indent + '      return false;',
    indent + '    }',
    indent + '    log(\'info\', \`compact: compactNow для \${shortId(sessionId)} — заменено \${result.shadowedSeqs?.length ?? \'?\'} узлов, освобождено ~\${result.shadowedTokenCount ?? \'?\'} токенов\`);',
    indent + '    return true;',
    indent + '  } finally {',
    indent + '    if (raisedConfig) {',
    indent + '      try { compaction.config = previousConfig; } catch (error) { log(\'warn\', \`compact: не удалось вернуть бюджет summary: \${error?.message ?? error}\`); }',
    indent + '    }',
    indent + '  }',
    indent + '}',
  ];
  lines.splice(start, end - start + 1, ...block);
  return lines.join(eol);
}
export function applyCompactionPatch(text) {
  const source = String(text);
  if (source.includes(MARKER)) return { changed: false, text: source };
  let result = source;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  if (!source.includes(COMPACT_MARKER)) {
    const lines = source.split(/\r?\n/);
    const start = lines.findIndex((line) => /^\s*const compact = async \(sessionId\) => \{/.test(line));
    if (start < 0) throw new Error('не найден якорь compact() в index.js dsh-telegram');
    const indent = indentOf(lines[start]);
    let end = -1;
    for (let i = start + 1; i < lines.length; i += 1) {
      if (lines[i] === `${indent}};`) { end = i; break; }
    }
    if (end < 0) throw new Error('не найден конец compact() в index.js dsh-telegram');
    const oldBlock = lines.slice(start, end + 1).join('\n');
    if (!/ctx\.get\('compaction'\)/.test(oldBlock) || !/compactNow\(agent, controller\.signal/.test(oldBlock)) {
      throw new Error('compact() не похож на штатную версию 1.8.9 — патч не применён');
    }
    const block = [
      `${indent}// ${MARKER}: compaction принадлежит изолированному preset-контуру Agent.`,
      `${indent}// Host-плоскость Desktop не публикует compaction; serviceFor читает`,
      `${indent}// реализацию именно того preset revision, который привязан к agent.ctx.`,
      `${indent}const resolveCompaction = (agent) => {`,
      `${indent}  const presets = ctx.get('agentPresets');`,
      `${indent}  let service = null;`,
      `${indent}  try {`,
      `${indent}    service = presets?.serviceFor?.(agent, 'compaction') || null;`,
      `${indent}  } catch (error) {`,
      `${indent}    log('warn', \`compact: не удалось прочитать compaction из preset-контура: \${error?.message ?? error}\`);`,
      `${indent}  }`,
      `${indent}  // Совместимость с обычной (не preset) композицией, где сервис есть на host.`,
      `${indent}  return service || ctx.get('compaction') || null;`,
      `${indent}};`,
      `${indent}`,
      `${indent}const compact = async (sessionId) => {`,
      `${indent}  let agent;`,
      `${indent}  try {`,
      `${indent}    agent = await hostAgent(sessionId);`,
      `${indent}  } catch (error) {`,
      `${indent}    log('warn', \`compact: агент недоступен: \${error?.message ?? error}\`);`,
      `${indent}    return false;`,
      `${indent}  }`,
      `${indent}  if (!agent) {`,
      `${indent}    log('warn', 'compact: живой агент сессии не найден');`,
      `${indent}    return false;`,
      `${indent}  }`,
      `${indent}  const compaction = resolveCompaction(agent);`,
      `${indent}  if (!compaction) {`,
      `${indent}    log('warn', 'compact: сервис компакции недоступен');`,
      `${indent}    return false;`,
      `${indent}  }`,
      `${indent}  const controller = new AbortController();`,
      `${indent}  try {`,
      `${indent}    // Реальные входы CompactionEngine: compactNow(agent, signal, sourceCommandId)`,
      `${indent}    // и compactIfNeeded(agent, trigger, signal) — принимают АГЕНТА, не сессию.`,
      `${indent}    if (typeof compaction.compactNow === 'function') {`,
      `${indent}      const result = await compaction.compactNow(agent, controller.signal, \`bus-compact-\${Date.now()}\`);`,
      `${indent}      if (!result) {`,
      `${indent}        log('warn', \`compact: нечего безопасно сокращать для \${shortId(sessionId)} (compactNow вернул null)\`);`,
      `${indent}        return false;`,
      `${indent}      }`,
      `${indent}      log('info', \`compact: compactNow для \${shortId(sessionId)} — заменено \${result.shadowedSeqs?.length ?? '?'} узлов, освобождено ~\${result.shadowedTokenCount ?? '?'} токенов\`);`,
      `${indent}      return true;`,
      `${indent}    }`,
      `${indent}    if (typeof compaction.compactIfNeeded === 'function') {`,
      `${indent}      const result = await compaction.compactIfNeeded(agent, 'pressure', controller.signal);`,
      `${indent}      log('info', \`compact: compactIfNeeded для \${shortId(sessionId)}\`);`,
      `${indent}      return result != null;`,
      `${indent}    }`,
      `${indent}    log('warn', 'compact: у сервиса нет compactNow/compactIfNeeded');`,
      `${indent}    return false;`,
      `${indent}  } catch (error) {`,
      `${indent}    const code = error?.name === 'ManualCompactionError' ? \` [\${error.code}]\` : '';`,
      `${indent}    log('warn', \`compact failed\${code}: \${error?.message ?? String(error)}\`);`,
      `${indent}    return false;`,
      `${indent}  }`,
      `${indent}};`,
    ];
    lines.splice(start, end - start + 1, ...block);
    result = lines.join(eol);
  }
  const versionRe = /^const VERSION = '([^']+)';$/m;
  const version = result.match(versionRe);
  if (!version) throw new Error('не найдена строка VERSION в index.js dsh-telegram');
  const parts = String(version[1]).split('.').map(Number);
  if (!(parts[0] > 1 || (parts[0] === 1 && (parts[1] > 8 || (parts[1] === 8 && parts[2] >= 13))))) {
    result = result.replace(versionRe, VERSION_LINE);
  }
  result = patchHostAgent(result);
  result = patchSummaryBudget(result);
  return { changed: true, text: result };
}

export function isCompactionPatched(text) {
  return String(text).includes(MARKER);
}

export function defaultTargets() {
  const home = os.homedir();
  return [
    path.join(home, '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-telegram', 'lib', 'index.js'),
    path.join(home, 'Documents', 'deepseek-harness', 'default-workspace', 'tg-bus', 'index.js'),
  ];
}

function main(argv) {
  const apply = argv.includes('--apply');
  const check = argv.includes('--check');
  const paths = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--path' && argv[i + 1]) { paths.push(argv[i + 1]); i += 1; }
  }
  const targets = paths.length ? paths : defaultTargets();
  let bad = 0;
  for (const file of targets) {
    if (!fs.existsSync(file)) { console.log(`нет файла: ${file}`); bad += 1; continue; }
    const before = fs.readFileSync(file, 'utf8');
    if (isCompactionPatched(before)) { console.log(`уже пропатчен: ${file}`); continue; }
    if (!apply) { console.log(`НЕ пропатчен: ${file}`); bad += 1; continue; }
    try {
      const result = applyCompactionPatch(before);
      if (result.changed) {
        const backup = file + '.bak-tg-bus-compaction';
        if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
        fs.writeFileSync(file, result.text, 'utf8');
        console.log(`пропатчен: ${file} (резервная копия ${backup})`);
      }
    } catch (error) {
      console.log(`ОШИБКА ${file}: ${error.message}`); bad += 1;
    }
  }
  if (check) console.log(bad ? `проверка: не пропатчено или недоступно — ${bad}` : 'проверка: все цели пропатчены');
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
