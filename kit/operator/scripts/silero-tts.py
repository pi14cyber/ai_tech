# -*- coding: utf-8 -*-
"""Silero v5 TTS (voice baya, 48 kHz) for dsh-voice-operator.

Invocation mirrors the piper wrapper used by dsh-talk:
  python silero-tts.py --model <pt> --output_file <wav> --length_scale <x> <text>

The model is large and slow to load, so the first call starts one loopback
daemon (127.0.0.1:18082) and later calls reuse it; the daemon loads Silero once.
"""
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import wave

HOST = "127.0.0.1"
PORT = int(os.environ.get("WAT_SILERO_PORT", "18082"))
DEFAULT_MODEL = r"F:\Tools\silero\v5_6_ru.pt"
DEFAULT_SPEAKER = os.environ.get("WAT_SPEAKER", "baya")

SPEECH_WORDS = {
    "readme": "ридми", "github": "гитхаб", "git": "гит", "dsh": "диэсэйч",
    "deepseek": "дипсик", "harness": "харнесс", "json": "джейсон",
    "jsonl": "джейсонэл", "markdown": "маркдаун", "python": "пайтон",
    "node": "ноуд", "npm": "энпиэм", "api": "эйпиай", "url": "урл",
    "http": "эйчтитипи", "https": "эйчтитипиэс", "cli": "сиэлай",
    "llm": "элэлэм", "tts": "титиэс", "asr": "эйэсэр", "vad": "вад",
    "voice": "войс", "agent": "агент", "workspace": "воркспейс",
    "session": "сессия", "result": "результат", "brief": "бриф",
    "status": "статус", "error": "ошибка", "release": "релиз",
    "version": "версия", "license": "лицензия", "source": "сорс",
    "chat": "чат", "gpu": "гэпэу", "cpu": "сипиу", "ram": "рам",
}
LETTERS = {
    "a": "а", "b": "б", "c": "к", "d": "д", "e": "е", "f": "ф", "g": "г",
    "h": "х", "i": "и", "j": "дж", "k": "к", "l": "л", "m": "м", "n": "н",
    "o": "о", "p": "п", "q": "к", "r": "р", "s": "с", "t": "т", "u": "у",
    "v": "в", "w": "в", "x": "кс", "y": "и", "z": "з",
}
DIGRAPHS = [
    ("tion", "шен"), ("sion", "шен"), ("ture", "чер"), ("ight", "айт"),
    ("ough", "оф"), ("sch", "щ"), ("sh", "ш"), ("ch", "ч"), ("zh", "ж"),
    ("kh", "х"), ("th", "т"), ("ph", "ф"), ("ck", "к"), ("qu", "кв"),
    ("wh", "в"), ("oo", "у"), ("ee", "и"), ("ea", "и"), ("ai", "ей"),
    ("ay", "ей"), ("ou", "ау"), ("ow", "оу"), ("ya", "я"), ("yu", "ю"),
    ("yo", "ё"), ("ing", "инг"),
]


def translit_word(word):
    low = word.lower()
    if low in SPEECH_WORDS:
        return SPEECH_WORDS[low]
    out, i = [], 0
    while i < len(low):
        for src, dst in DIGRAPHS:
            if low.startswith(src, i):
                out.append(dst)
                i += len(src)
                break
        else:
            ch = low[i]
            out.append(LETTERS.get(ch, ch))
            i += 1
    return "".join(out)


def translit_for_speech(text):
    text = re.sub(r"[_/\\]+", " ", str(text or ""))
    text = re.sub(r"(?<=[A-Za-zА-Яа-я])-(?=[A-Za-zА-Яа-я])", " ", text)
    text = re.sub(r"(?<=[A-Za-zА-Яа-я])\.(?=[A-Za-zА-Яа-я])", " ", text)
    text = re.sub(r"(?<![\w])\.(?=[A-Za-z])", " ", text)

    def repl(match):
        word = match.group(0)
        res = translit_word(word)
        return res.capitalize() if word[0].isupper() else res

    text = re.sub(r"[A-Za-z]+", repl, text)
    text = re.sub(r"[\u3000-\u9fff\uff00-\uffef]+", "", text)
    text = re.sub(r"[*_`#~|>]+", " ", text)
    return " ".join(text.split())


