#!/usr/bin/env python3
"""Testing Skill toolchain helper. Python 3.11+, stdlib only."""
from __future__ import annotations

import argparse
import importlib.metadata
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
import tomllib
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve()
TOOLING_DIR = HERE.parent.parent
CATALOG_PATH = TOOLING_DIR / "tool-catalog.json"

def load_catalog() -> dict[str, list[dict[str, Any]]]:
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))

def detect(root: Path) -> dict[str, Any]:
    root = root.resolve()
    names = {p.name for p in root.iterdir()} if root.exists() else set()
    py_markers = ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "uv.lock", "poetry.lock", "Pipfile"]
    node_markers = ["package.json", "pnpm-lock.yaml", "yarn.lock", "package-lock.json", "bun.lockb", "bun.lock"]
    python = any((root / n).exists() for n in py_markers)
    node = (root / "package.json").exists() or any((root / n).exists() for n in node_markers[1:])
    package = {}
    if (root / "package.json").exists():
        try:
            package = json.loads((root / "package.json").read_text(encoding="utf-8"))
        except Exception:
            package = {}
    if (root / "uv.lock").exists():
        py_manager = "uv"
    elif (root / "poetry.lock").exists():
        py_manager = "poetry"
    elif (root / "Pipfile").exists():
        py_manager = "pipenv"
    else:
        py_manager = "pip"
    if (root / "pnpm-lock.yaml").exists() or package.get("packageManager", "").startswith("pnpm"):
        node_manager = "pnpm"
    elif (root / "yarn.lock").exists() or package.get("packageManager", "").startswith("yarn"):
        node_manager = "yarn"
    elif (root / "bun.lock").exists() or (root / "bun.lockb").exists() or package.get("packageManager", "").startswith("bun"):
        node_manager = "bun"
    else:
        node_manager = "npm"
    openapi = []
    for pattern in ("openapi*.yaml", "openapi*.yml", "openapi*.json", "swagger*.yaml", "swagger*.yml"):
        openapi.extend(str(p.relative_to(root)) for p in root.glob(pattern))
    graphql = [str(p.relative_to(root)) for p in root.glob("*.graphql")]
    browser = any((root / n).exists() for n in ("playwright.config.ts", "playwright.config.js", "playwright.config.mts"))
    promptfoo = any((root / n).exists() for n in ("promptfooconfig.yaml", "promptfooconfig.yml", "promptfooconfig.json"))
    inspect_tasks = list(root.glob("**/inspect_*.py")) if root.exists() else []
    has_tests = (root / "tests").exists() or (root / "test").exists() or any(root.glob("**/*.test.ts")) or any(root.glob("**/test_*.py"))
    return {
        "root": str(root),
        "languages": [lang for lang, yes in (("python", python), ("typescript/javascript", node)) if yes],
        "python": {"detected": python, "manager": py_manager if python else None,
                   "markers": [n for n in py_markers if (root / n).exists()]},
        "node": {"detected": node, "manager": node_manager if node else None,
                 "scripts": package.get("scripts", {}) if package else {},
                 "markers": [n for n in node_markers if (root / n).exists()]},
        "api": {"openapi": openapi, "graphql": graphql},
        "llm": {"promptfoo_config": promptfoo, "inspect_task_candidates": [str(p.relative_to(root)) for p in inspect_tasks[:20]]},
        "browser_e2e": browser,
        "tests_present": has_tests,
    }

def node_package_exists(root: Path, package: str) -> bool:
    return (root / "node_modules" / package / "package.json").exists()

def doctor(root: Path) -> list[dict[str, Any]]:
    catalog = load_catalog()
    results = []
    for group, entries in catalog.items():
        for item in entries:
            kind = item["kind"]
            available = False
            version = None
            location = None
            if kind == "python_module":
                module = item["module"]
                try:
                    available = importlib.util.find_spec(module) is not None
                except (ImportError, ValueError):
                    available = False
                if available:
                    try:
                        version = importlib.metadata.version(item["package"])
                    except importlib.metadata.PackageNotFoundError:
                        version = "installed (version unavailable)"
                    location = "current Python environment"
            elif kind == "node_package":
                package = item["package"]
                available = node_package_exists(root, package)
                if available:
                    try:
                        meta = json.loads((root / "node_modules" / package / "package.json").read_text(encoding="utf-8"))
                        version = meta.get("version")
                    except Exception:
                        version = "installed"
                    location = "project node_modules"
                else:
                    bin_name = item.get("binary")
                    if bin_name and shutil.which(bin_name):
                        available, location = True, shutil.which(bin_name)
            else:
                binary = item["binary"]
                location = shutil.which(binary)
                available = location is not None
                version = None
            results.append({"group": group, "name": item["name"], "available": available, "version": version,
                            "location": location, "role": item["role"], "when": item["when"]})
    return results

