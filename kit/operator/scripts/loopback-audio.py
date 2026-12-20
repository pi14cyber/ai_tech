# -*- coding: utf-8 -*-
"""Resident voice front-end for dsh-voice-operator: microphone + WASAPI loopback
-> WebRTC AEC3 (pywebrtc-audio) -> VAD -> GigaAM HTTP -> transcript over WS.

The helper owns the physical microphone and the default speaker loopback in a
single Python process (PyAudioWPatch/PortAudio WASAPI). Both streams are
converted to 16 kHz mono 10-ms frames and passed through pywebrtc-audio
AudioProcessor (AEC3 + NS + HPF). Only the cleaned near-end signal is used for
VAD and for the WAV sent to GigaAM, so video/music/TTS playing on the computer
is cancelled before recognition.

  python loopback-audio.py --port 18083 --parent-pid <pid>

  GET  http://127.0.0.1:18083/health
  WS   ws://127.0.0.1:18083/ws
       server -> client:
         {"type":"status", phase, speech_active, rms, level, bands,
          threshold, speech_probability, delay_ms, erle_db, ...}
         {"type":"speech-start", ...}
         {"type":"speech-end", ...}
         {"type":"transcript", text, ms, duration_ms, engine, source}
         {"type":"transcript-error", error, ms}
         {"type":"error", error}
       client -> server: {"type":"ping"} -> {"type":"pong"}
"""
import argparse
import asyncio
import faulthandler
import io
import json
import os
import queue
import re
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import wave
from collections import deque

import numpy as np
import pyaudiowpatch as pyaudio
from pywebrtc_audio import AudioProcessor
from aiohttp import web

LOG_PATH = os.environ.get("WAT_LOOPBACK_LOG") or os.path.join(
    tempfile.gettempdir(), "dsh-loopback-audio.log"
)

TARGET_RATE = 16000
FRAME_SAMPLES = 160          # 10 ms at 16 kHz
FRAME_MS = 10
PRE_ROLL_FRAMES = 36         # 360 ms
HOT_FRAMES = 12              # 120 ms above threshold starts an utterance
MIN_SPEECH_MS = 120
SILENCE_END_FRAMES = 80      # 0.8 s of silence ends the utterance
MAX_UTTERANCE_FRAMES = 4000  # 40 s safety cap
NOISE_MIN = 110.0 / 32768.0
NOISE_MAX = 1500.0 / 32768.0
DEFAULT_GIGAAM_URL = "http://127.0.0.1:18084/transcribe"
JUNK_TRANSCRIPT = re.compile(
    r"(?:субтитры|редактор\s+субтитров|корректор|продолжение\s+следует|"
    r"спасибо\s+за\s+просмотр|dimatorzok|диматоржок|семкин|егорова|подписывайтесь)",
    re.IGNORECASE,
)


