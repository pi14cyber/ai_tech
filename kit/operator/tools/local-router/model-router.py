#!/usr/bin/env python3
"""Локальный роутер моделей llama.cpp для Qwen Code.

Слушает http://127.0.0.1:18080 и притворяется llama.cpp-сервером, у которого
есть все модели из ~/.qwen/models.json. На первый запрос к модели, которой нет
в памяти, роутер проверяет бюджеты (VRAM/RAM), при нехватке гасит СВОИ
простаивающие серверы, поднимает нужный llama-server, ждёт /health и
пробрасывает запрос.

Чужие процессы роутер не трогает: если на порту профиля уже отвечает сервер с
тем же alias (например, запущенный руками), он просто используется.

Порты бэкендов отдаются на /backends, чтобы синхронизация меню не добавляла их
повторно рядом с моделями роутера.

Переменные окружения:
  ROUTER_PORT   порт роутера (по умолчанию 18080)
  ROUTER_TTL    секунды простоя до выгрузки своей модели (по умолчанию 900)
"""
from __future__ import annotations

import ctypes
import json
import os
import subprocess
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
QWEN_DIR = os.environ.get("LOCAL_ROUTER_DIR", HERE)
CONFIG = os.environ.get("LOCAL_ROUTER_MODELS", os.path.join(QWEN_DIR, "models.json"))
LOG_DIR = os.environ.get("LOCAL_ROUTER_LOG_DIR", os.path.join(QWEN_DIR, "logs"))
EXE = os.environ.get("LOCAL_ROUTER_LLAMA", r"C:\llama\llama-server.exe")
WORK = os.path.dirname(EXE)
PORT = int(os.environ.get("ROUTER_PORT", "18080"))
TTL = int(os.environ.get("ROUTER_TTL", "900"))
# Неприкосновенный запас RAM: после запуска модели должно остаться не меньше.
RESERVE_MB = int(os.environ.get("ROUTER_RESERVE_MB", "4000"))
# Порог тревоги: ниже него сторож начинает гасить свои модели (запас минус 1 ГБ).
LOW_RAM_MB = int(os.environ.get("ROUTER_LOW_RAM_MB", str(RESERVE_MB - 1000)))

LOCK = threading.Lock()
OWNED: dict[str, dict] = {}          # alias -> {"proc", "port", "used"}
ACTIVE: dict[str, int] = {}          # alias -> число активных запросов
JOB = None                           # Windows Job Object для дочерних процессов
LAST_ERROR: dict[str, str] = {}
LOADING: dict[str, dict] = {}
CANCEL: dict[str, threading.Event] = {}
STREAMS: dict[str, object] = {}    # alias -> live upstream response for cancel/disconnect
CALIBRATION_FILE = os.environ.get("LOCAL_ROUTER_CALIBRATION", os.path.join(os.path.dirname(os.path.abspath(__file__)), "calibration.json"))
# Explicit recipes override auto-discovered files when a model needs another
# binary or extra flags; catalog_registry.py filters auxiliary weights.
RECIPES_FILE = os.environ.get("LOCAL_ROUTER_RECIPES", os.path.join(HERE, "installed-recipes.json"))
AUTO_EXE = os.environ.get("LOCAL_ROUTER_AUTO_EXE", r"C:\llama-b13368-test\llama-server.exe")
CATALOG_TTL_SEC = float(os.environ.get("LOCAL_ROUTER_CATALOG_TTL", "30"))
_CATALOG_CACHE: dict = {"at": 0.0, "profiles": [], "invalid": []}
PREVIOUS: dict[str, str] = {}       # alias being loaded -> model evicted for it

from catalog_registry import build_catalog, load_json, roots_from_env  # noqa: E402


def calibrated_target_mb(alias: str, fallback: float) -> float:
    try:
        with open(CALIBRATION_FILE, encoding="utf-8") as fh:
            saved = json.load(fh).get("observedPeakMb", {}).get(alias)
        if saved and float(saved) > 0:
            return float(saved)
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return fallback