_model = None
_model_lock = threading.Lock()


def load_model(path):
    global _model
    with _model_lock:
        if _model is None:
            import torch
            with open(os.devnull, "w") as devnull:
                old_stderr = sys.stderr
                sys.stderr = devnull
                try:
                    import warnings
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore", SyntaxWarning)
                        importer = torch.package.PackageImporter(path or DEFAULT_MODEL)
                        _model = importer.load_pickle("tts_models", "model")
                finally:
                    sys.stderr = old_stderr
            _model.to(torch.device("cpu"))
        return _model


def apply_tts(model, text, speaker):
    last_err = None
    for put_accent, put_yo in ((True, True), (False, False)):
        try:
            return model.apply_tts(
                text=text,
                speaker=speaker or DEFAULT_SPEAKER,
                sample_rate=48000,
                put_accent=put_accent,
                put_yo=put_yo,
            )
        except Exception as exc:  # noqa: BLE001
            last_err = exc
    raise last_err


def split_tts_chunks(text, max_chars=800):
    """Silero v5 fails on long strings (>~1000 chars); split into sentence-sized chunks."""
    text = " ".join(str(text or "").split())
    if len(text) <= max_chars:
        return [text] if text else []
    pieces = [p.strip() for p in re.split(r"(?<=[.!?…;:])\s+", text) if p.strip()]
    chunks = []
    current = ""
    for piece in pieces:
        if len(piece) > max_chars:
            if current:
                chunks.append(current)
                current = ""
            words = piece.split(" ")
            part = ""
            for word in words:
                candidate = (part + " " + word).strip()
                if len(candidate) > max_chars and part:
                    chunks.append(part)
                    part = word
                else:
                    part = candidate
            if part:
                chunks.append(part)
            continue
        candidate = (current + " " + piece).strip()
        if len(candidate) > max_chars and current:
            chunks.append(current)
            current = piece
        else:
            current = candidate
    if current:
        chunks.append(current)
    return chunks


def synth_wav(model_path, text, speaker):
    model = load_model(model_path)
    cleaned = translit_for_speech(text)
    if not cleaned or not any(ch.isalnum() for ch in cleaned):
        raise ValueError("empty text for TTS")
    if len(cleaned) > 8000:
        cleaned = cleaned[:8000]
    import numpy as np
    chunks = split_tts_chunks(cleaned)
    parts = []
    silence = np.zeros(int(48000 * 0.15), dtype=np.int16)
    for index, chunk in enumerate(chunks):
        audio = apply_tts(model, chunk, speaker)
        arr = (audio.numpy() * 32767).astype("int16").reshape(-1)
        if index:
            parts.append(silence)
        parts.append(arr)
    combined = np.concatenate(parts) if parts else np.zeros(0, dtype=np.int16)
    raw = combined.tobytes()
    import io

    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(48000)
        w.writeframes(raw)
    return buf.getvalue()


def pid_alive(pid):
    """Check whether a process is still running (used to tie daemon to DSH)."""
    try:
        pid = int(pid)
    except Exception:
        return False
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
            if not handle:
                return False
            try:
                code = ctypes.c_ulong()
                ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok) and code.value == 259  # STILL_ACTIVE
            finally:
                kernel32.CloseHandle(handle)
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def serve(model_path, speaker, parent_pid=0):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    load_model(model_path)
    if parent_pid:
        def watchdog():
            while True:
                time.sleep(1.0)
                if not pid_alive(parent_pid):
                    os._exit(0)

        threading.Thread(target=watchdog, daemon=True).start()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            return

        def _send(self, code, body, ctype="application/json"):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path.rstrip("/") == "/health":
                self._send(200, json.dumps({"status": "ok", "parent_pid": parent_pid}).encode("utf-8"))
            else:
                self._send(404, b'{"error":"not found"}')

        def do_POST(self):
            path = self.path.rstrip("/")
            if path == "/shutdown":
                self._send(200, b'{"status":"shutting down"}')
                threading.Thread(target=httpd.shutdown, daemon=True).start()
                return
            if path != "/synthesize":
                self._send(404, b'{"error":"not found"}')
                return
            try:
                length = int(self.headers.get("Content-Length") or "0")
                payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                text = payload.get("text") or ""
                wav = synth_wav(payload.get("model") or model_path, text, payload.get("speaker") or speaker)
                self._send(200, wav, "audio/wav")
            except Exception as exc:  # noqa: BLE001
                body = json.dumps({"error": str(exc)[:500]}, ensure_ascii=False).encode("utf-8")
                self._send(500, body)

    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()


