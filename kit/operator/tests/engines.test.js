import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { resolveConfig } from '../lib/core.js';
import {
  buildPiperArgv,
  buildGigaamServerArgv,
  buildWhisperArgv,
  decodeBase64Audio,
  extensionForMime,
  synthesizeSpeech,
  transcribeAudio,
} from '../lib/engines.js';

test('whisper and piper argv builders honor configured wrappers and paths', () => {
  const cfg = resolveConfig({
    voice: {
      stt: { command: 'node', wrapper: 'wrap-whisper.js', modelPath: 'model.bin', language: 'ru' },
      tts: { command: 'node', wrapper: 'wrap-piper.js', modelPath: 'voice.onnx', lengthScale: 1.1 },
    },
  });
  const whisper = buildWhisperArgv(cfg, 'in.webm', 'outbase', 'ru');
  assert.deepEqual(whisper.slice(0, 3), ['node', 'wrap-whisper.js', '--model']);
  assert.equal(whisper.includes('--output-txt'), true);
  assert.equal(whisper.includes('--no-prints'), true);
  assert.equal(whisper.includes('--vad'), true);
  assert.equal(whisper.includes('--vad-model'), true);
  assert.equal(whisper[whisper.indexOf('--vad-threshold') + 1], '0.5');
  assert.equal(whisper[whisper.indexOf('--vad-min-speech-duration-ms') + 1], '150');
  assert.equal(whisper[whisper.indexOf('--vad-min-silence-duration-ms') + 1], '300');
  assert.equal(whisper.includes('-sns'), true);
  assert.equal(whisper.includes('-mc'), false);
  assert.equal(whisper.includes('-nth'), false);
  assert.equal(whisper.includes('-lpt'), false);
  const piper = buildPiperArgv(cfg, 'out.wav', 'Привет');
  assert.deepEqual(piper.slice(0, 3), ['node', 'wrap-piper.js', '--model']);
  assert.equal(piper[piper.length - 1], 'Привет');
});

test('audio helpers decode base64 and pick file extensions', () => {
  const bytes = decodeBase64Audio('data:audio/wav;base64,' + Buffer.from('abc').toString('base64'));
  assert.equal(bytes.toString('utf8'), 'abc');
  assert.equal(extensionForMime('audio/webm;codecs=opus'), '.webm');
  assert.equal(extensionForMime('audio/wav'), '.wav');
});

test('transcribeAudio runs the configured runner and reads its transcript file', async () => {
  const cfg = resolveConfig({ voice: { stt: { engine: 'whisper' } } });
  let seenArgv = null;
  const result = await transcribeAudio({
    config: cfg,
    audioData: Buffer.from('fake-audio').toString('base64'),
    mime: 'audio/webm',
    language: 'ru',
  }, {
    runner: async (argv) => {
      seenArgv = argv;
      const outBase = argv[argv.indexOf('--output-file') + 1];
      await mkdir(dirname(outBase), { recursive: true });
      await writeFile(`${outBase}.txt`, '  тестовый транскрипт  ', 'utf8');
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.text, 'тестовый транскрипт');
  assert.equal(seenArgv.includes('--language'), true);
});

test('transcribeAudio filters whisper subtitle-credit hallucinations and empty noise output', async () => {
  const cfg = resolveConfig({ voice: { stt: { engine: 'whisper' } } });
  const withText = (text) => async (argv) => {
    const outBase = argv[argv.indexOf('--output-file') + 1];
    await mkdir(dirname(outBase), { recursive: true });
    await writeFile(`${outBase}.txt`, text, 'utf8');
    return { code: 0, stdout: '', stderr: '' };
  };
  const junk = await transcribeAudio({ config: cfg, audioData: Buffer.from('x').toString('base64') }, {
    runner: withText('Субтитры создавал DimaTorzok'),
  });
  assert.equal(junk.ok, true);
  assert.equal(junk.text, '');
  assert.equal(junk.filtered, 'whisper_junk');
  const credits = await transcribeAudio({ config: cfg, audioData: Buffer.from('x').toString('base64') }, {
    runner: withText('Редактор субтитров А.Семкин Корректор А.Егорова'),
  });
  assert.equal(credits.text, '');
  assert.equal(credits.filtered, 'whisper_junk');
  const empty = await transcribeAudio({ config: cfg, audioData: Buffer.from('x').toString('base64') }, {
    runner: withText('   '),
  });
  assert.equal(empty.ok, true);
  assert.equal(empty.text, '');
  assert.equal(empty.filtered, 'empty');
});

test('transcribeAudio returns explicit failure when runner fails', async () => {
  const cfg = resolveConfig({ voice: { stt: { engine: 'whisper' } } });
  const result = await transcribeAudio({ config: cfg, audioData: Buffer.from('x').toString('base64') }, {
    runner: async () => ({ code: 2, stdout: '', stderr: 'boom' }),
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /boom/);
});

test('gigaam is the default stt engine and builds the local server argv', () => {
  const cfg = resolveConfig();
  assert.equal(cfg.voice.stt.engine, 'gigaam');
  const argv = buildGigaamServerArgv(cfg);
  assert.equal(argv[0], 'F:\\Tools\\gigaam-venv\\Scripts\\python.exe');
  assert.match(argv[1], /gigaam-server\.py$/);
  assert.equal(argv[argv.indexOf('--port') + 1], '18084');
  assert.equal(argv[argv.indexOf('--model') + 1], 'gigaam-v4-e2e-rnnt');
  assert.equal(argv[argv.indexOf('--quantization') + 1], 'int8');
});

test('transcribeAudio uses the resident GigaAM HTTP server and filters junk', async () => {
  const cfg = resolveConfig();
  let ensured = false;
  let fetchArgs = null;
  const result = await transcribeAudio({
    config: cfg,
    audioData: Buffer.from('RIFFfakewav').toString('base64'),
    mime: 'audio/wav',
    language: 'ru',
  }, {
    ensureGigaam: async () => { ensured = true; },
    fetch: async (url, init) => {
      fetchArgs = { url, init };
      return { ok: true, status: 200, json: async () => ({ ok: true, text: '  Привет, как слышно?  ', engine: 'gigaam' }) };
    },
  });
  assert.equal(ensured, true);
  assert.match(fetchArgs.url, /18084\/transcribe$/);
  assert.equal(fetchArgs.init.method, 'POST');
  assert.equal(fetchArgs.init.body.toString(), 'RIFFfakewav');
  assert.equal(result.ok, true);
  assert.equal(result.engine, 'gigaam');
  assert.equal(result.text, 'Привет, как слышно?');
  const junk = await transcribeAudio({ config: cfg, audioData: Buffer.from('x').toString('base64') }, {
    ensureGigaam: async () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, text: 'Редактор субтитров А.Семкин' }) }),
  });
  assert.equal(junk.text, '');
  assert.equal(junk.filtered, 'whisper_junk');
});

test('synthesizeSpeech returns base64 WAV from piper runner', async () => {
  const cfg = resolveConfig();
  const fakeWav = Buffer.alloc(100, 1);
  const result = await synthesizeSpeech({ config: cfg, text: 'Проверка **синтеза** на 2%' }, {
    runner: async (argv) => {
      assert.equal(argv[argv.length - 1].includes('**'), false);
      assert.match(argv[argv.length - 1], /два процентов/);
      const out = argv[argv.indexOf('--output_file') + 1];
      await writeFile(out, fakeWav);
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.mime, 'audio/wav');
  assert.deepEqual(Buffer.from(result.audioBase64, 'base64'), fakeWav);
});