def remember_peak_mb(alias: str, measured_mb: float) -> None:
    """Уточнять цель по фактически измеренному пику после успешной загрузки."""
    try:
        data = {}
        if os.path.isfile(CALIBRATION_FILE):
            with open(CALIBRATION_FILE, encoding="utf-8") as fh:
                data = json.load(fh)
        peaks = data.setdefault("observedPeakMb", {})
        peaks[alias] = round(max(float(peaks.get(alias) or 0), float(measured_mb)), 1)
        data["updatedBy"] = "model-router measured memory footprint"
        with open(CALIBRATION_FILE, "w", encoding="utf-8", newline="\n") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
    except (OSError, ValueError, TypeError):
        pass


def note(alias: str, phase: str, detail: str = "", **extra) -> None:
    """Реальное состояние операции с моделью для /status и прогресса оператора."""
    rec = {"alias": alias, "phase": phase, "detail": detail,
           "updatedAt": time.time(), **extra}
    LOADING[alias] = rec
    log("phase", alias=alias, phase=phase, detail=detail, **extra)


def log(event: str, **data) -> None:
    try:
        os.makedirs(LOG_DIR, exist_ok=True)
        path = os.path.join(LOG_DIR, "router-" + time.strftime("%Y%m%d") + ".jsonl")
        rec = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "event": event}
        rec.update(data)
        with open(path, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False,
                                separators=(",", ":")) + "\n")
    except OSError:
        pass


def reload_catalog() -> list[dict]:
    """Merge tuned profiles, special-runtime recipes and installed weights."""
    base = load_json(CONFIG, [])
    recipes = load_json(RECIPES_FILE, [])
    merged, invalid = build_catalog(
        base if isinstance(base, list) else [],
        recipes if isinstance(recipes, list) else [],
        roots=roots_from_env(),
        special_exe=AUTO_EXE,
    )
    _CATALOG_CACHE.update(at=time.time(), profiles=merged, invalid=invalid)
    return merged


def profiles() -> list[dict]:
    if not _CATALOG_CACHE["profiles"] or time.time() - _CATALOG_CACHE["at"] >= CATALOG_TTL_SEC:
        reload_catalog()
    return _CATALOG_CACHE["profiles"]


def by_alias(alias: str) -> dict | None:
    for p in profiles():
        if p["alias"] == alias:
            return p
    return None


def http_json(url: str, timeout: float = 3) -> dict | None:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (OSError, ValueError, urllib.error.URLError):
        return None


def served_aliases(port: int) -> list[str]:
    data = http_json(f"http://127.0.0.1:{port}/v1/models", timeout=2)
    return [str(m["id"]) for m in (data or {}).get("data", []) if m.get("id")]


def free_vram_mb() -> int:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.total,memory.used",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=10,
            creationflags=0x08000000).stdout
    except (OSError, subprocess.SubprocessError):
        return 0
    total = used = 0
    for line in out.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) >= 2 and parts[0].isdigit():
            total += int(parts[0])
            used += int(parts[1])
    return max(0, total - used)


class MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]


def free_ram_mb() -> int:
    stat = MEMORYSTATUSEX()
    stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
        return 0
    return int(stat.ullAvailPhys / (1024 * 1024))


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.c_ulong), ("PageFaultCount", ctypes.c_ulong),
        ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def process_memory_metrics(proc) -> dict:
    """Реальные счётчики памяти дочернего llama-server, МиБ."""
    try:
        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        if ctypes.windll.psapi.GetProcessMemoryInfo(int(proc._handle), ctypes.byref(counters), counters.cb):
            mib = 1024 * 1024
            return {
                "workingSetMb": round(counters.WorkingSetSize / mib, 1),
                "peakWorkingSetMb": round(counters.PeakWorkingSetSize / mib, 1),
                "privateCommitMb": round(counters.PagefileUsage / mib, 1),
                "peakPrivateCommitMb": round(counters.PeakPagefileUsage / mib, 1),
            }
    except Exception:
        pass
    return {"workingSetMb": 0.0, "peakWorkingSetMb": 0.0, "privateCommitMb": 0.0, "peakPrivateCommitMb": 0.0}


