"""Verify the normal extension package carries the runtime skill and no dev harness."""
import json
from pathlib import Path, PurePosixPath
import sys
from zipfile import ZipFile

file = Path(sys.argv[1])
with ZipFile(file) as archive:
    names = archive.namelist()
    assert len(names) == len(set(names)), "Duplicate archive entry"
    skill = "extension/dist/skills/testing-skill/"
    required = [
        "extension/dist/extension.cjs",
        skill + "SKILL.md",
        skill + "tooling/scripts/testing.mjs",
        skill + "tooling/scripts/testing.py",
    ]
    for name in required:
        assert name in names, f"Missing runtime file: {name}"
    for name in names:
        assert not name.startswith((
            "extension/testing/", "extension/tests/", "extension/node_modules/",
            "extension/.local/", "extension/engineering/", "extension/.agents/",
            "extension/reports/", "extension/.testing-skill/", "extension/docs/engineering/",
            "extension/stryker.pressure.config.mjs", skill + "evals/",
        )), f"Dev file in normal VSIX: {name}"
        assert not any(part in {"__pycache__", ".stryker-tmp"} for part in PurePosixPath(name).parts)
        assert not name.endswith((".cpuprofile", ".cpuprofile.gz", ".heapprofile", ".pstats"))
    manifest = json.loads(archive.read(skill + "manifest.json"))
    published = {name[len(skill):] for name in names if name.startswith(skill) and not name.endswith("/")}
    assert set(manifest["files"]) == published - {"manifest.json"}, "Skill manifest differs from runtime payload"
    print(f"{len(names)} entries; runtime Testing Skill {manifest['version']}; dev harness excluded.")
