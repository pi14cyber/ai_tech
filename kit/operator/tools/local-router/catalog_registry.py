#!/usr/bin/env python3
"""Build the operator's local-model catalog from installed weights.

The hand-maintained ``models.json`` contains tuned profiles. This module adds
profiles for every other complete, primary GGUF found in the known model
stores. Explicit recipes may override a discovered file when it needs a
different binary or non-default launch arguments (for example PR32767 MTP).

Discovery is intentionally conservative: projectors, LoRA adapters, n-gram
tables, DFlash/draft/MTP auxiliary files, incomplete shard sets and the STT
model are not chat models and are never offered in the operator selector.
"""
from __future__ import annotations

import json
import os
import re
import hashlib
from dataclasses import dataclass


DEFAULT_ROOTS = (
    r"C:\Models",
    r"C:\llama\models",
    r"F:\Models",
    r"F:\magnitude-models",
)
DEFAULT_SPECIAL_EXE = r"C:\llama-b13368-test\llama-server.exe"
DEFAULT_AUTO_PORT = 8120

_SHARD_RE = re.compile(r"^(?P<base>.+)-(?P<index>\d{5})-of-(?P<total>\d{5})\.gguf$", re.I)
_AUX_RE = re.compile(
    r"(?:^mmproj|mmproj[-_.]|(?:^|[-_.])(?:ngram|dflash\d*|draft(?:er)?|lilicorr)(?:[-_.]|$)"
    r"|[-_.]mtp[-_.](?:q|bf|f|i)|(?:^|[-_.])mmproj(?:[-_.]|$))",
    re.I,
)
_EXCLUDED_PARTS = {"gigaam", ".locks", ".git", "__pycache__", "node_modules"}


@dataclass
class Candidate:
    model: str
    size_bytes: int
    display_name: str

    def as_dict(self) -> dict:
        return {"model": self.model, "sizeBytes": self.size_bytes, "displayName": self.display_name}


def _key(path: str) -> str:
    return os.path.normcase(os.path.realpath(os.path.abspath(path)))


def _display(path: str) -> str:
    name = os.path.basename(path)
    if _SHARD_RE.match(name):
        name = _SHARD_RE.match(name).group("base")
    else:
        name = os.path.splitext(name)[0]
    return name.replace("_", " ").replace("-", " ").strip()


def _alias(path: str) -> str:
    name = os.path.basename(path)
    match = _SHARD_RE.match(name)
    if match:
        name = match.group("base")
    else:
        name = os.path.splitext(name)[0]
    slug = re.sub(r"[^a-z0-9.+]+", "-", name.lower()).strip("-")
    slug = re.sub(r"-+", "-", slug)[:56].rstrip("-")
    return slug or "local-model"


def discover_candidates(roots=DEFAULT_ROOTS, excluded_models=(), min_bytes: int = 500 * 1024 * 1024) -> tuple[list[Candidate], list[dict]]:
    """Return complete primary GGUF files and a machine-readable exclusion log."""
    excluded = {_key(path) for path in excluded_models}
    found: list[Candidate] = []
    skipped: list[dict] = []
    seen: set[str] = set()
    for root in roots:
        if not root or not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(d for d in dirnames if d.lower() not in _EXCLUDED_PARTS)
            lower_files = {name.lower(): name for name in filenames}
            for filename in sorted(filenames):
                if not filename.lower().endswith(".gguf"):
                    continue
                full = os.path.join(dirpath, filename)
                key = _key(full)
                if key in excluded or key in seen:
                    continue
                if _AUX_RE.search(filename):
                    skipped.append({"path": full, "reason": "component"})
                    continue
                shard = _SHARD_RE.match(filename)
                size = 0
                if shard:
                    if shard.group("index") != "00001":
                        continue
                    total = int(shard.group("total"))
                    complete = True
                    for idx in range(1, total + 1):
                        expected = f"{shard.group('base')}-{idx:05d}-of-{total:05d}.gguf"
                        actual = lower_files.get(expected.lower())
                        if not actual:
                            complete = False
                            break
                        size += os.path.getsize(os.path.join(dirpath, actual))
                    if not complete:
                        skipped.append({"path": full, "reason": "incomplete_shards"})
                        continue
                else:
                    size = os.path.getsize(full)
                if size < min_bytes:
                    skipped.append({"path": full, "reason": "too_small"})
                    continue
                seen.add(key)
                found.append(Candidate(model=full, size_bytes=size, display_name=_display(full)))
    found.sort(key=lambda item: (_alias(item.model), _key(item.model)))
    return found, skipped