def vram_used_mb() -> int:
    """Фактически занятая VRAM всех процессов по данным NVIDIA, МиБ."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5, creationflags=0x08000000).stdout
        return sum(int(line.strip()) for line in out.splitlines() if line.strip().isdigit())
    except (OSError, subprocess.SubprocessError, ValueError):
        return 0


def budget(prof: dict) -> tuple[int, int, int]:
    need = int(prof["peak_mb"])
    free_v = free_vram_mb()
    free_r = free_ram_mb()
    return need, free_v, free_r


def fits(need: int, free_v: int, free_r: int, allow_spill: bool) -> bool:
    """Считать бюджет так, чтобы после запуска осталось RESERVE_MB свободной RAM.

    Модель без allow_spill должна целиком поместиться в свободную VRAM.
    Модели с allow_spill разрешено подселять в RAM, но запас RESERVE_MB
    (по умолчанию 4 ГБ) не тратится никогда.
    """
    if not allow_spill:
        return need + 500 <= free_v and free_r >= RESERVE_MB
    spill = max(0, need - free_v)
    return spill + RESERVE_MB <= free_r


def unload(alias: str, reason: str) -> bool:
    """Выгрузить свою модель. Активную не трогаем: запрос оборвётся."""
    if ACTIVE.get(alias):
        log("unload_skipped", alias=alias, reason=reason,
            active=ACTIVE[alias])
        return False
    entry = OWNED.pop(alias, None)
    if not entry:
        return False
    proc = entry["proc"]
    try:
        proc.kill()
        proc.wait(timeout=20)
    except Exception:
        pass
    # /status is a live view, not a history of past successes. Keeping a
    # removed process as phase=ready made the HUD claim two models were loaded.
    LOADING.pop(alias, None)
    PREVIOUS.pop(alias, None)
    log("unload", alias=alias, reason=reason, pid=entry.get("pid"))
    return True


def unload_idle(except_alias: str | None = None) -> list[str]:
    now = time.time()
    gone = []
    for alias, entry in list(OWNED.items()):
        if alias == except_alias:
            continue
        if now - entry["used"] > TTL:
            unload(alias, "ttl")
            gone.append(alias)
    return gone


def unload_others(alias: str, min_idle: int = 120) -> list[str]:
    """Освободить карты от СВОИХ простаивающих моделей под большую модель.

    qwen4-35b не влезает в VRAM целиком, поэтому её старт должен убирать
    соседей: иначе три сервера делят память и оперативка уходит в ноль.
    Модель, к которой обращались последние min_idle секунд, не трогается.
    """
    now = time.time()
    gone = []
    for other, entry in list(OWNED.items()):
        if other == alias:
            continue
        if now - entry["used"] >= min_idle:
            unload(other, "space_for_" + alias)
            gone.append(other)
    return gone


class _IO_COUNTERS(ctypes.Structure):
    _fields_ = [("ReadOperationCount", ctypes.c_uint64),
                ("WriteOperationCount", ctypes.c_uint64),
                ("OtherOperationCount", ctypes.c_uint64),
                ("ReadTransferCount", ctypes.c_uint64),
                ("WriteTransferCount", ctypes.c_uint64),
                ("OtherTransferCount", ctypes.c_uint64)]


class _BASIC_LIMITS(ctypes.Structure):
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64),
                ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", ctypes.c_uint32),
                ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t),
                ("ActiveProcessLimit", ctypes.c_uint32),
                ("Affinity", ctypes.c_size_t),
                ("PriorityClass", ctypes.c_uint32),
                ("SchedulingClass", ctypes.c_uint32)]


class _EXTENDED_LIMITS(ctypes.Structure):
    _fields_ = [("BasicLimitInformation", _BASIC_LIMITS),
                ("IoInfo", _IO_COUNTERS),
                ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t)]


def make_job() -> None:
    """Job Object с KILL_ON_JOB_CLOSE: дети умирают вместе с роутером."""
    global JOB
    try:
        kernel32 = ctypes.windll.kernel32
        JOB = kernel32.CreateJobObjectW(None, None)
        info = _EXTENDED_LIMITS()
        info.BasicLimitInformation.LimitFlags = 0x2000
        kernel32.SetInformationJobObject(JOB, 9, ctypes.byref(info),
                                         ctypes.sizeof(info))
        log("job_ready", job=bool(JOB))
    except Exception as exc:
        JOB = None
        log("job_failed", error=str(exc))


def join_job(proc) -> None:
    if not JOB:
        return
    try:
        ctypes.windll.kernel32.AssignProcessToJobObject(
            JOB, int(proc._handle))
    except Exception:
        pass


def backend_error_tail(path: str, max_lines: int = 5, max_chars: int = 900) -> str:
    """Last meaningful lines of a failed backend's own log for the user/HUD."""
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            lines = [line.strip() for line in handle if line.strip()]
        text = " | ".join(lines[-max_lines:])
        return text[-max_chars:]
    except OSError:
        return ""


