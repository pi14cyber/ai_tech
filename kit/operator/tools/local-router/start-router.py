#!/usr/bin/env python3
"""Запуск роутера моделей, если он ещё не отвечает.

Вызывается хуком SessionStart в Qwen Code, поэтому пишет не больше одной строки
и никогда не падает. Процесс отвязывается от консоли, чтобы не держать окно.
"""
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

PORT = 18080
HERE = os.path.dirname(os.path.abspath(__file__))
ROUTER = os.path.join(HERE, "model-router.py")


def alive() -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health",
                                    timeout=2) as resp:
            return resp.status == 200
    except (OSError, urllib.error.URLError):
        return False


if alive():
    raise SystemExit(0)

flags = 0x00000008 | 0x08000000  # DETACHED_PROCESS | CREATE_NO_WINDOW
env = dict(os.environ)
env.pop("LLAMA_API_KEY", None)
subprocess.Popen([sys.executable, ROUTER], creationflags=flags,
                 close_fds=True, cwd=HERE, env=env,
                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

for _ in range(20):
    if alive():
        print("router: запущен на 127.0.0.1:18080")
        raise SystemExit(0)
    time.sleep(0.5)

print("router: не поднялся за 10 секунд, смотрите logs/router-*.jsonl рядом со скриптом")
raise SystemExit(0)