def read_config(root: Path) -> dict[str, Any] | None:
    path = root / ".testing-skill.toml"
    if not path.exists():
        return None
    try:
        return tomllib.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise SystemExit(f"Invalid .testing-skill.toml: {exc}")

def cmd_detect(args: argparse.Namespace) -> int:
    data = detect(args.root)
    print(json.dumps(data, ensure_ascii=False, indent=2) if args.json else render_detect(data))
    return 0

def render_detect(data: dict[str, Any]) -> str:
    lines = [f"Repository: {data['root']}", f"Languages: {', '.join(data['languages']) or 'not detected'}"]
    if data["python"]["detected"]:
        lines.append(f"Python manager: {data['python']['manager']} ({', '.join(data['python']['markers'])})")
    if data["node"]["detected"]:
        lines.append(f"Node manager: {data['node']['manager']} ({', '.join(data['node']['markers'])})")
        if data["node"]["scripts"]:
            lines.append("package scripts: " + ", ".join(sorted(data["node"]["scripts"].keys())))
    if data["api"]["openapi"] or data["api"]["graphql"]:
        lines.append(f"API schemas: {data['api']}")
    if data["llm"]["promptfoo_config"] or data["llm"]["inspect_task_candidates"]:
        lines.append(f"LLM assets: {data['llm']}")
    lines.append(f"Browser E2E config: {data['browser_e2e']}; tests present: {data['tests_present']}")
    return "\n".join(lines)

def cmd_doctor(args: argparse.Namespace) -> int:
    rows = doctor(args.root)
    if args.json:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
    else:
        for row in rows:
            status = "FOUND" if row["available"] else "missing"
            suffix = f" ({row['version']})" if row["version"] else ""
            print(f"[{status:7}] {row['name']:<24} {row['role']}{suffix}")
        missing = sum(not r["available"] for r in rows)
        print(f"\n{len(rows)-missing}/{len(rows)} catalog tools detected. Missing tools are optional unless the task requires them.")
    return 0

def install_commands(root: Path, profile: str) -> list[str]:
    d = detect(root)
    commands: list[str] = []
    if profile in ("python", "all") and d["python"]["detected"]:
        if d["python"]["manager"] == "uv":
            commands.append("uv add --dev pytest pytest-cov pytest-asyncio ruff")
            commands.append("uv add --dev hypothesis mutmut")
            commands.append("uv add --dev schemathesis pytest-xdist pytest-timeout pytest-randomly")
            commands.append("uv add --dev mypy  # only if the project uses mypy")
        else:
            commands.append("python -m pip install pytest pytest-cov pytest-asyncio ruff")
            commands.append("python -m pip install hypothesis mutmut")
            commands.append("python -m pip install schemathesis pytest-xdist pytest-timeout pytest-randomly")
            commands.append("python -m pip install mypy  # only if the project uses mypy")
    if profile in ("node", "all") and d["node"]["detected"]:
        manager = d["node"]["manager"]
        prefix = {"pnpm":"pnpm add -D", "yarn":"yarn add -D", "bun":"bun add -d", "npm":"npm install --save-dev"}[manager]
        commands.append(f"{prefix} vitest @vitest/coverage-v8 fast-check")
        commands.append(f"{prefix} @stryker-mutator/core @stryker-mutator/vitest-runner  # Stryker Vitest runner is available since Stryker v7")
        commands.append(f"{prefix} @playwright/test")
        commands.append(f"{prefix} eslint typescript  # only if not already configured")
    if profile in ("llm", "all"):
        if d["node"]["detected"]:
            manager = d["node"]["manager"]
            prefix = {"pnpm":"pnpm add -D", "yarn":"yarn add -D", "bun":"bun add -d", "npm":"npm install --save-dev"}[manager]
            commands.append(f"{prefix} promptfoo")
        if d["python"]["detected"]:
            if d["python"]["manager"] == "uv":
                commands.append("uv add --dev inspect-ai")
            else:
                commands.append("python -m pip install inspect-ai")
    if profile in ("performance", "all"):
        commands.append("# Install k6 using the official OS-specific instructions; do not install it through the project package manager.")
    return commands

def cmd_install_plan(args: argparse.Namespace) -> int:
    commands = install_commands(args.root, args.profile)
    if not commands:
        print("No matching project stack detected for this profile. Run `detect` and choose a matching profile.")
        return 2
    print("Install plan only. Nothing has been installed or modified.\n")
    print("\n".join(commands))
    print("\nReview package compatibility and existing lockfiles before applying.")
    return 0