def start(prof: dict) -> tuple[int | None, str]:
    alias = prof["alias"]
    exe = prof.get("exe") or EXE
    cmd = [exe, "-m", prof["model"], "--alias", alias, "--jinja",
           "-c", str(prof["ctx"]), "--host", "127.0.0.1",
           "--port", str(prof["port"])] + list(prof.get("args") or [])
    if prof.get("mmproj"):
        cmd += ["--mmproj", prof["mmproj"]]
    if prof.get("lora"):
        cmd += ["--lora", prof["lora"]]
    os.makedirs(LOG_DIR, exist_ok=True)
    logfile = open(os.path.join(LOG_DIR, f"router-{alias}.log"), "w",
                   encoding="utf-8", errors="replace")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    child_env = {**os.environ, **(prof.get("env") or {})}
    child_env.pop("LLAMA_API_KEY", None)
    exe_dir = os.path.dirname(os.path.abspath(exe))
    child_env["PATH"] = exe_dir + os.pathsep + child_env.get("PATH", "")
    vram_before = vram_used_mb()
    proc = subprocess.Popen(cmd, cwd=prof.get("cwd") or exe_dir or WORK, stdout=logfile,
                            stderr=subprocess.STDOUT, creationflags=flags,
                            env=child_env)
    join_job(proc)
    log("start", alias=alias, pid=proc.pid, port=prof["port"], exe=exe)
    note(alias, "waiting_ready", "llama-server запущен, жду готовности модели",
         pid=proc.pid, port=prof["port"])
    cancel_ev = CANCEL.get(alias)
    started = time.time()
    timeout_sec = int(prof.get("timeoutSec") or 300)
    target_mb = max(1.0, calibrated_target_mb(alias, float(prof.get("peak_mb") or 0)))
    last_measured = -1.0
    while time.time() - started < timeout_sec:
        if cancel_ev is not None and cancel_ev.is_set():
            try:
                proc.kill()
            except Exception:
                pass
            note(alias, "cancelled", "Загрузка остановлена хозяином", pid=proc.pid, port=prof["port"])
            return None, "cancelled"
        if proc.poll() is not None:
            code = proc.poll()
            tail = backend_error_tail(os.path.join(LOG_DIR, f"router-{alias}.log"))
            message = f"сервер {alias} завершился при запуске (код {code})"
            if tail:
                message += ": " + tail
            log("start_failed", alias=alias, exitCode=code, tail=tail)
            note(alias, "error", message, pid=proc.pid, port=prof["port"], exitCode=code)
            return None, message
        mem = process_memory_metrics(proc)
        vram_delta = max(0, vram_used_mb() - vram_before)
        # Композитный фактический след загрузки: резидентная память процесса
        # (включая mmap-страницы GGUF), его личный commit и прирост VRAM.
        # Берём максимум из RAM-метрик, чтобы не считать private дважды, и
        # отдельно учитываем VRAM, куда llama-server выгружает слои модели.
        ram_mb = max(float(mem["workingSetMb"]), float(mem["privateCommitMb"]))
        loaded_mb = round(ram_mb + float(vram_delta), 1)
        if loaded_mb != last_measured:
            last_measured = loaded_mb
            pct = round(min(99.0, max(0.0, loaded_mb * 100.0 / target_mb)), 1) if target_mb else None
            note(alias, "waiting_ready",
                 f"Загрузка весов: {loaded_mb:.0f} из {target_mb:.0f} МБ следа · RAM {ram_mb:.0f} МБ · VRAM +{vram_delta} МБ",
                 pid=proc.pid, port=prof["port"], loadedMb=loaded_mb,
                 targetMb=target_mb, percent=pct, elapsedSec=round(time.time() - started, 1),
                 workingSetMb=mem["workingSetMb"], privateCommitMb=mem["privateCommitMb"],
                 vramDeltaMb=vram_delta, peakWorkingSetMb=mem["peakWorkingSetMb"],
                 measurement="composite_working_set_private_commit_vram")
        try:
            with urllib.request.urlopen(
                    f"http://127.0.0.1:{prof['port']}/health",
                    timeout=2) as resp:
                if resp.status == 200:
                    OWNED[alias] = {"proc": proc, "port": prof["port"],
                                    "used": time.time(), "pid": proc.pid}
                    log("ready", alias=alias, seconds=round(time.time() - started, 1))
                    final_mem = process_memory_metrics(proc)
                    final_vram = max(0, vram_used_mb() - vram_before)
                    final_ram = max(float(final_mem["workingSetMb"]), float(final_mem["privateCommitMb"]))
                    final_loaded = round(final_ram + float(final_vram), 1)
                    peak_seen = round(max(last_measured, final_loaded), 1)
                    if peak_seen > 0:
                        remember_peak_mb(alias, peak_seen)
                    note(alias, "ready", "Модель загружена и готова",
                         pid=proc.pid, port=prof["port"],
                         elapsedSec=round(time.time() - started, 1),
                         loadedMb=peak_seen, targetMb=target_mb, percent=100.0,
                         workingSetMb=final_mem["workingSetMb"], privateCommitMb=final_mem["privateCommitMb"],
                         vramDeltaMb=final_vram, measurement="composite_working_set_private_commit_vram")
                    return prof["port"], ""
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(1)
    proc.kill()
    try:
        proc.wait(timeout=10)
    except Exception:
        pass
    tail = backend_error_tail(os.path.join(LOG_DIR, f"router-{alias}.log"))
    message = f"сервер {alias} не поднялся за {timeout_sec} с"
    if tail:
        message += ": " + tail
    log("start_timeout", alias=alias, timeoutSec=timeout_sec, tail=tail)
    note(alias, "error", message)
    return None, message


