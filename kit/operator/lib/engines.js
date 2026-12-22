/**
 * Local speech engines over child_process: whisper.cpp wrapper for STT and
 * piper wrapper for TTS. Pure argv builders and injectable process runner
 * keep the module testable without real audio binaries.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_LIB_DIR = dirname(fileURLToPath(import.meta.url));
import { cleanSpeechText } from './core.js';

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const JUNK_TRANSCRIPT = /(?:субтитры|редактор\s+субтитров|корректор|продолжение\s+следует|спасибо\s+за\s+просмотр|dimatorzok|диматоржок|семкин|егорова|подписывайтесь)/i;

let gigaamProc = null;
let gigaamStarting = null;
let gigaamStderr = '';
let gigaamExitHookInstalled = false;

export function gigaamConfig(config) {
  const stt = config?.voice?.stt || {};
  const g = stt.gigaam || {};
  return {
    host: String(g.host || '127.0.0.1'),
    port: Number(g.port) || 18084,
    command: String(g.command || 'F:\\Tools\\gigaam-venv\\Scripts\\python.exe'),
    script: String(g.script || join(PLUGIN_LIB_DIR, 'gigaam-server.py')),
    model: String(g.model || 'gigaam-v4-e2e-rnnt'),
    quantization: String(g.quantization || 'int8'),
    startupTimeoutMs: Number(g.startupTimeoutMs) || 120000,
    timeoutMs: Number(g.timeoutMs) || Number(stt.timeoutMs) || 120000,
  };
}

export function buildGigaamServerArgv(config) {
  const g = gigaamConfig(config);
  return [g.command, g.script, '--host', g.host, '--port', String(g.port),
    '--model', g.model, '--quantization', g.quantization];
}

export async function checkGigaamHealth(config) {
  const g = gigaamConfig(config);
  try {
    const response = await fetch(`http://${g.host}:${g.port}/health`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    const body = await response.json().catch(() => ({}));
    // GigaAM отвечает ok уже во время инициализации; loaded=true означает,
    // что веса приняты и сервер действительно готов распознавать.
    return !!(body && body.ok && body.loaded !== false);
  } catch {
    return false;
  }
}

export function stopGigaamServer() {
  try {
    if (gigaamProc && !gigaamProc.killed) gigaamProc.kill();
  } catch { /* ignore */ }
  gigaamProc = null;
  gigaamStarting = null;
}

export async function ensureGigaamServer(config) {
  const g = gigaamConfig(config);
  if (await checkGigaamHealth(config)) return g;
  if (gigaamStarting) return gigaamStarting;
  gigaamStarting = (async () => {
    if (await checkGigaamHealth(config)) return g;
    const argv = buildGigaamServerArgv(config);
    if (!existsSync(argv[1])) throw new Error('GigaAM сервер не найден: ' + argv[1]);
    const child = spawn(argv[0], argv.slice(1), {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    gigaamProc = child;
    gigaamStderr = '';
    child.stderr?.on('data', (chunk) => { gigaamStderr = (gigaamStderr + chunk.toString('utf8')).slice(-4000); });
    child.stdout?.on('data', () => {});
    child.on('error', () => { if (gigaamProc === child) gigaamProc = null; });
    child.on('exit', () => { if (gigaamProc === child) gigaamProc = null; });
    if (!gigaamExitHookInstalled) {
      gigaamExitHookInstalled = true;
      process.once('exit', () => { try { if (gigaamProc && !gigaamProc.killed) gigaamProc.kill(); } catch { /* ignore */ } });
    }
    const deadline = Date.now() + g.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error('GigaAM сервер завершился при запуске: ' + gigaamStderr.trim().slice(-500));
      }
      try {
        if (await checkGigaamHealth(config)) return g;
      } catch { /* not ready yet */ }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
    stopGigaamServer();
    throw new Error(`GigaAM сервер не поднялся за ${Math.round(g.startupTimeoutMs / 1000)} с: ${gigaamStderr.trim().slice(-500)}`);
  })().finally(() => { gigaamStarting = null; });
  return gigaamStarting;
}

export function decodeBase64Audio(audioData) {
  const raw = String(audioData ?? '').replace(/^data:[^;]+;base64,/, '');
  if (!raw) throw new Error('пустые аудиоданные');
  const bytes = Buffer.from(raw, 'base64');
  if (!bytes.length) throw new Error('не удалось декодировать base64 аудио');
  if (bytes.length > MAX_AUDIO_BYTES) throw new Error('аудио слишком большое');
  return bytes;
}

export function extensionForMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('wav')) return '.wav';
  if (m.includes('webm')) return '.webm';
  if (m.includes('mp4') || m.includes('m4a')) return '.m4a';
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3';
  if (m.includes('ogg') || m.includes('opus')) return '.ogg';
  return '.webm';
}

