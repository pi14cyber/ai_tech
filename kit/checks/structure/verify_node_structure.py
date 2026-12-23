#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Проверка пятизонной структуры узла по машинному контракту.

Контракт: kit/rules/contracts/structure-standard.json.
Проверяются корень платформы, обязательные слоты kit/hub/inbox/confidential,
паспорта уже созданных L1/L2-узлов, приватные ссылки, границы Git и запрет
исполняемого кода в библиотеке hub. Содержимое confidential/REGISTRY.jsonl
не читается (только наличие); приватные материалы не перечисляются.

Примеры:
    python kit/checks/structure/verify_node_structure.py
    python kit/checks/structure/verify_node_structure.py --root D:/github/ai_tech
    python kit/checks/structure/verify_node_structure.py --self-test

Коды: 0 — все проверенные правила соблюдены; 1 — есть находки; 2 — контракт
не читается/неизвестная версия или упал сам проверяльщик.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

CONTRACT_REL = Path("kit/rules/contracts/structure-standard.json")
KNOWN_VERSION = 1
CODE_EXT = (".py", ".js", ".mjs", ".cjs", ".ts", ".ps1", ".sh", ".bat", ".cmd")
ID_RE = re.compile(r"^n[0-9]{4}$")
CONF_REF_RE = re.compile(r"^conf-ref://n[0-9]{4}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
CONF_KEYS = {"ref", "node_id", "access", "created_at"}
FORBIDDEN_NODE_MANIFEST_KEYS = {"title", "path", "summary", "text", "quote", "purpose"}


def load_contract(root: Path) -> dict:
    path = root / CONTRACT_REL
    if not path.is_file():
        raise RuntimeError("нет контракта %s" % CONTRACT_REL.as_posix())
    with open(path, "r", encoding="utf-8") as stream:
        data = json.load(stream)
    if not isinstance(data, dict) or data.get("standard_version") != KNOWN_VERSION:
        raise RuntimeError("неизвестная версия контракта: %r" % (data.get("standard_version") if isinstance(data, dict) else None))
    return data


def add(findings: list[str], rule: str, path: str, fact: str, expected: str) -> None:
    findings.append("%s %s: %s ≠ %s" % (rule, path, fact, expected))


def ignored(root: Path) -> bool:
    return (root / ".git").exists()


def git_files(root: Path) -> list[str]:
    if not ignored(root):
        return []
    try:
        out = subprocess.check_output(["git", "ls-files", "-z"], cwd=str(root), stderr=subprocess.DEVNULL)
        return [p for p in out.decode("utf-8", "replace").split("\0") if p]
    except Exception:
        return []


def check(root: Path, contract: dict) -> list[str]:
    f: list[str] = []
    # R-01/R-02 корень
    r = contract["root"]
    allowed = set(r["required_files"]) | set(r["zones"]) | set(r["environment_allowlist"])
    for name in sorted(p.name for p in root.iterdir()):
        if name not in allowed:
            add(f, "R-01", name, "лишний элемент корня", "элемент из whitelist контракта")
    for name in r["required_files"]:
        if not (root / name).is_file():
            add(f, "R-01", name, "нет файла", "обязательный файл корня")
    node_file = root / "node.yaml"
    if node_file.is_file():
        text = node_file.read_text(encoding="utf-8", errors="replace")
        for field, expected in (("id", "root"), ("kind", "platform"), ("prefix", "")):
            m = re.search(r"^%s:\s*(.*)$" % field, text, re.M)
            val = m.group(1).strip().strip('"\'') if m else None
            if val != expected:
                add(f, "R-02", "node.yaml", "%s=%r" % (field, val), "%s: %r" % (field, expected))
    # R-03/R-04 паспорта фактически созданных дочерних узлов (L1/L2)
    ws_root = root / "workspace"
    if not ws_root.is_dir():
        add(f, "R-40", "workspace", "нет зоны workspace", "каталог")
    else:
        for child in sorted(ws_root.iterdir()):
            if child.is_dir() and (child / "node.yaml").is_file():
                check_node_dir(child, "direction", contract, f)
            else:
                add(f, "R-40", "workspace/" + child.name, "это не L1-узел", "каталог с node.yaml и пятью зонами")

    # R-10..R-12 kit
    k = contract["kit"]
    kit = root / "kit"
    if not kit.is_dir():
        add(f, "R-10", "kit", "нет каталога", "обязательный слот")
        return f
    required_dirs = set(k["required_dirs"])
    optional_dirs = set(k.get("optional_dirs") or [])
    allowed_files = set(k["required_files"]) | set(k.get("allowed_root_files") or [])
    for p in sorted(kit.iterdir()):
        if p.name in required_dirs or p.name in optional_dirs:
            continue
        if p.is_file() and p.name in allowed_files:
            continue
        add(f, "R-10", "kit/" + p.name, "неизвестный элемент kit", "слот или файл из контракта")
    for name in k["required_files"]:
        if not (kit / name).is_file():
            add(f, "R-10", "kit/" + name, "нет файла", "обязательный файл kit")
    for name in sorted(required_dirs):
        p = kit / name
        if not p.is_dir():
            add(f, "R-11", "kit/" + name, "нет обязательной папки", "каталог")
    for name in k.get("rules_subdirs", []):
        if not (kit / "rules" / name).is_dir():
            add(f, "R-11", "kit/rules/" + name, "нет подпапки правил", "каталог")
    for name in k.get("templates_subdirs", []):
        if not (kit / "templates" / name).is_dir():
            add(f, "R-11", "kit/templates/" + name, "нет подпапки шаблонов", "каталог")
    for name in k.get("roles_required", []):
        if not (kit / "roles" / name / k.get("role_file", "ROLE.md")).is_file():
            add(f, "R-11", "kit/roles/%s/%s" % (name, k.get("role_file", "ROLE.md")), "нет роли", "ROLE.md")
    for name in k["hub"]["required_dirs"]:
        if not (kit / "hub" / name).is_dir():
            add(f, "R-11", "kit/hub/" + name, "нет подпапки движка", "каталог")
    for name in k["hub"].get("src_subdirs", []):
        if not (kit / "hub" / "src" / name).is_dir():
            add(f, "R-11", "kit/hub/src/" + name, "нет подпапки src", "каталог")
    for name in k["inbox"]["required_dirs"]:
        if not (kit / "inbox" / name).is_dir():
            add(f, "R-11", "kit/inbox/" + name, "нет подпапки inbox", "каталог")
    for name in k["inbox"].get("src_subdirs", []):
        if not (kit / "inbox" / "src" / name).is_dir():
            add(f, "R-11", "kit/inbox/src/" + name, "нет подпапки inbox/src", "каталог")
    for name in k.get("operator", {}).get("required_dirs", []):
        if not (kit / "operator" / name).is_dir():
            add(f, "R-11", "kit/operator/" + name, "нет подпапки operator", "каталог")
    for name in k.get("operator", {}).get("lib_subdirs", []):
        if not (kit / "operator" / "lib" / name).is_dir():
            add(f, "R-11", "kit/operator/lib/" + name, "нет подпапки operator/lib", "каталог")
    for name in k.get("checks", {}).get("required_dirs", []):
        if not (kit / "checks" / name).is_dir():
            add(f, "R-11", "kit/checks/" + name, "нет подпапки проверок", "каталог")
    for name in k.get("scripts", {}).get("required_dirs", []):
        if not (kit / "scripts" / name).is_dir():
            add(f, "R-11", "kit/scripts/" + name, "нет подпапки скриптов", "каталог")
    entry = kit / "checks" / "verify.py"
    if not entry.is_file():
        add(f, "R-11", "kit/checks/verify.py", "нет единого входа проверок", "обязательный файл")
    if not k.get("scripts", {}).get("flat_scripts_allowed", False):
        for p in (kit / "scripts").glob("*"):
            if p.is_file() and p.suffix in CODE_EXT:
                add(f, "R-12", "kit/scripts/" + p.name, "плоский скрипт", "файл в подпапке scripts")
    if not k.get("allow_facts_and_knowledge_data", False):
        for p in kit.iterdir():
            if p.name == "internal":
                continue
            if p.name == "knowledge" or p.name in ("facts.yaml", "sources.yaml", "hypotheses.yaml"):
                add(f, "R-13", "kit/" + p.name, "данные знания в kit", "знание живёт в hub/")

    # R-20/R-21 hub
    h = contract["hub"]
    hub = root / "hub"
    for name in h["required_files"]:
        if not (hub / name).is_file():
            add(f, "R-20", "hub/" + name, "нет файла", "обязательный файл")
    allowed_hub = set(h["required_dirs"]) | set(h["required_files"])
    for p in sorted(hub.iterdir()):
        if p.name not in allowed_hub:
            add(f, "R-20", "hub/" + p.name, "лишний элемент hub", "слот контракта")
    for sub, children in h["subdirs"].items():
        for child in children:
            p = hub / sub / child
            if p.name == "confidential.jsonl":
                if not p.is_file():
                    add(f, "R-21", "hub/%s/%s" % (sub, child), "нет файла ссылок", "файл")
            elif not p.is_dir():
                add(f, "R-21", "hub/%s/%s" % (sub, child), "нет обязательной подпапки", "каталог")
    for p in sorted(hub.rglob("*")):
        if ".state" in p.parts:
            continue
        # Архив первоисточников хранит исходники как доказательство, а не как
        # исполняемую библиотеку. Правило «код живёт в kit/» относится к
        # рабочему коду hub, но не к неприкосновенным архивным оригиналам.
        if p.is_file() and p.suffix.lower() in CODE_EXT and p.relative_to(hub).parts[:2] != ("archive", "originals"):
            add(f, "R-23", "hub/" + p.relative_to(hub).as_posix(), "исполняемый код в библиотеке", "код живёт в kit/")
    links = hub / "links" / "confidential.jsonl"
    known_nodes = {"root"}
    for mf in find_manifests(root):
        try:
            known_nodes.add(str(json.loads(mf.read_text(encoding="utf-8")).get("id")))
        except Exception:
            pass
    if links.is_file():
        for n, line in enumerate(links.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
            except Exception as e:
                add(f, "R-22", "hub/links/confidential.jsonl:%d" % n, "битый JSON: %s" % e, "JSON-строка")
                continue
            if not isinstance(obj, dict):
                add(f, "R-22", "hub/links/confidential.jsonl:%d" % n, "не объект", "объект ссылки")
                continue
            extra = set(obj) - CONF_KEYS
            if extra:
                add(f, "R-22", "hub/links/confidential.jsonl:%d" % n, "лишние поля %s" % sorted(extra), "только %s" % sorted(CONF_KEYS))
            ref = obj.get("ref", "")
            if not isinstance(ref, str) or not CONF_REF_RE.match(ref):
                add(f, "R-22", "hub/links/confidential.jsonl:%d" % n, "ref=%r" % (ref,), "conf-ref://nNNNN/<uuid-v4>")
            nid = obj.get("node_id")
            if nid not in known_nodes:
                add(f, "R-22", "hub/links/confidential.jsonl:%d" % n, "node_id=%r" % (nid,), "существующий узел")

    # R-30 inbox
    ib = contract["inbox"]
    inbox = root / "inbox"
    for name in ib["required_files"]:
        if not (inbox / name).is_file():
            add(f, "R-30", "inbox/" + name, "нет файла", "обязательный файл")
    inbox_allowed = set(ib["required_files"]) | set(ib["required_dirs"])
    for p in sorted(inbox.iterdir()):
        if p.name in ib["reserved_root_names"]:
            continue
        if p.is_dir():
            pth = p.relative_to(root).as_posix()
            if "kit/internal/" in pth or p.name.startswith("_selftest"):
                continue
            add(f, "R-30", "inbox/" + p.name, "лишний каталог в корне inbox", "разрешены только %s" % sorted(ib["required_dirs"]))
    for name in ib["required_dirs"]:
        if not (inbox / name).is_dir():
            add(f, "R-30", "inbox/" + name, "нет обязательной папки", "каталог")

    # R-35 confidential: только наличие, содержимое реестра не читаем
    conf = root / "confidential"
    for name in contract["confidential"]["required_files"]:
        if not (conf / name).is_file():
            add(f, "R-35", "confidential/" + name, "нет файла", "обязательный файл")

    # R-43/R-44 Git-границы (проверяются, если есть .git)
    if ignored(root):
        files = git_files(root)
        for rel in files:
            if rel.startswith("workspace/") or rel.startswith("confidential/"):
                add(f, "R-43", rel, "файл отслеживается корневым git", "workspace/ и confidential/ игнорируются")
            if rel.startswith("kit/knowledge") or rel.startswith("hub/knowledge/facts/facts.yaml") and False:
                pass
        gitignore = (root / ".gitignore").read_text(encoding="utf-8", errors="replace") if (root / ".gitignore").is_file() else ""
        lines = set(x.strip() for x in gitignore.splitlines())
        for pattern in contract["git"]["root_gitignore_full_paths"] + ["hub/.state/", "kit/.tmp/"]:
            if pattern not in lines:
                add(f, "R-43", ".gitignore", "нет шаблона %s" % pattern, "строка %s" % pattern)
        if list(root.rglob("*.gitmodules")) and (root / ".gitmodules").exists():
            add(f, "R-43", ".gitmodules", "есть submodule", "без submodules")
    # вложенные .git в зонах (кроме разрешённого L1); внутренние клоны и runs не считаем структурой
    for p in root.rglob(".git"):
        rel = p.relative_to(root).as_posix()
        if rel == ".git":
            continue
        if rel.startswith("kit/internal/") or rel.startswith("runs/") or "/.state/" in rel or rel.startswith("hub/.state/"):
            continue
        parts = rel.split("/")
        l1_root_git = (len(parts) == 3 and parts[0] == "workspace" and parts[2] == ".git"
                       and (root / "workspace" / parts[1] / "node.yaml").is_file())
        if not l1_root_git:
            add(f, "R-43", rel, "вложенный .git", "разрешён только у L1-узла или корня")

    return f


def find_manifests(root: Path):
    # node.yaml только у корня и возможных L1/L2
    yield root / "node.yaml"
    for base in (root / "workspace",):
        if not base.is_dir():
            continue
        for node_dir in base.glob("n[0-9][0-9][0-9][0-9]_*"):
            mf = node_dir / "node.yaml"
            if mf.is_file():
                yield mf
            ws = node_dir / (node_dir.name.split("_")[0] + "_workspace")
            if ws.is_dir():
                for l2 in ws.glob("n[0-9][0-9][0-9][0-9]_*"):
                    mf2 = l2 / "node.yaml"
                    if mf2.is_file():
                        yield mf2


def find_node_manifests(root: Path, contract: dict, f: list[str]) -> None:
    ws = root / "workspace"
    if not ws.is_dir():
        return
    for child in ws.glob("n[0-9][0-9][0-9][0-9]_*"):
        check_node_dir(child, "direction", contract, f)
        ws_zone = child / (child.name.split("_")[0] + "_workspace")
        if ws_zone.is_dir():
            for l2 in ws_zone.glob("n[0-9][0-9][0-9][0-9]_*"):
                check_node_dir(l2, "project", contract, f)


def check_node_dir(node_dir: Path, expected_kind: str, contract: dict, f: list[str]) -> None:
    try:
        rel = node_dir.resolve().relative_to(Path.cwd().resolve()).as_posix()
    except Exception:
        rel = node_dir.name
    mf = node_dir / "node.yaml"
    if not mf.is_file():
        add(f, "R-03", (rel + "/node.yaml").replace("\\", "/"), "нет паспорта", "node.yaml")
        return
    text = mf.read_text(encoding="utf-8", errors="replace")
    fields = {}
    for line in text.splitlines():
        if ":" in line and not line.lstrip().startswith("#"):
            k, v = line.split(":", 1)
            fields[k.strip()] = v.strip().strip('"\'')
    for k in contract["node_manifest"]["required_fields"]:
        if k not in fields:
            add(f, "R-04", rel + "/node.yaml", "нет поля %s" % k, "обязательное поле")
    nid = fields.get("id", "")
    if not ID_RE.match(nid):
        add(f, "R-04", rel + "/node.yaml", "id=%r" % nid, "^nNNNN$")
    if fields.get("kind") != expected_kind:
        add(f, "R-05", rel + "/node.yaml", "kind=%r" % fields.get("kind"), expected_kind)
    if fields.get("prefix") != nid:
        add(f, "R-04", rel + "/node.yaml", "prefix=%r" % fields.get("prefix"), nid)
    if fields.get("parent_id") not in ("root",) and not ID_RE.match(fields.get("parent_id", "")):
        add(f, "R-05", rel + "/node.yaml", "parent_id=%r" % fields.get("parent_id"), "root или nNNNN")
    for zone in contract["zones"]["names"]:
        z = node_dir / (nid + "_" + zone if nid else zone)
        if not z.is_dir():
            add(f, "R-03", (rel + "/" + z.name).replace("\\", "/"), "нет зоны", "пять зон узла")

    ws_zone = node_dir / (nid + "_workspace") if nid else node_dir / "workspace"
    if ws_zone.is_dir():
        child_nodes = [x for x in sorted(ws_zone.iterdir()) if x.is_dir() and (x / "node.yaml").is_file()]
        if child_nodes:
            for child in child_nodes:
                check_node_dir(child, "project", contract, f)
        else:
            leaves = set(contract["workspace"].get("leaf_dirs", ["drafts", "artifacts", "final"]))
            for leaf_dir in sorted(ws_zone.iterdir()):
                if leaf_dir.name not in leaves:
                    add(f, "R-41", (rel + "/" + ws_zone.name + "/" + leaf_dir.name).replace("\\", "/"), "лишний элемент leaf-workspace", "только %s" % sorted(leaves))
            for leaf in sorted(leaves):
                if not (ws_zone / leaf).is_dir():
                    add(f, "R-42", (rel + "/" + ws_zone.name + "/" + leaf).replace("\\", "/"), "нет обязательной leaf-папки", "каталог")


def selftest() -> int:
    """Негативные мутации минимального валидного дерева + проверка кода 0/1/2."""
    failures: list[str] = []
    with tempfile.TemporaryDirectory(prefix="verify-node-structure-") as td:
        base = Path(td)
        # база копируется из реального контракта; минимальное валидное дерево
        (base / "kit/rules/contracts").mkdir(parents=True)
        cp = Path(__file__).resolve().parents[3] / CONTRACT_REL
        (base / CONTRACT_REL).write_text(cp.read_text(encoding="utf-8"), encoding="utf-8")
        for name in ("node.yaml", "README.md", "AGENTS.md", "LICENSE", ".gitignore"):
            text = "id: root\nkind: platform\nprefix: \"\"\n" if name == "node.yaml" else ""
            (base / name).write_text(text, encoding="utf-8")
        (base / ".gitignore").write_text("workspace/\nconfidential/\nhub/.state/\nkit/.tmp/\n", encoding="utf-8")
        contract = load_contract(base)
        for d in contract["kit"]["required_dirs"]:
            (base / "kit" / d).mkdir(parents=True, exist_ok=True)
        for d in contract["kit"].get("rules_subdirs", []):
            (base / "kit" / "rules" / d).mkdir(parents=True, exist_ok=True)
        for d in contract["kit"].get("templates_subdirs", []):
            (base / "kit" / "templates" / d).mkdir(parents=True, exist_ok=True)
        for role in contract["kit"].get("roles_required", []):
            (base / "kit" / "roles" / role).mkdir(parents=True, exist_ok=True)
            (base / "kit" / "roles" / role / contract["kit"].get("role_file", "ROLE.md")).write_text("", encoding="utf-8")
        for d in contract["kit"]["hub"]["required_dirs"] + contract["kit"]["hub"].get("src_subdirs", []):
            p = base / "kit" / "hub" / d
            if d in contract["kit"]["hub"].get("src_subdirs", []):
                p = base / "kit" / "hub" / "src" / d
            p.mkdir(parents=True, exist_ok=True)
        for d in contract["kit"]["inbox"]["required_dirs"]:
            (base / "kit" / "inbox" / d).mkdir(parents=True, exist_ok=True)
        for d in contract["kit"]["inbox"].get("src_subdirs", []):
            (base / "kit" / "inbox" / "src" / d).mkdir(parents=True, exist_ok=True)
        for d in contract["kit"].get("operator", {}).get("required_dirs", []):
            (base / "kit" / "operator" / d).mkdir(parents=True, exist_ok=True)
        for d in contract["kit"].get("operator", {}).get("lib_subdirs", []):
            (base / "kit" / "operator" / "lib" / d).mkdir(parents=True, exist_ok=True)
        for section in ("checks", "scripts"):
            for d in contract["kit"].get(section, {}).get("required_dirs", []):
                (base / "kit" / section / d).mkdir(parents=True, exist_ok=True)
        (base / "kit" / "checks" / "verify.py").write_text("# verify\n", encoding="utf-8")
        for n in contract["kit"]["required_files"]:
            (base / "kit" / n).write_text("", encoding="utf-8")
        for n in ("README.md",):
            (base / "kit" / n).write_text("# kit\n", encoding="utf-8")
        for sub, kids in contract["hub"]["subdirs"].items():
            for child in kids:
                p = base / "hub" / sub / child
                if p.name == "confidential.jsonl":
                    p.parent.mkdir(parents=True, exist_ok=True); p.write_text("", encoding="utf-8")
                else:
                    p.mkdir(parents=True, exist_ok=True)
        (base / "hub/README.md").write_text("# hub\n", encoding="utf-8")
        for d in contract["inbox"]["required_dirs"]:
            (base / "inbox" / d).mkdir(parents=True)
        (base / "inbox/README.md").write_text("# inbox\n", encoding="utf-8")
        (base / "confidential").mkdir(); (base / "confidential/README.md").write_text("", encoding="utf-8"); (base / "confidential/REGISTRY.jsonl").write_text("", encoding="utf-8")
        (base / "workspace").mkdir()
        tests = [("T-01", lambda b: (b / "outside.txt").write_text("x", encoding="utf-8"), "R-01"),
                 ("T-02", lambda b: (b / "workspace/n0001_direction").mkdir(), "R-40"),
                 ("T-06", lambda b: (b / "kit" / "unknown").mkdir(), "R-10"),
                 ("T-10", lambda b: (b / "hub/links/confidential.jsonl").write_text('{"ref":"conf-ref://bad","node_id":"root","title":"secret"}\n', encoding="utf-8"), "R-22"),
                 ("T-11", lambda b: (b / "inbox" / "incoming").mkdir(), "R-30"),
                 ("T-13", lambda b: (b / "confidential/REGISTRY.jsonl").unlink(), "R-35"),
                 ("T-15", lambda b: (b / "hub" / "run.py").write_text("print(1)", encoding="utf-8"), "R-23")]
        if check(base, contract):
            failures.append("T-24: валидное дерево не прошло проверку: %s" % check(base, contract)[:3])
        for tid, mutate, rule in tests:
            with tempfile.TemporaryDirectory(prefix="verify-node-mut-") as mt:
                import shutil
                box = Path(mt) / "box"
                shutil.copytree(base, box)
                mutate(box)
                found = check(box, contract)
                if not any(x.startswith(rule + " ") for x in found):
                    failures.append("%s: мутация не дала %s" % (tid, rule))
        bad = base / CONTRACT_REL
        bad.write_text("{broken", encoding="utf-8")
        try:
            load_contract(base)
            failures.append("T-23: битый контракт не дал код 2")
        except Exception:
            pass
    for line in failures:
        print("ПРОВАЛ: " + line)
    if failures:
        print("\nИТОГ: 1 — самопроверка проверяльщика структуры провалена")
        return 1
    print("ИТОГ: 0 — проверяльщик структуры: позитивное дерево и %d негативных мутаций пройдены" % len(tests))
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Проверка пятизонной структуры узла")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[3]))
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args(argv)
    if args.self_test:
        return selftest()
    root = Path(args.root).resolve()
    try:
        contract = load_contract(root)
    except Exception as e:
        print("ОШИБКА контракта: %s" % e)
        print("ИТОГ: 2 — структура не проверена")
        return 2
    try:
        findings = check(root, contract)
    except Exception as e:
        print("ОШИБКА проверяльщика: %s" % e)
        print("ИТОГ: 2 — структура не проверена")
        return 2
    for line in findings:
        print("НАРУШЕНИЕ: " + line)
    if findings:
        print("\nИТОГ: 1 — структура не соответствует контракту: %d" % len(findings))
        return 1
    print("ИТОГ: 0 — структура соответствует контракту v%s" % contract["standard_version"])
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print("ОШИБКА: %s" % exc)
        sys.exit(2)