def ensure(alias: str) -> tuple[int | None, str]:
    prof = by_alias(alias)
    if prof is None:
        return None, f"модель {alias} не описана в {CONFIG}"
    with LOCK:
        if alias in OWNED and OWNED[alias]["proc"].poll() is None:
            OWNED[alias]["used"] = time.time()
            return OWNED[alias]["port"], ""
        if alias in OWNED:
            OWNED.pop(alias, None)
        # уже работающий сервер с тем же именем — используем, не запускаем второй
        if alias in served_aliases(prof["port"]):
            log("reuse", alias=alias, port=prof["port"])
            note(alias, "ready", "Используется уже работающий сервер", port=prof["port"])
            return prof["port"], ""
        CANCEL[alias] = threading.Event()
        note(alias, "checking_memory", "Проверяю свободную видеопамять и RAM", port=prof["port"])
        need, free_v, free_r = budget(prof)
        allow_spill = bool(prof.get("allow_spill"))
        # The router owns local inference for the voice operator: one selected
        # model replaces the previously selected one. Do not keep two models
        # resident just because the TTL has not expired — that exhausted both
        # GPUs and made the second model thrash or fail to load. Never kill an
        # in-flight model request; refuse clearly and let the caller retry.
        busy_others = [other for other in OWNED if other != alias and ACTIVE.get(other)]
        if busy_others:
            msg = ("Сначала завершается запрос к уже выбранной модели: "
                   + ", ".join(busy_others) + ". Повторите выбор после его завершения.")
            LAST_ERROR[alias] = msg
            log("replace_busy", alias=alias, others=busy_others)
            note(alias, "error", msg, port=prof["port"])
            return None, msg
        gone = unload_others(alias, min_idle=0)
        if gone:
            PREVIOUS[alias] = gone[-1]
            log("unloaded_for", alias=alias, others=gone)
            note(alias, "unloading", "Выгружаю предыдущую модель: " + ", ".join(gone), port=prof["port"])
            time.sleep(2)
            need, free_v, free_r = budget(prof)
        if not fits(need, free_v, free_r, allow_spill):
            busy = ", ".join("%s (%s)" % (a, e["port"]) for a, e in OWNED.items())
            msg = (f"для {alias} нужно {need // 1024} ГБ видеопамяти целиком, "
                   f"свободно {free_v // 1024} ГБ VRAM и {free_r // 1024} ГБ RAM. "
                   f"Роутер держит: {busy or 'ничего'}. "
                   f"Остановите лишние модели и повторите запрос.")
            LAST_ERROR[alias] = msg
            log("refuse", alias=alias, need=need, free_vram=free_v, free_ram=free_r)
            note(alias, "error", msg, port=prof["port"])
            return None, msg
        if CANCEL.get(alias) is not None and CANCEL[alias].is_set():
            note(alias, "cancelled", "Загрузка остановлена хозяином", port=prof["port"])
            return None, "cancelled"
        note(alias, "launching", "Запускаю llama-server для модели", port=prof["port"])
        port, err = start(prof)
        if port:
            LAST_ERROR.pop(alias, None)
            PREVIOUS.pop(alias, None)
        elif err:
            note(alias, "error", err, port=prof["port"])
        return port, err