def daemon_info(timeout=0.6):
    try:
        with urllib.request.urlopen(f"http://{HOST}:{PORT}/health", timeout=timeout) as resp:
            if resp.status != 200:
                return None
            return json.loads(resp.read().decode("utf-8") or "{}")
    except Exception:
        return None


def daemon_health(timeout=0.6, expected_parent=None):
    info = daemon_info(timeout)
    if not info:
        return False
    if expected_parent is None:
        return True
    return int(info.get("parent_pid") or 0) == int(expected_parent)


def stop_daemon():
    try:
        req = urllib.request.Request(f"http://{HOST}:{PORT}/shutdown", data=b"{}", headers={"Content-Type": "application/json"})
        urllib.request.urlopen(req, timeout=1.5).read()
    except Exception:
        pass


def ensure_daemon(model_path, speaker):
    parent_pid = os.getppid()
    if daemon_health(0.5, parent_pid):
        return True
    if daemon_info(0.4):
        # Old daemon belongs to a previous DSH process: ask it to exit.
        stop_daemon()
        deadline = time.time() + 3.0
        while time.time() < deadline and daemon_info(0.25):
            time.sleep(0.15)
    creationflags = 0
    if os.name == "nt":
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)
    subprocess.Popen(
        [sys.executable, os.path.abspath(__file__), "--serve", "--model", model_path or DEFAULT_MODEL,
         "--speaker", speaker or DEFAULT_SPEAKER, "--parent-pid", str(parent_pid)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        creationflags=creationflags,
        close_fds=True,
    )
    deadline = time.time() + 30
    while time.time() < deadline:
        if daemon_health(0.5, parent_pid):
            return True
        time.sleep(0.25)
    return False


def parse_args(argv):
    model = DEFAULT_MODEL
    out = ""
    speaker = DEFAULT_SPEAKER
    serve_mode = False
    parent_pid = 0
    rest = []
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--serve":
            serve_mode = True
        elif arg in ("--model", "-m"):
            i += 1
            model = argv[i] if i < len(argv) else model
        elif arg in ("--output_file", "--output-file"):
            i += 1
            out = argv[i] if i < len(argv) else out
        elif arg in ("--length_scale", "--length-scale"):
            i += 1
        elif arg == "--speaker":
            i += 1
            speaker = argv[i] if i < len(argv) else speaker
        elif arg == "--parent-pid":
            i += 1
            try:
                parent_pid = int(argv[i]) if i < len(argv) else 0
            except Exception:
                parent_pid = 0
        else:
            rest.append(arg)
        i += 1
    return model, out, speaker, serve_mode, parent_pid, " ".join(rest).strip()


def main():
    model, out, speaker, serve_mode, parent_pid, text = parse_args(sys.argv[1:])
    if serve_mode:
        serve(model or DEFAULT_MODEL, speaker or DEFAULT_SPEAKER, parent_pid)
        return
    if not out:
        print("silero-tts: нужен --output_file", file=sys.stderr)
        sys.exit(2)
    if not text:
        print("silero-tts: пустой текст", file=sys.stderr)
        sys.exit(2)
    if ensure_daemon(model, speaker):
        try:
            body = json.dumps({"text": text, "model": model, "speaker": speaker}).encode("utf-8")
            req = urllib.request.Request(
                f"http://{HOST}:{PORT}/synthesize",
                data=body,
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=90) as resp:
                wav = resp.read()
            with open(out, "wb") as f:
                f.write(wav)
            return
        except Exception as exc:  # noqa: BLE001
            print(f"silero-tts daemon error: {exc}", file=sys.stderr)
    # Fallback: synthesize in-process (slower first load, still correct voice).
    wav = synth_wav(model, text, speaker)
    with open(out, "wb") as f:
        f.write(wav)


if __name__ == "__main__":
    main()