def log(message):
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write("%s %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), message))
    except Exception:
        pass


def pid_alive(pid):
    if not pid:
        return True
    try:
        import ctypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return False
            return code.value == 259  # STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        return True


def _frame_16k(in_data, rate, channels):
    """Convert one native callback block to 160 int16 samples at 16 kHz."""
    raw = np.frombuffer(in_data, dtype=np.int16).astype(np.float32)
    if channels > 1:
        raw = raw.reshape(-1, channels).mean(axis=1)
    if raw.size == 0:
        return np.zeros(FRAME_SAMPLES, dtype=np.int16)
    ratio = float(rate) / TARGET_RATE
    if ratio > 1.05:
        width = max(1, int(round(ratio)))
        if width > 1 and raw.size >= width:
            kernel = np.ones(width, dtype=np.float32) / float(width)
            raw = np.convolve(raw, kernel, mode="same")
    if raw.size != FRAME_SAMPLES:
        positions = np.linspace(0.0, max(0.0, raw.size - 1.0), FRAME_SAMPLES)
        raw = np.interp(positions, np.arange(raw.size, dtype=np.float32), raw).astype(np.float32)
    return np.clip(raw, -32768.0, 32767.0).astype(np.int16)


def _rms_norm(frame_int16):
    if frame_int16 is None or len(frame_int16) == 0:
        return 0.0
    data = frame_int16.astype(np.float32) / 32768.0
    return float(np.sqrt(np.mean(data * data)))


def _bands(frame_int16):
    try:
        data = frame_int16.astype(np.float32)
        if data.size != FRAME_SAMPLES:
            return [0.0] * 12
        window = np.hanning(data.size).astype(np.float32)
        spectrum = np.abs(np.fft.rfft(data * window, n=512))
        freqs = np.fft.rfftfreq(512, 1.0 / TARGET_RATE)
        edges = np.geomspace(80.0, 7600.0, 13)
        out = []
        for i in range(12):
            mask = (freqs >= edges[i]) & (freqs < edges[i + 1])
            value = float(np.mean(spectrum[mask])) / 512.0 if np.any(mask) else 0.0
            out.append(round(max(0.0, min(1.0, value ** 0.55)), 4))
        return out
    except Exception:
        return [0.0] * 12


class AudioPipeline:
    """Owns WASAPI loopback + microphone, AEC3, VAD and GigaAM transcription."""

    def __init__(self, hub, gigaam_url, language="ru"):
        self.hub = hub
        self.gigaam_url = gigaam_url
        self.language = language or "ru"
        self.stop_event = threading.Event()
        self.thread = None
        self.pa = None
        self.far_stream = None
        self.near_stream = None
        self.aec = None
        self.far_q = queue.Queue(maxsize=16)
        self.near_q = queue.Queue(maxsize=16)
        self.error = ""
        self.speaker_name = ""
        self.mic_name = ""
        self.phase = "starting"
        self.started = False
        self.transcribing = False
        self.partial_busy = False
        self.last_partial_ms = 0
        self.partial_generation = 0
        self.last_partial_text = ""
        self.partial_count = 0
        self.partial_errors = 0
        self.partial_fail_streak = 0
        self.partial_pause_until = 0.0
        self.frames_processed = 0
        self.last_frame_at = time.time()
        self.started_at = 0.0
        self.calibrating = True
        self.calib_frames = 0
        self.calib_samples = []
        self.threshold = NOISE_MIN
        self.noise_floor = NOISE_MIN
        self.speech_active = False
        self.hot_ms = 0
        self.voiced_ms = 0
        self.silence_ms = 0
        self.duration_ms = 0
        self.peak = 0.0
        self.pre_roll = deque(maxlen=PRE_ROLL_FRAMES)
        self.capture = []
        self.delay_ms = 0
        self.erle_db = None
        self.last_status = 0.0
        self.last_log = 0.0
        self.last_delay_estimate = 0.0
        self.far_env = deque(maxlen=200)
        self.near_env = deque(maxlen=200)
        self.last_rms = 0.0
        self.last_raw_rms = 0.0
        self.last_far_rms = 0.0
        self.last_prob = 0.0
        self.erle_accum = 0.0
        self.erle_weight = 0.0

    def alive(self):
        return bool(self.started and not self.stop_event.is_set() and self.thread and self.thread.is_alive())

    def _push_queue(self, which, frame):
        q = self.far_q if which == "far" else self.near_q
        try:
            q.put_nowait(frame)
        except queue.Full:
            try:
                q.get_nowait()
            except queue.Empty:
                pass
            try:
                q.put_nowait(frame)
            except queue.Full:
                pass

    def _on_audio(self, which, in_data, frame_count):
        if self.stop_event.is_set():
            return (None, pyaudio.paComplete)
        try:
            rate = self.far_rate if which == "far" else self.near_rate
            channels = self.far_channels if which == "far" else self.near_channels
            frame = _frame_16k(in_data, rate, channels)
            self._push_queue(which, frame)
        except Exception as exc:  # noqa: BLE001
            if not self.error:
                self.error = "audio callback %s: %r" % (which, exc)
                log(self.error)
        return (None, pyaudio.paContinue)

    def _open_stream(self, info, which):
        channels = max(1, int(info.get("maxInputChannels") or 1))
        rate = int(round(float(info.get("defaultSampleRate") or 48000)))
        frames = max(1, int(round(rate * FRAME_MS / 1000.0)))
        attempts = [min(2, channels)] if channels >= 2 else [1]
        if attempts[0] != 1:
            attempts.append(1)
        last_error = None
        for ch in attempts:
            try:
                stream = self.pa.open(
                    format=pyaudio.paInt16,
                    channels=ch,
                    rate=rate,
                    input=True,
                    input_device_index=int(info["index"]),
                    frames_per_buffer=frames,
                    stream_callback=lambda in_data, frame_count, time_info, status, w=which: self._on_audio(w, in_data, frame_count),
                )
                setattr(self, which + "_rate", rate)
                setattr(self, which + "_channels", ch)
                setattr(self, which + "_frames", frames)
                return stream
            except Exception as exc:  # noqa: BLE001
                last_error = exc
        raise RuntimeError("не удалось открыть %s (%s): %s" % (which, info.get("name"), last_error))

    def start(self):
        try:
            self.pa = pyaudio.PyAudio()
            loopback = self.pa.get_default_wasapi_loopback()
            mic = self.pa.get_default_input_device_info()
            self.speaker_name = str(loopback.get("name") or "")
            self.mic_name = str(mic.get("name") or "")
            log("aec capture start: speaker=%r mic=%r" % (self.speaker_name, self.mic_name))
            self.aec = AudioProcessor(
                sample_rate=TARGET_RATE,
                num_channels=1,
                echo_cancellation=True,
                noise_suppression=True,
                high_pass_filter=True,
                auto_gain_control=False,
                ns_level=1,
                stream_delay_ms=0,
            )
            self.far_stream = self._open_stream(loopback, "far")
            self.near_stream = self._open_stream(mic, "near")
            self.far_stream.start_stream()
            self.near_stream.start_stream()
            self.started = True
            self.started_at = time.time()
            self.last_frame_at = self.started_at
            self.frames_processed = 0
            self.phase = "calibrating"
            self.thread = threading.Thread(target=self._run, name="dsh-aec-vad", daemon=True)
            self.thread.start()
            return True
        except Exception as exc:  # noqa: BLE001
            self.error = str(exc)
            log("aec start error: %s" % self.error)
            self.stop()
            return False

    def stop(self):
        self.stop_event.set()
        for stream_name in ("far_stream", "near_stream"):
            stream = getattr(self, stream_name, None)
            if stream is not None:
                try:
                    stream.stop_stream()
                except Exception:
                    pass
                try:
                    stream.close()
                except Exception:
                    pass
                setattr(self, stream_name, None)
        if self.pa is not None:
            try:
                self.pa.terminate()
            except Exception:
                pass
            self.pa = None
        thread = self.thread
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            try:
                thread.join(timeout=1.5)
            except Exception:
                pass
        self.thread = None
        self.started = False
        if not self.stop_event.is_set():
            self.stop_event.set()
        log("aec capture stopped")

    def _emit_status(self, force=False):
        now = time.time()
        if not force and now - self.last_status < 0.06:
            return
        self.last_status = now
        payload = {
            "type": "status",
            "phase": self.phase,
            "speech_active": bool(self.speech_active),
            "rms": round(self.last_rms, 5),
            "raw_rms": round(self.last_raw_rms, 5),
            "far_rms": round(self.last_far_rms, 5),
            "level": round(max(0.0, min(1.0, (self.last_rms / 0.12) ** 0.65)), 4),
            "bands": _bands(self._last_clean) if getattr(self, "_last_clean", None) is not None else [0.0] * 12,
            "threshold": round(self.threshold, 5),
            "speech_probability": round(self.last_prob, 4),
            "delay_ms": int(self.delay_ms),
            "erle_db": None if self.erle_db is None else round(self.erle_db, 1),
            "calibrating": bool(self.calibrating),
            "speaker": self.speaker_name,
            "mic": self.mic_name,
            "error": self.error or "",
        }
        self.hub.emit(payload)

    def _estimate_delay(self, far_frame, near_frame, now):
        self.far_env.append(_rms_norm(far_frame))
        self.near_env.append(_rms_norm(near_frame))
        if len(self.far_env) < 100 or now - self.last_delay_estimate < 1.5:
            return
        self.last_delay_estimate = now
        far = np.asarray(list(self.far_env)[-150:], dtype=np.float32)
        near = np.asarray(list(self.near_env)[-150:], dtype=np.float32)
        if float(np.max(np.abs(far))) < 0.002:
            return
        far_n = far - float(np.mean(far))
        near_n = near - float(np.mean(near))
        if float(np.dot(far_n, far_n)) < 1e-7 or float(np.dot(near_n, near_n)) < 1e-7:
            return
        best_corr = 0.0
        best_lag = 0
        n = len(far_n)
        for lag in range(0, 36):  # 0..350 ms, 10-ms frame lag
            a = far_n[: n - lag] if lag else far_n
            b = near_n[lag:] if lag else near_n
            denom = float(np.sqrt(np.dot(a, a) * np.dot(b, b))) + 1e-9
            corr = float(np.dot(a, b)) / denom
            if corr > best_corr:
                best_corr = corr
                best_lag = lag
        if best_corr >= 0.35:
            wanted = best_lag * FRAME_MS
            if abs(wanted - self.delay_ms) > FRAME_MS:
                self.delay_ms = wanted
                try:
                    self.aec.stream_delay_ms = wanted
                except Exception as exc:  # noqa: BLE001
                    log("stream_delay_ms set error: %r" % (exc,))
                log("delay estimate: %d ms (corr=%.2f)" % (wanted, best_corr))

    def _reset_utterance(self):
        self.speech_active = False
        self.hot_ms = 0
        self.voiced_ms = 0
        self.silence_ms = 0
        self.duration_ms = 0
        self.peak = 0.0
        self.capture = []
        self.partial_generation += 1
        self.partial_busy = False
        self.last_partial_ms = 0
        self.last_partial_text = ""

    def _encode_wav(self, samples):
        buf = io.BytesIO()
        with wave.open(buf, "wb") as writer:
            writer.setnchannels(1)
            writer.setsampwidth(2)
            writer.setframerate(TARGET_RATE)
            writer.writeframes(samples.tobytes())
        return buf.getvalue()

    def _post_gigaam(self, wav_bytes, timeout=25):
        req = urllib.request.Request(
            self.gigaam_url,
            data=wav_bytes,
            headers={"Content-Type": "audio/wav"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8", "replace") or "{}")
        if body.get("ok") is False:
            raise RuntimeError(str(body.get("error") or "GigaAM error"))
        return str(body.get("text") or "").replace("\r\n", "\n").strip()

    def _clean_transcript(self, text):
        if text and (JUNK_TRANSCRIPT.search(text) or not re.search(r"[а-яё]", text, re.IGNORECASE)):
            return ""
        return text

    def _transcribe_partial(self, frames, duration_ms, generation):
        started = time.time()
        text = ""
        error = ""
        try:
            if frames and not self.stop_event.is_set():
                samples = np.concatenate(frames).astype(np.int16)
                wav_bytes = self._encode_wav(samples)
                text = self._clean_transcript(self._post_gigaam(wav_bytes, timeout=4))
            self.partial_fail_streak = 0
        except Exception as exc:  # noqa: BLE001
            error = str(exc)[:240]
            self.partial_errors += 1
            self.partial_fail_streak += 1
            if self.partial_fail_streak >= 3:
                self.partial_pause_until = time.time() + 30.0
                log("partial-fallback: 3 failures in a row, partial STT paused for 30s")
            log("partial-error: gen=%d duration_ms=%d frames=%d streak=%d error=%s" % (
                generation, duration_ms, len(frames), self.partial_fail_streak, error))
        finally:
            if generation == self.partial_generation:
                self.partial_busy = False
        if error:
            return
        if not text or self.stop_event.is_set() or generation != self.partial_generation:
            return
        if text == self.last_partial_text:
            return
        self.last_partial_text = text
        self.partial_count += 1
        elapsed_ms = int(round((time.time() - started) * 1000))
        log("partial: gen=%d count=%d %d ms, %d ms audio, text=%r" % (generation, self.partial_count, elapsed_ms, duration_ms, text[:120]))
        self.hub.emit({
            "type": "transcript-partial",
            "text": text,
            "ms": elapsed_ms,
            "duration_ms": duration_ms,
            "engine": "gigaam",
            "source": "python-aec3",
        })

    def _finish_utterance(self):
        voiced_ms = self.voiced_ms
        peak = self.peak
        silence_ms = self.silence_ms
        frames = self.capture
        self._reset_utterance()
        self.pre_roll.clear()
        if not frames or voiced_ms < MIN_SPEECH_MS or peak < 0.003:
            self.phase = "listening" if not self.calibrating else "calibrating"
            self._emit_status(True)
            return
        if silence_ms > 200:
            drop = int(round((silence_ms - 200) / FRAME_MS))
            if drop > 0:
                frames = frames[:-drop] if drop < len(frames) else frames[:1]
        samples = np.concatenate(frames).astype(np.int16)
        duration_ms = int(round(len(samples) * 1000.0 / TARGET_RATE))
        self.transcribing = True
        self.phase = "transcribing"
        self.hub.emit({
            "type": "speech-end",
            "duration_ms": duration_ms,
            "voiced_ms": int(voiced_ms),
            "peak": round(peak, 4),
        })
        self._emit_status(True)
        threading.Thread(
            target=self._transcribe,
            args=(samples, duration_ms),
            name="dsh-aec-transcribe",
            daemon=True,
        ).start()

    def _transcribe(self, samples, duration_ms):
        started = time.time()
        text = ""
        error = ""
        wav_bytes = b""
        try:
            wav_bytes = self._encode_wav(samples)
        except Exception as exc:  # noqa: BLE001
            error = "wav encode: %r" % (exc,)
        if wav_bytes and not self.stop_event.is_set():
            last_exc = None
            for attempt in range(4):
                if self.stop_event.is_set():
                    break
                try:
                    text = self._post_gigaam(wav_bytes, timeout=12)
                    last_exc = None
                    break
                except Exception as exc:  # noqa: BLE001
                    last_exc = exc
                    log("transcribe-attempt-error: attempt=%d duration_ms=%d error=%s" % (attempt + 1, duration_ms, str(exc)[:240]))
                    if attempt < 3:
                        time.sleep(1.0)
            if last_exc is not None:
                error = "GigaAM: %s" % (str(last_exc)[:300],)
        elif not wav_bytes and not error:
            error = "пустой WAV"
        if not error and text:
            text = self._clean_transcript(text)
        elapsed_ms = int(round((time.time() - started) * 1000))
        self.transcribing = False
        if not self.stop_event.is_set():
            self.phase = "listening"
            if error:
                log("transcript error: %s" % error)
                self.hub.emit({
                    "type": "transcript-error",
                    "error": error,
                    "ms": elapsed_ms,
                })
            else:
                log("transcript: %d ms, %d ms audio, text=%r" % (elapsed_ms, duration_ms, text[:160]))
                self.hub.emit({
                    "type": "transcript",
                    "text": text,
                    "ms": elapsed_ms,
                    "duration_ms": duration_ms,
                    "engine": "gigaam",
                    "source": "python-aec3",
                })
            self._emit_status(True)

    def _process_vad(self, clean, rms, prob):
        if self.transcribing:
            self.pre_roll.clear()
            return
        if self.calibrating:
            self.calib_frames += 1
            if self.calib_frames > 25:  # ~0.25 s AEC warm-up
                self.calib_samples.append(rms)
            if self.calib_frames >= 80:  # 0.8 s of residual noise after warm-up
                samples = np.asarray(self.calib_samples, dtype=np.float32)
                if samples.size:
                    p90 = float(np.percentile(samples, 90))
                    self.noise_floor = max(NOISE_MIN, float(np.median(samples)))
                    self.threshold = max(NOISE_MIN, min(NOISE_MAX, p90 * 4.0))
                else:
                    self.noise_floor = NOISE_MIN
                    self.threshold = max(NOISE_MIN, min(NOISE_MAX, NOISE_MIN * 4.0))
                self.calibrating = False
                if not self.speech_active:
                    self.phase = "listening"
                log("vad calibrated: threshold=%.5f noise_floor=%.5f" % (self.threshold, self.noise_floor))
                self._emit_status(True)
            return
        # The AEC pipeline stays warm between conversations (so the Talk
        # button reacts instantly), but recognition only runs while a client
        # is actually connected and listening.
        if not self.hub.clients:
            if self.speech_active:
                self._reset_utterance()
                self.pre_roll.clear()
            self.hot_ms = 0
            self.silence_ms = 0
            self.voiced_ms = 0
            self.phase = "listening"
            self.pre_roll.append(clean.copy())
            return
        loud = rms > max(self.threshold, 0.005)
        speech_like = prob >= 0.65 and rms > max(0.008, self.threshold * 0.5)
        speech = bool(loud or speech_like)
        if not self.speech_active:
            self.pre_roll.append(clean.copy())
            if speech:
                self.hot_ms += FRAME_MS
            else:
                self.hot_ms = 0
            if self.hot_ms >= HOT_FRAMES * FRAME_MS:
                self.speech_active = True
                self.capture = list(self.pre_roll)
                self.pre_roll.clear()
                self.voiced_ms = self.hot_ms
                self.silence_ms = 0
                self.duration_ms = len(self.capture) * FRAME_MS
                self.peak = max(0.0, float(np.max(np.abs(clean.astype(np.float32) / 32768.0))))
                self.hot_ms = 0
                self.phase = "speech"
                self._emit_status(True)
                self.hub.emit({
                    "type": "speech-start",
                    "rms": round(rms, 5),
                    "prob": round(prob, 3),
                    "delay_ms": int(self.delay_ms),
                })
            return
        self.capture.append(clean.copy())
        self.duration_ms += FRAME_MS
        if speech:
            self.voiced_ms += FRAME_MS
            self.silence_ms = 0
        else:
            self.silence_ms += FRAME_MS
        try:
            peak = float(np.max(np.abs(clean.astype(np.float32) / 32768.0)))
            if peak > self.peak:
                self.peak = peak
        except Exception:
            pass
        if self.silence_ms >= SILENCE_END_FRAMES * FRAME_MS or self.duration_ms >= MAX_UTTERANCE_FRAMES * FRAME_MS:
            self._finish_utterance()
            return
        # Stream interim GigaAM text while the owner is still speaking so the
        # UI shows words as they appear instead of dumping the whole phrase.
        if (not self.partial_busy) and time.time() >= self.partial_pause_until and self.duration_ms >= 280 and (self.duration_ms - self.last_partial_ms) >= 300:
            self.partial_busy = True
            self.last_partial_ms = self.duration_ms
            frames = list(self.capture)
            duration_ms = self.duration_ms
            generation = self.partial_generation
            try:
                threading.Thread(
                    target=self._transcribe_partial,
                    args=(frames, duration_ms, generation),
                    name="dsh-aec-partial",
                    daemon=True,
                ).start()
            except Exception as exc:  # noqa: BLE001
                self.partial_busy = False
                self.partial_errors += 1
                log("partial-start-error: gen=%d error=%r" % (generation, exc))

    def _run(self):
        self._last_clean = np.zeros(FRAME_SAMPLES, dtype=np.int16)
        try:
            while not self.stop_event.is_set():
                # The microphone queue drives VAD/ASR. If the loopback stream
                # temporarily stops delivering callbacks, keep processing with
                # a silent far-end frame instead of freezing the whole pipeline.
                if self.near_q.empty():
                    time.sleep(0.002)
                    continue
                try:
                    near = self.near_q.get_nowait()
                except queue.Empty:
                    continue
                try:
                    far = self.far_q.get_nowait()
                except queue.Empty:
                    far = np.zeros(FRAME_SAMPLES, dtype=np.int16)
                try:
                    if far.size != FRAME_SAMPLES:
                        far = _frame_16k(far.tobytes(), TARGET_RATE, 1)
                    if near.size != FRAME_SAMPLES:
                        near = _frame_16k(near.tobytes(), TARGET_RATE, 1)
                    clean = self.aec.process(near, far)
                    clean = np.asarray(clean, dtype=np.int16)
                    if clean.size != FRAME_SAMPLES:
                        clean = _frame_16k(clean.tobytes(), TARGET_RATE, 1)
                    prob = float(self.aec.speech_probability)
                    rms = _rms_norm(clean)
                    raw_rms = _rms_norm(near)
                    far_rms = _rms_norm(far)
                    self._last_clean = clean
                    self.last_prob = prob
                    self.last_rms = rms
                    self.last_raw_rms = raw_rms
                    self.last_far_rms = far_rms
                    now = time.time()
                    if far_rms > 0.002 and not self.speech_active and not self.transcribing:
                        raw_e = max(raw_rms * raw_rms, 1e-9)
                        clean_e = max(rms * rms, 1e-9)
                        ratio = max(0.01, min(1000.0, raw_e / clean_e))
                        self.erle_accum += ratio
                        self.erle_weight += 1.0
                        if self.erle_weight >= 100:
                            avg = self.erle_accum / self.erle_weight
                            db = 10.0 * np.log10(max(avg, 1e-6))
                            self.erle_db = float(db) if self.erle_db is None else 0.8 * self.erle_db + 0.2 * float(db)
                            self.erle_accum = 0.0
                            self.erle_weight = 0.0
                    self._estimate_delay(far, near, now)
                    self._process_vad(clean, rms, prob)
                    self._emit_status()
                    self.frames_processed += 1
                    self.last_frame_at = time.time()
                    if now - self.last_log >= 5.0:
                        self.last_log = now
                        log("stats: phase=%s rms=%.4f raw=%.4f far=%.4f prob=%.2f th=%.4f delay=%s erle=%s frames=%d partials=%d perr=%d" % (
                            self.phase, rms, raw_rms, far_rms, prob, self.threshold,
                            self.delay_ms, None if self.erle_db is None else round(self.erle_db, 1),
                            self.frames_processed, self.partial_count, self.partial_errors))
                except Exception as exc:  # noqa: BLE001
                    if not self.error:
                        self.error = "process: %r" % (exc,)
                    log("process-error: phase=%s frames=%d error=%r" % (self.phase, self.frames_processed, exc))
                    time.sleep(0.05)
        except BaseException as exc:  # noqa: BLE001
            self.error = self.error or ("run fatal: %r" % (exc,))
            log("run-fatal: %r" % (exc,))
        finally:
            log("run-exit: phase=%s speech_active=%s transcribing=%s frames=%d error=%s" % (
                self.phase, self.speech_active, self.transcribing, self.frames_processed, self.error))


def unload_router_models(router_url, reason="parent-exit"):
    """Best-effort unload of models owned by the local router.

    Used by the parent-pid watchdog so a DSH crash/forced kill also frees the
    operator model instead of leaving it resident until the router TTL.
    """
    raw = str(router_url or "").strip()
    if not raw:
        return
    try:
        parsed = urllib.parse.urlparse(raw)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            log("router unload skipped: bad url %r" % (raw,))
            return
        origin = "%s://%s" % (parsed.scheme, parsed.netloc)
        body = json.dumps({"alias": "*"}).encode("utf-8")
        req = urllib.request.Request(
            origin + "/unload",
            data=body,
            headers={"Content-Type": "application/json", "Authorization": "Bearer local"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            text = resp.read().decode("utf-8", "replace")
        log("router unload on %s: %s" % (reason, text[:300]))
    except Exception as exc:  # noqa: BLE001
        log("router unload error on %s: %r" % (reason, exc))


class VoiceHub:
    def __init__(self, loop, gigaam_url, language, router_url=""):
        self.loop = loop
        self.gigaam_url = gigaam_url
        self.language = language
        self.router_url = router_url
        self.clients = set()
        self.error = ""
        self.pipeline = None
        self.start_lock = asyncio.Lock()
        self.stop_event = asyncio.Event()

    def emit(self, message):
        try:
            self.loop.call_soon_threadsafe(self._publish_now, message)
        except Exception:
            pass

    def _publish_now(self, message):
        try:
            line = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
        except Exception:
            return
        for queue in list(self.clients):
            try:
                if queue.full():
                    try:
                        queue.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                queue.put_nowait(line)
            except Exception:
                self.clients.discard(queue)

    def status_payload(self):
        pipe = self.pipeline
        now = time.time()
        age = (now - pipe.last_frame_at) if pipe and pipe.last_frame_at else None
        return {
            "ok": not self.error and not (pipe and pipe.error),
            "speaker": pipe.speaker_name if pipe else "",
            "mic": pipe.mic_name if pipe else "",
            "clients": len(self.clients),
            "phase": pipe.phase if pipe else "idle",
            "rms": round(pipe.last_rms, 5) if pipe else 0.0,
            "delay_ms": int(pipe.delay_ms) if pipe else 0,
            "erle_db": None if not pipe or pipe.erle_db is None else round(pipe.erle_db, 1),
            "calibrating": bool(pipe.calibrating) if pipe else False,
            "frames": pipe.frames_processed if pipe else 0,
            "last_frame_age_s": None if age is None else round(age, 2),
            "stalled": bool(age is not None and age > 3.0),
            "partial_busy": bool(pipe.partial_busy) if pipe else False,
            "partial_count": pipe.partial_count if pipe else 0,
            "partial_errors": pipe.partial_errors if pipe else 0,
            "error": self.error or (pipe.error if pipe else ""),
        }

    async def ensure_pipeline(self):
        async with self.start_lock:
            if self.pipeline and self.pipeline.alive():
                return self.pipeline
            if self.pipeline and not self.pipeline.alive():
                await asyncio.to_thread(self.pipeline.stop)
                self.pipeline = None
            self.error = ""
            pipe = AudioPipeline(self, self.gigaam_url, self.language)
            ok = await asyncio.to_thread(pipe.start)
            self.pipeline = pipe
            if not ok:
                self.error = pipe.error or "не удалось запустить AEC"
                self.emit({"type": "error", "error": self.error})
            return pipe

    def stop_pipeline(self):
        pipe = self.pipeline
        self.pipeline = None
        if pipe is not None:
            try:
                pipe.stop()
            except Exception as exc:  # noqa: BLE001
                log("pipeline stop error: %r" % (exc,))

    def stop(self):
        self.stop_event.set()
        self.stop_pipeline()


def build_app(hub):
    app = web.Application()

    async def health(_request):
        return web.json_response(hub.status_payload())

    async def websocket_handler(request):
        ws = web.WebSocketResponse(heartbeat=10.0)
        await ws.prepare(request)
        queue = asyncio.Queue(maxsize=200)
        hub.clients.add(queue)
        sender = asyncio.create_task(_sender(ws, queue))
        try:
            pipe = await hub.ensure_pipeline()
            if pipe is not None:
                # Give the freshly connected client the current warm state
                # immediately instead of waiting for the next status tick.
                pipe._emit_status(True)
            async for msg in ws:
                if msg.type == web.WSMsgType.TEXT:
                    try:
                        data = json.loads(msg.data)
                    except Exception:
                        continue
                    if data.get("type") == "ping":
                        try:
                            await ws.send_str(json.dumps({"type": "pong"}))
                        except Exception:
                            pass
        finally:
            hub.clients.discard(queue)
            sender.cancel()
            try:
                await sender
            except Exception:
                pass
            # Keep the AEC pipeline warm between conversations; it only stops
            # when the helper process exits.
        return ws

    async def _sender(ws, queue):
        try:
            while not ws.closed:
                line = await queue.get()
                await ws.send_str(line)
        except (asyncio.CancelledError, ConnectionResetError):
            pass
        except Exception:
            pass

    app.router.add_get("/health", health)
    app.router.add_get("/ws", websocket_handler)
    app.router.add_get("/", health)
    return app


async def watchdog(hub, parent_pid):
    while not hub.stop_event.is_set():
        if parent_pid and not pid_alive(parent_pid):
            log("parent %s is gone; unloading router models and stopping" % parent_pid)
            try:
                await asyncio.to_thread(unload_router_models, hub.router_url, "parent-exit")
            except Exception as exc:  # noqa: BLE001
                log("router unload task error: %r" % (exc,))
            hub.stop()
            return
        pipe = hub.pipeline
        if pipe is not None and pipe.alive() and pipe.last_frame_at:
            age = time.time() - pipe.last_frame_at
            if age > 3.0:
                log(
                    "watchdog: pipeline stalled age=%.1fs phase=%s speech_active=%s transcribing=%s "
                    "partial_busy=%s far_q=%d near_q=%d frames=%d partials=%d perr=%d clients=%d error=%s" % (
                        age, pipe.phase, pipe.speech_active, pipe.transcribing,
                        pipe.partial_busy, pipe.far_q.qsize(), pipe.near_q.qsize(),
                        pipe.frames_processed, pipe.partial_count, pipe.partial_errors,
                        len(hub.clients), pipe.error or "",
                    )
                )
                try:
                    with open(LOG_PATH, "ab") as fh:
                        fh.write(("\n--- watchdog thread stacks %s ---\n" % time.strftime("%Y-%m-%d %H:%M:%S")).encode("utf-8"))
                        faulthandler.dump_traceback(file=fh)
                        fh.write(b"--- end watchdog stacks ---\n\n")
                except Exception as exc:  # noqa: BLE001
                    log("watchdog: stack dump error=%r" % (exc,))
                was_speaking = bool(pipe.speech_active or pipe.transcribing)
                if was_speaking:
                    hub.emit({
                        "type": "transcript",
                        "text": "",
                        "ms": 0,
                        "duration_ms": 0,
                        "engine": "gigaam",
                        "source": "python-aec3",
                        "recovered": True,
                    })
                try:
                    await asyncio.to_thread(pipe.stop)
                except Exception as exc:  # noqa: BLE001
                    log("watchdog: stop error=%r" % (exc,))
                hub.pipeline = None
                try:
                    newpipe = await hub.ensure_pipeline()
                    log("watchdog: pipeline restarted ok=%s phase=%s error=%s" % (
                        bool(newpipe and newpipe.alive()), newpipe.phase if newpipe else "",
                        (newpipe.error if newpipe else hub.error) or "",
                    ))
                except Exception as exc:  # noqa: BLE001
                    log("watchdog: restart error=%r" % (exc,))
        await asyncio.sleep(1.0)


async def run(args):
    loop = asyncio.get_running_loop()
    hub = VoiceHub(loop, args.gigaam_url, args.language, getattr(args, "router_url", ""))
    app = build_app(hub)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, args.host, args.port)
    await site.start()
    log("listening on %s:%s (aec3 + gigaam %s)" % (args.host, args.port, args.gigaam_url))
    # Pre-launch the mic + loopback + AEC3 pipeline so the first Talk press
    # (and every later one) is already calibrated and listening.
    try:
        pipe = await hub.ensure_pipeline()
        if pipe is not None and pipe.alive():
            log("pipeline prewarmed (phase=%s)" % pipe.phase)
    except Exception as exc:  # noqa: BLE001
        log("pipeline prewarm error: %r" % (exc,))
    task = asyncio.create_task(watchdog(hub, args.parent_pid)) if args.parent_pid else None
    try:
        while not hub.stop_event.is_set():
            await asyncio.sleep(0.5)
    except (KeyboardInterrupt, asyncio.CancelledError):
        pass
    finally:
        hub.stop()
        if task:
            task.cancel()
        await runner.cleanup()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18083)
    parser.add_argument("--parent-pid", type=int, default=0)
    parser.add_argument("--gigaam-url", default=DEFAULT_GIGAAM_URL)
    parser.add_argument("--router-url", default="http://127.0.0.1:18080/v1")
    parser.add_argument("--language", default="ru")
    parser.add_argument("--smoke-seconds", type=float, default=0)
    args = parser.parse_args()
    if args.smoke_seconds > 0:
        class _SmokeHub:
            def emit(self, message):
                if message.get("type") == "status":
                    print("status", json.dumps({k: message.get(k) for k in ("phase", "rms", "far_rms", "prob", "threshold", "delay_ms", "erle_db")}, ensure_ascii=False), flush=True)
        pipe = AudioPipeline(_SmokeHub(), args.gigaam_url, args.language)
        ok = pipe.start()
        print("started", ok, "error", pipe.error, "speaker", pipe.speaker_name, "mic", pipe.mic_name, flush=True)
        try:
            time.sleep(args.smoke_seconds)
        finally:
            print("final", pipe.phase, "delay_ms", pipe.delay_ms, "erle", pipe.erle_db, "error", pipe.error, flush=True)
            pipe.stop()
        return
    try:
        asyncio.run(run(args))
    except Exception as exc:
        log("fatal: %r" % (exc,))
        raise


if __name__ == "__main__":
    main()