def ram_guard() -> list[str]:
    """Держать RESERVE_MB свободной RAM: гасить свои модели от самой давней."""
    gone = []
    while free_ram_mb() < RESERVE_MB and OWNED:
        victim = min(OWNED, key=lambda a: OWNED[a]["used"])
        unload(victim, "ram_guard")
        gone.append(victim)
        time.sleep(2)
    return gone


def idle_loop() -> None:
    while True:
        time.sleep(15)
        with LOCK:
            try:
                unload_idle()
                if free_ram_mb() < LOW_RAM_MB:
                    freed = ram_guard()
                    if freed:
                        log("ram_guard", freed=freed, free_ram=free_ram_mb())
            except Exception:
                pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def send_json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/health":
            return self.send_json(200, {"status": "ok",
                                        "free_ram_mb": free_ram_mb(),
                                        "reserve_mb": RESERVE_MB,
                                        "running": sorted(OWNED)})
        if path == "/status":
            return self.send_json(200, {
                "ok": True, "running": sorted(OWNED),
                "models": {alias: dict(info) for alias, info in LOADING.items()},
                "catalog": {
                    "total": len(profiles()),
                    "discovered": [p["alias"] for p in profiles() if p.get("source") == "discovered"],
                    "special": [p["alias"] for p in profiles() if p.get("source") == "recipe"],
                    "invalid": list(_CATALOG_CACHE["invalid"]),
                },
            })
        if path == "/backends":
            return self.send_json(200, {"ports": [p["port"] for p in profiles()]})
        if path == "/v1/models":
            now = int(time.time())
            data = []
            for p in profiles():
                ctx = p["ctx"]
                data.append({"id": p["alias"], "object": "model",
                             "created": now, "owned_by": "llamacpp",
                             "context_length": ctx,
                             "max_model_len": ctx,
                             "meta": {"n_ctx": ctx,
                                      "n_ctx_train": p.get("ctx_train", ctx),
                                      "display_name": p.get("displayName") or p["alias"],
                                      "runtime": os.path.basename(p.get("exe") or EXE),
                                      "source": p.get("source") or "tuned"}})
            return self.send_json(200, {"object": "list", "data": data})
        if path == "/props":
            ctx = max(p["ctx"] for p in profiles())
            return self.send_json(200, {
                "default_generation_settings": {"n_ctx": ctx},
                "router": "model-router",
                "backends": [p["port"] for p in profiles()],
                "models": [p["alias"] for p in profiles()]})
        return self.send_json(404, {"error": "not found"})

    def do_POST(self):
        path = self.path.split("?")[0]
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length)
        try:
            payload = json.loads(body or b"{}")
        except ValueError:
            return self.send_json(400, {"error": "тело запроса не JSON"})
        if path == "/unload":
            alias = str(payload.get("alias") or "*")
            if alias in ("", "*", "all"):
                gone = [a for a in list(OWNED) if unload(a, "unload_api")]
            else:
                gone = [alias] if unload(alias, "unload_api") else []
            return self.send_json(200, {"unloaded": gone, "running": sorted(OWNED)})
        if path == "/cancel":
            alias = str(payload.get("alias") or "")
            ev = CANCEL.get(alias)
            if ev is not None:
                ev.set()
            live = STREAMS.get(alias)
            if live is not None:
                # Client timeout/cancel must cancel generation on llama-server,
                # otherwise an abandoned request can keep decoding for minutes
                # while TTL unload is refused because ACTIVE is still nonzero.
                try:
                    live.close()
                except Exception:
                    pass
                log("cancel_stream", alias=alias)
                note(alias, "cancelling", "Останавливаю текущий запрос к модели", port=(by_alias(alias) or {}).get("port"))
                return self.send_json(200, {"ok": True, "cancelled": True, "active": True, "alias": alias})
            if alias in LOADING and LOADING[alias].get("phase") in ("checking_memory", "unloading", "launching", "waiting_ready"):
                note(alias, "cancelling", "Останавливаю загрузку модели по команде оператора")
                return self.send_json(200, {"ok": True, "cancelled": True, "alias": alias})
            return self.send_json(200, {"ok": True, "cancelled": False, "alias": alias})
        if path not in ("/v1/chat/completions", "/v1/completions"):
            return self.send_json(404, {"error": "not found"})
        alias = str(payload.get("model") or "")
        port, err = ensure(alias)
        if port is None:
            if err == "cancelled":
                return self.send_json(499, {"error": {"message": "Загрузка модели отменена хозяином", "type": "cancelled", "model": alias}})
            # The selected replacement failed. Keep the operator usable: bring
            # back the model that was evicted for it wherever possible. The
            # original error is preserved and returned even after restoration.
            fallback = PREVIOUS.get(alias)
            if fallback and fallback != alias and not err.startswith("Сначала завершается запрос"):
                log("restore_previous", alias=alias, previous=fallback, afterError=err[:300])
                restored, restore_error = ensure(fallback)
                if restored:
                    err += f". Предыдущая модель {fallback} восстановлена."
                else:
                    err += f". Не удалось восстановить предыдущую модель {fallback}: {restore_error}"
            return self.send_json(503, {"error": {"message": err,
                                                 "type": "model_load_error",
                                                 "model": alias}})
        ACTIVE[alias] = ACTIVE.get(alias, 0) + 1
        try:
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}{path}", data=body,
                headers={"Content-Type": "application/json"})
            try:
                resp = urllib.request.urlopen(req, timeout=1800)
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", "replace")
                return self.send_json(exc.code, {"error": {
                    "message": detail, "type": "backend"}})
            except (OSError, urllib.error.URLError) as exc:
                return self.send_json(502, {"error": {
                    "message": f"бэкенд {alias} не ответил: {exc}",
                    "type": "backend"}})
            STREAMS[alias] = resp
            self.send_response(resp.status)
            self.send_header("Content-Type",
                             resp.headers.get("Content-Type",
                                              "application/json"))
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            try:
                while True:
                    # read1 returns as soon as bytes are available, so SSE is
                    # forwarded promptly and a broken client pipe is noticed
                    # early instead of after an 8-KiB accumulation.
                    reader = getattr(resp, "read1", resp.read)
                    chunk = reader(1024)
                    if not chunk:
                        break
                    self.wfile.write(b"%X\r\n" % len(chunk) + chunk + b"\r\n")
                    self.wfile.flush()
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError,
                    ConnectionAbortedError, OSError):
                log("stream_closed", alias=alias, reason="client_disconnected_or_cancelled")
            finally:
                if STREAMS.get(alias) is resp:
                    STREAMS.pop(alias, None)
                try:
                    resp.close()
                except Exception:
                    pass
        finally:
            ACTIVE[alias] = max(0, ACTIVE.get(alias, 1) - 1)
            if alias in OWNED:
                OWNED[alias]["used"] = time.time()


def main() -> int:
    make_job()
    threading.Thread(target=idle_loop, daemon=True).start()
    log("boot", port=PORT, models=[p["alias"] for p in profiles()], ttl=TTL)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"router on http://127.0.0.1:{PORT}, ttl={TTL}s", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
