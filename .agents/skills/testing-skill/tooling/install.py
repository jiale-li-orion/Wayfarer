#!/usr/bin/env python3
"""Copy the portable toolchain into a project without overwriting existing files."""
from __future__ import annotations
import argparse
import shutil
from pathlib import Path

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    root = args.root.resolve()
    source = Path(__file__).resolve().parent
    dest = root / ".testing-skill" / "tooling"
    if dest.exists() and any(dest.iterdir()) and not args.force:
        raise SystemExit(f"{dest} already exists. Review it or pass --force to replace it.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(source, dest, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    print(f"Installed portable toolchain at: {dest}")
    print("No project dependencies were installed and no test command was executed.")
    print("Next: copy tooling/templates/testing-skill.toml.example to the repository root as .testing-skill.toml, then review every command.")
if __name__ == "__main__":
    main()