def cmd_plan(args: argparse.Namespace) -> int:
    root = args.root.resolve()
    data = detect(root)
    cfg = read_config(root)
    print(render_detect(data))
    print("\nTool availability:")
    rows = doctor(root)
    available = [r["name"] for r in rows if r["available"]]
    print(", ".join(available) if available else "No catalog tools detected in current environment.")
    if cfg is None:
        print("\nNo .testing-skill.toml found. No commands will be guessed or executed.")
        print("Copy tooling/templates/testing-skill.toml.example to the repository root, review every command, then run plan again.")
        return 0
    tier = cfg.get("tiers", {}).get(args.tier)
    if not tier:
        print(f"\nTier '{args.tier}' is not configured.")
        return 2
    commands = cfg.get("commands", {})
    print(f"\nExecution plan: {args.tier}")
    for name in tier.get("steps", []):
        spec = commands.get(name)
        if not spec:
            print(f"  - {name}: SKIP (no command configured)")
            continue
        cmd = spec if isinstance(spec, list) else spec.get("cmd", [])
        print(f"  - {name}: {' '.join(cmd)}")
    print("\nPlan only. Use `run --tier ...` to execute these reviewed commands.")
    return 0

def cmd_run(args: argparse.Namespace) -> int:
    root = args.root.resolve()
    cfg = read_config(root)
    if cfg is None:
        print("Refusing to run: .testing-skill.toml is missing. Generate and review a project-specific command plan first.", file=sys.stderr)
        return 2
    tier = cfg.get("tiers", {}).get(args.tier)
    if not tier:
        print(f"Unknown or unconfigured tier: {args.tier}", file=sys.stderr)
        return 2
    commands = cfg.get("commands", {})
    report = {"root": str(root), "tier": args.tier, "started_at": time.time(), "steps": []}
    failed = False
    for name in tier.get("steps", []):
        spec = commands.get(name)
        if not spec:
            report["steps"].append({"name": name, "status": "skipped", "reason": "no command configured"})
            print(f"[SKIP] {name}: no command configured")
            continue
        if isinstance(spec, list):
            cmd, timeout = spec, 1800
        else:
            cmd, timeout = spec.get("cmd", []), int(spec.get("timeout_seconds", 1800))
        if not cmd or not isinstance(cmd, list) or not all(isinstance(x, str) for x in cmd):
            print(f"[ERROR] {name}: command must be a non-empty string array", file=sys.stderr)
            return 2
        if args.dry_run:
            print(f"[DRY-RUN] {name}: {' '.join(cmd)}")
            report["steps"].append({"name": name, "status": "dry-run", "command": cmd})
            continue
        executable = cmd[0]
        if not (shutil.which(executable) or (root / executable).exists()):
            print(f"[ERROR] {name}: executable not found: {executable}", file=sys.stderr)
            report["steps"].append({"name": name, "status": "not-found", "command": cmd})
            failed = True
            if not args.keep_going:
                break
            continue
        print(f"\n[RUN] {name}: {' '.join(cmd)}")
        started = time.time()
        try:
            result = subprocess.run(cmd, cwd=root, timeout=timeout, check=False)
            status = "passed" if result.returncode == 0 else "failed"
            code = result.returncode
        except subprocess.TimeoutExpired:
            status, code = "timeout", None
        elapsed = round(time.time() - started, 3)
        report["steps"].append({"name": name, "status": status, "exit_code": code, "duration_seconds": elapsed, "command": cmd})
        print(f"[{status.upper()}] {name} ({elapsed}s)")
        if status != "passed":
            failed = True
            if not args.keep_going:
                break
    report["finished_at"] = time.time()
    report["overall"] = "failed" if failed else ("dry-run" if args.dry_run else "passed")
    report_dir = root / ".testing-skill" / "reports"
    report_dir.mkdir(parents=True, exist_ok=True)
    report_path = report_dir / f"{args.tier}-{int(report['started_at'])}.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\nReport: {report_path.relative_to(root)}")
    return 1 if failed else 0

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Testing Skill toolchain helper")
    parser.add_argument("--root", type=Path, default=Path.cwd(), help="repository root (default: current directory)")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("detect", help="detect project stack and test assets")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_detect)
    p = sub.add_parser("doctor", help="check available testing tools")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_doctor)
    p = sub.add_parser("install-plan", help="print optional dependency install commands; never installs")
    p.add_argument("--profile", choices=["python", "node", "llm", "performance", "all"], default="all")
    p.set_defaults(func=cmd_install_plan)
    p = sub.add_parser("plan", help="print a configured tier plan without executing it")
    p.add_argument("--tier", choices=["smoke", "pr", "extended"], default="pr")
    p.set_defaults(func=cmd_plan)
    p = sub.add_parser("run", help="execute only reviewed commands from .testing-skill.toml")
    p.add_argument("--tier", choices=["smoke", "pr", "extended"], default="smoke")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--keep-going", action="store_true")
    p.set_defaults(func=cmd_run)
    return parser

if __name__ == "__main__":
    args = build_parser().parse_args()
    raise SystemExit(args.func(args))
