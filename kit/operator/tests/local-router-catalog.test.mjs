import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PY = process.env.AI_TECH_PYTHON || 'python';
const MODULE_DIR = path.join(ROOT, 'kit', 'operator', 'tools', 'local-router');

function python(source) {
  const r = spawnSync(PY, ['-X', 'utf8', '-'], {
    input: source, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, PYTHONPATH: MODULE_DIR, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return r.stdout.trim();
}

test('local catalog discovers primary weights, groups shards and excludes auxiliary files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tech-catalog-'));
    const store = path.join(root, 'models');
    const runtime = path.join(root, 'custom-llama-server.exe');
    fs.writeFileSync(runtime, 'runtime-placeholder');
  const write = (rel, bytes) => {
    const full = path.join(store, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.alloc(bytes));
    return full;
  };
  try {
    const tunedPath = write('Alpha-Model-Q4_K_M.gguf', 1000);
    write('Beta-00001-of-00002.gguf', 600);
    write('Beta-00002-of-00002.gguf', 400);
    write('Broken-00001-of-00002.gguf', 900);
    write('mmproj-Beta-BF16.gguf', 100);
    write('Beta-ngram-Q8_0.gguf', 100);
    write('Beta-DFlash-Q8_0.gguf', 100);
    write('Gemma-MTP-Q4_0.gguf', 100);
    write('LiLiCorr-draft.gguf', 100);
    write('tiny.gguf', 10);
    write(path.join('gigaam', 'stt.gguf'), 800);
    const source = `
import json, sys
from catalog_registry import build_catalog
root, tuned, runtime = ${JSON.stringify(store)}, ${JSON.stringify(tunedPath)}, ${JSON.stringify(runtime)}
base = [{"alias": "tuned-alpha", "model": tuned, "ctx": 4096, "port": 8100, "peak_mb": 1000}]
recipes = [{"alias": "special-beta", "model": ${JSON.stringify(path.join(store, 'special-missing.gguf'))}, "ctx": 4096, "port": 8110, "peak_mb": 500}]
profiles, invalid = build_catalog(base, recipes, roots=(root,), special_exe=runtime, auto_port=8120, min_bytes=50)
print(json.dumps({"profiles": profiles, "invalid": invalid}, ensure_ascii=False))
`;
    const result = JSON.parse(python(source));
    const names = result.profiles.map((p) => p.alias).sort();
    assert.deepEqual(names, ['beta', 'tuned-alpha'], `only complete primary weights; tuned file not duplicated: ${JSON.stringify(result)}`);
    const beta = result.profiles.find((p) => p.alias === 'beta');
    assert.equal(beta.sizeBytes, 1000, 'shard sizes are summed');
    assert.equal(beta.source, 'discovered');
    assert.equal(beta.port, 8120);
    assert.equal(beta.exe, runtime);
    assert.equal(result.profiles.find((p) => p.alias === 'tuned-alpha').source, 'tuned');
    assert.deepEqual(result.invalid.map((x) => [x.alias, x.reason]), [['special-beta', 'model_missing']]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installed catalog includes the special Qwen3.5 MTP recipe and all detected primary models', () => {
  const source = `
import importlib.util, json, sys
sys.path.insert(0, ${JSON.stringify(MODULE_DIR)})
spec = importlib.util.spec_from_file_location('model_router', ${JSON.stringify(path.join(MODULE_DIR, 'model-router.py'))})
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
profiles = m.profiles()
print(json.dumps({"profiles": profiles, "invalid": m._CATALOG_CACHE["invalid"]}, ensure_ascii=False))
`;
  const result = JSON.parse(python(source));
  const aliases = result.profiles.map((p) => p.alias);
  assert.equal(new Set(aliases).size, aliases.length, 'aliases are unique');
  assert.ok(result.profiles.length >= 35, 'tuned profiles plus installed nonstandard models');
  const qwen35 = result.profiles.find((p) => p.alias === 'qwen35-mtp');
  assert.ok(qwen35, 'the best measured voice candidate is present');
  assert.match(qwen35.exe, /llama-pr32767-build-cuda-ninja/);
  assert.ok(qwen35.args.includes('--spec-type'));
  assert.ok(fs.existsSync(qwen35.model));
  assert.ok(aliases.includes('gigachat4-37b-mtp3'));
  assert.ok(aliases.includes('inkling-2-mini-gsq-rco-q2-k-xl'));
  assert.ok(aliases.includes('qwen36-35b-mtp'));
  for (const profile of result.profiles) {
    assert.ok(fs.existsSync(profile.model), `${profile.alias}: model exists`);
    assert.ok(Number.isFinite(profile.peak_mb) && profile.peak_mb > 0, `${profile.alias}: peak budget`);
    assert.ok(!/mmproj|dflash|ngram|lilicorr|gemma-mtp/i.test(profile.alias), `${profile.alias}: auxiliary file leaked`);
  }
});

test('selecting another model evicts the idle previous model before loading the next one', () => {
  const source = fs.readFileSync(path.join(MODULE_DIR, 'model-router.py'), 'utf8');
  const ensure = source.slice(source.indexOf('def ensure('), source.indexOf('def ram_guard('));
  const evict = ensure.indexOf('unload_others(alias, min_idle=0)');
  const fit = ensure.indexOf('if not fits(need, free_v, free_r, allow_spill)');
  assert.ok(evict > 0 && fit > evict, 'idle previous models are evicted before the memory check');
  assert.match(ensure, /busy_others = \[other for other in OWNED if other != alias and ACTIVE\.get\(other\)\]/);
  assert.match(ensure, /if busy_others:/);
  assert.match(ensure, /return None, msg/, 'an active previous request is never killed');
  assert.doesNotMatch(ensure, /if allow_spill:\s*\n\s*# большая модель/, 'eviction no longer depends on allow_spill');
});

test('failed model start reports backend reason, clears live status and restores previous model', () => {
  const source = fs.readFileSync(path.join(MODULE_DIR, 'model-router.py'), 'utf8');
  assert.match(source, /def backend_error_tail\(/);
  assert.match(source, /завершился при запуске \(код \{code\}\)/);
  assert.match(source, /log\("start_failed".*exitCode=code/);
  assert.match(source, /log\("start_timeout".*timeoutSec=timeout_sec/);
  assert.match(source, /LOADING\.pop\(alias, None\)/, 'unloaded model is not reported as ready');
  const handler = source.slice(source.indexOf('port, err = ensure(alias)'), source.indexOf('ACTIVE[alias] = ACTIVE.get(alias, 0) + 1'));
  assert.match(handler, /fallback = PREVIOUS\.get\(alias\)/);
  assert.match(handler, /restored, restore_error = ensure\(fallback\)/);
  assert.match(handler, /Предыдущая модель \{fallback\} восстановлена/);
  assert.match(handler, /"type": "model_load_error"/);
});

test('router cancels an active upstream stream and notices client disconnect early', () => {
  const source = fs.readFileSync(path.join(MODULE_DIR, 'model-router.py'), 'utf8');
  assert.match(source, /STREAMS: dict\[str, object\]/);
  const cancel = source.slice(source.indexOf('if path == "/cancel":'), source.indexOf('if path not in ("/v1/chat/completions"'));
  assert.match(cancel, /live = STREAMS\.get\(alias\)/);
  assert.match(cancel, /live\.close\(\)/);
  assert.match(cancel, /log\("cancel_stream", alias=alias\)/);
  const proxy = source.slice(source.indexOf('STREAMS[alias] = resp'), source.indexOf('def main()'));
  assert.match(proxy, /reader = getattr\(resp, "read1", resp\.read\)/);
  assert.match(proxy, /chunk = reader\(1024\)/);
  assert.match(proxy, /log\("stream_closed", alias=alias/);
  assert.match(proxy, /STREAMS\.pop\(alias, None\)/);
});
