#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Локальный HTTP-сервер GigaAM (ONNX, onnx-asr) для голосового оператора DSH.

Запуск:
  F:\\Tools\\gigaam-venv\\Scripts\\python.exe gigaam-server.py --port 18084

Эндпоинты:
  GET  /health    -> {"ok": true, "engine": "gigaam", "model": "...", "loaded": true}
  POST /transcribe (body: WAV/аудио, Content-Type: audio/wav) -> {"ok": true, "text": "..."}
  POST /shutdown  -> остановить сервер (для ручной отладки)
"""
import argparse
import json
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

MAX_BODY = 25 * 1024 * 1024
MODEL = None
MODEL_NAME = "gigaam-v4-e2e-rnnt"
MODEL_LOCK = threading.Lock()


def load_model(name, quantization):
    global MODEL, MODEL_NAME
    import onnx_asr
    MODEL_NAME = name
    t0 = time.time()
    MODEL = onnx_asr.load_model(name, quantization=quantization)
    print("gigaam-server: loaded %s (%s) in %.2f s" % (name, quantization, time.time() - t0), flush=True)


def recognize_bytes(data, mime):
    suffix = ".wav"
    mt = (mime or "").lower()
    if "webm" in mt:
        suffix = ".webm"
    elif "ogg" in mt or "opus" in mt:
        suffix = ".ogg"
    elif "mpeg" in mt or "mp3" in mt:
        suffix = ".mp3"
    elif "mp4" in mt or "m4a" in mt:
        suffix = ".m4a"
    fd, path = tempfile.mkstemp(prefix="gigaam-", suffix=suffix)
    try:
        os.write(fd, data)
        os.close(fd)
        with MODEL_LOCK:
            res = MODEL.recognize(path)
        if isinstance(res, str):
            return res
        return str(getattr(res, "text", res) or "")
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


class Handler(BaseHTTPRequestHandler):
    server_version = "GigaAMServer/1.0"

    def log_message(self, fmt, *args):
        print("gigaam-server:", fmt % args, flush=True)

    def send_json(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self.send_json(200, {"ok": True, "engine": "gigaam", "model": MODEL_NAME,
                                 "loaded": MODEL is not None})
            return
        self.send_json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path == "/shutdown":
            self.send_json(200, {"ok": True})
            threading.Timer(0.2, lambda: os._exit(0)).start()
            return
        if path != "/transcribe":
            self.send_json(404, {"ok": False, "error": "not found"})
            return
        try:
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = 0
            if length <= 0:
                self.send_json(400, {"ok": False, "error": "пустое аудио"})
                return
            if length > MAX_BODY:
                self.send_json(413, {"ok": False, "error": "аудио слишком большое"})
                return
            data = self.rfile.read(length)
            mime = self.headers.get("Content-Type") or "audio/wav"
            text = recognize_bytes(data, mime)
            self.send_json(200, {"ok": True, "text": text, "engine": "gigaam"})
        except Exception as exc:
            self.send_json(500, {"ok": False, "error": str(exc)[:500]})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=18084)
    ap.add_argument("--model", default="gigaam-v4-e2e-rnnt")
    ap.add_argument("--quantization", default="int8")
    args = ap.parse_args()
    load_model(args.model, args.quantization)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print("gigaam-server: listening on http://%s:%d" % (args.host, args.port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