export function buildWhisperArgv(config, inputPath, outputBase, language) {
  const stt = config.voice?.stt || {};
  const baseArgs = [
    '--model', String(stt.modelPath || ''),
    '--file', inputPath,
    '--output-txt',
    '--output-file', outputBase,
    '--no-prints',
    // Hot-test decoder flags (голос-чат.py transcribe()): -sns plus Silero VAD
    // below. Subtitle/credit hallucinations are still rejected by the text
    // filter as the last line of defence.
    '-sns',
  ];
  const tag = String(stt.language || language || config.voice?.language || 'ru');
  if (tag && tag !== 'auto') baseArgs.push('--language', tag);
  const vadEnabled = stt.vad !== false;
  if (vadEnabled) {
    const vadModel = String(stt.vadModelPath || 'F:\\Tools\\whisper.cpp\\ggml-silero-v6.2.0.bin');
    baseArgs.push(
      '--vad',
      '--vad-model', vadModel,
      '--vad-threshold', String(stt.vadThreshold ?? 0.5),
      '--vad-min-speech-duration-ms', String(stt.vadMinSpeechDurationMs ?? 150),
      '--vad-min-silence-duration-ms', String(stt.vadMinSilenceDurationMs ?? 300),
    );
  }
  if (stt.wrapper) return [stt.command, stt.wrapper, ...baseArgs];
  return [stt.command, ...baseArgs];
}

export function buildPiperArgv(config, outputPath, text) {
  const tts = config.voice?.tts || {};
  const lengthScale = Math.max(0.5, Math.min(1.5, Number(tts.lengthScale) || 1));
  const baseArgs = [
    '--model', String(tts.modelPath || ''),
    '--output_file', outputPath,
    '--length_scale', lengthScale.toFixed(3),
  ];
  if (tts.wrapper) return [tts.command, tts.wrapper, ...baseArgs, text];
  return [tts.command, ...baseArgs, text];
}

export function defaultRunner(argv, { timeoutMs = 120000, stdin = '' } = {}) {
  return new Promise((resolve, reject) => {
    if (!argv?.[0]) {
      reject(new Error('не задана команда запуска'));
      return;
    }
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* already exited */ }
      reject(new Error(`команда не завершилась за ${Math.round(timeoutMs / 1000)} с`));
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    try {
      if (stdin) child.stdin?.end(stdin);
      else child.stdin?.end();
    } catch { /* ignore */ }
  });
}