def _normalise(path: str) -> str:
    return os.path.normpath(os.path.abspath(path))


def _validate_profile(profile: dict) -> str:
    for field in ("alias", "model", "ctx", "port", "peak_mb"):
        if profile.get(field) in (None, ""):
            return "missing_" + field
    if not os.path.isfile(profile["model"]):
        return "model_missing"
    exe = profile.get("exe") or ""
    if exe and not os.path.isfile(exe):
        return "runtime_missing"
    return ""


def _auto_profile(candidate: Candidate, port: int, exe: str) -> dict:
    size_mb = candidate.size_bytes / (1024 * 1024)
    # Conservative load estimate: weights + KV/compute overhead. After the
    # first load model-router replaces it with the actually measured peak.
    peak_mb = int(round(size_mb * 1.35 + 2048))
    return {
        "alias": _alias(candidate.model),
        "model": _normalise(candidate.model),
        "ctx": 32768,
        "port": port,
        "peak_mb": peak_mb,
        "allow_spill": candidate.size_bytes >= 12 * 1024**3,
        "exe": exe,
        "timeoutSec": 600,
        "args": ["-ngl", "99", "-np", "1"],
        "source": "discovered",
        "displayName": candidate.display_name,
        "sizeBytes": candidate.size_bytes,
    }


def build_catalog(base: list[dict], recipes: list[dict] | None = None,
                  roots=DEFAULT_ROOTS, special_exe: str = DEFAULT_SPECIAL_EXE,
                  auto_port: int = DEFAULT_AUTO_PORT, min_bytes: int = 500 * 1024 * 1024) -> tuple[list[dict], list[dict]]:
    """Merge tuned profiles, explicit special recipes and installed weights.

    Returns (profiles, invalid). Invalid profiles are never advertised.
    Explicit recipes override base profiles with the same alias, while a
    recipe for an already configured weight replaces its automatic entry.
    """
    merged: dict[str, dict] = {}
    invalid: list[dict] = []
    ordered = [(item, "tuned") for item in (base or [])] + [(item, "recipe") for item in (recipes or [])]
    for profile, default_source in ordered:
        item = dict(profile)
        alias = str(item.get("alias") or "").strip()
        if not alias:
            invalid.append({"alias": "", "reason": "missing_alias", "source": item.get("source", "")})
            continue
        item["alias"] = alias
        if "source" not in item:
            item["source"] = default_source
        problem = _validate_profile(item)
        if problem:
            invalid.append({"alias": alias, "reason": problem})
            continue
        merged[alias.lower()] = item
    known_models = {_key(item["model"]) for item in merged.values()}
    candidates, _ = discover_candidates(roots, known_models, min_bytes=min_bytes)
    used_ports = {int(item["port"]) for item in merged.values()}
    next_port = max(auto_port, max(used_ports or {0}) + 1)
    used_aliases = set(merged)
    for candidate in candidates:
        alias = _alias(candidate.model)
        if alias.lower() in used_aliases:
            short = hashlib.sha1(_key(candidate.model).encode("utf-8")).hexdigest()[:4]
            alias = f"{alias}-{short}"
        while next_port in used_ports:
            next_port += 1
        profile = _auto_profile(candidate, next_port, special_exe)
        profile["alias"] = alias
        problem = _validate_profile(profile)
        if problem:
            invalid.append({"alias": alias, "reason": problem})
            continue
        next_port += 1
        used_ports.add(int(profile["port"]))
        used_aliases.add(alias.lower())
        merged[alias.lower()] = profile
    return list(merged.values()), invalid


def load_json(path: str, default):
    try:
        with open(path, encoding="utf-8-sig") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return default


def roots_from_env(raw: str | None = None) -> tuple[str, ...]:
    raw = os.environ.get("LOCAL_ROUTER_ROOTS", "") if raw is None else raw
    return tuple(part.strip() for part in raw.split(os.pathsep) if part.strip()) or DEFAULT_ROOTS