async function transcribeGigaamAudio({ config, audioData, mime = 'audio/webm', language = '' }, deps = {}) {
  const bytes = decodeBase64Audio(audioData);
  const g = gigaamConfig(config);
  try {
    const ensure = deps.ensureGigaam || ensureGigaamServer;
    await ensure(config);
    const fetchImpl = deps.fetch || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new Error('fetch недоступен для GigaAM');
    const response = await fetchImpl(`http://${g.host}:${g.port}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': String(mime || 'audio/wav') },
      body: bytes,
      signal: AbortSignal.timeout(Number(g.timeoutMs) || 120000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body?.ok === false) {
      throw new Error(body?.error || `GigaAM HTTP ${response.status}`);
    }
    let text = String(body?.text || '').replace(/\r\n/g, '\n').trim();
    if (!text) return { ok: true, text: '', engine: 'gigaam', filtered: 'empty' };
    if (JUNK_TRANSCRIPT.test(text)) {
      return { ok: true, text: '', engine: 'gigaam', filtered: 'whisper_junk' };
    }
    if (!/[а-яё]/i.test(text)) {
      return { ok: true, text: '', engine: 'gigaam', filtered: 'no_russian_letters' };
    }
    return { ok: true, text, engine: 'gigaam' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), text: '' };
  }
}

export async function transcribeAudio(args = {}, deps = {}) {
  const engine = String(args?.config?.voice?.stt?.engine || 'whisper').toLowerCase();
  if (engine === 'gigaam') return transcribeGigaamAudio(args, deps);
  return transcribeWhisperAudio(args, deps);
}

async function transcribeWhisperAudio({ config, audioData, mime = 'audio/webm', language = '' }, deps = {}) {
  const runner = deps.runner || defaultRunner;
  const bytes = decodeBase64Audio(audioData);
  const dir = await mkdtemp(join(tmpdir(), 'dsh-voice-operator-stt-'));
  try {
    const inputPath = join(dir, `input${extensionForMime(mime)}`);
    const outputBase = join(dir, 'transcript');
    await writeFile(inputPath, bytes);
    const argv = buildWhisperArgv(config, inputPath, outputBase, language);
    const result = await runner(argv, { timeoutMs: Number(config.voice?.stt?.timeoutMs) || 120000 });
    if (result.code !== 0) {
      throw new Error(`whisper завершился с кодом ${result.code}: ${String(result.stderr || result.stdout || '').trim().slice(0, 500)}`);
    }
    let text = '';
    try {
      text = await readFile(`${outputBase}.txt`, 'utf8');
    } catch {
      text = String(result.stdout || '');
    }
    text = text.replace(/\r\n/g, '\n').trim();
    if (!text) return { ok: true, text: '', engine: 'whisper', filtered: 'empty' };
    // Whisper often hallucinates subtitles/credits on silence or noise; apply the same
    // junk filter as the voice-stand test (голос-чат.py) instead of sending it to the model.
    const junk = /(?:субтитры|редактор\s+субтитров|корректор|продолжение\s+следует|спасибо\s+за\s+просмотр|dimatorzok|диматоржок|семкин|егорова|подписывайтесь)/i;
    if (junk.test(text)) {
      return { ok: true, text: '', engine: 'whisper', filtered: 'whisper_junk' };
    }
    if (!/[а-яё]/i.test(text)) {
      return { ok: true, text: '', engine: 'whisper', filtered: 'no_russian_letters' };
    }
    return { ok: true, text, engine: 'whisper' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), text: '' };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function synthesizeSpeech({ config, text }, deps = {}) {
  const runner = deps.runner || defaultRunner;
  const clean = cleanSpeechText(text);
  if (!clean) return { ok: false, error: 'пустой текст для озвучки', mime: 'audio/wav' };
  const dir = await mkdtemp(join(tmpdir(), 'dsh-voice-operator-tts-'));
  try {
    const outputPath = join(dir, 'speech.wav');
    const argv = buildPiperArgv(config, outputPath, clean);
    const result = await runner(argv, { timeoutMs: Number(config.voice?.tts?.timeoutMs) || 120000 });
    if (result.code !== 0) {
      throw new Error(`piper завершился с кодом ${result.code}: ${String(result.stderr || result.stdout || '').trim().slice(0, 500)}`);
    }
    const wav = await readFile(outputPath);
    if (wav.length <= 44) throw new Error('piper вернул пустой WAV');
    return { ok: true, audioBase64: wav.toString('base64'), mime: 'audio/wav', engine: 'piper' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), mime: 'audio/wav' };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
