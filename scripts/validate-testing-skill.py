"""Check the shipped skill index, route fixtures and tool handoff."""
import csv
import json
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
skill = root / ".agents/skills/testing-skill"
entry = (skill / "SKILL.md").read_text(encoding="utf8")
manifest = json.loads((skill / "manifest.json").read_text(encoding="utf8"))
prompts = list(csv.DictReader((skill / "evals/prompts.csv").read_text(encoding="utf-8-sig").splitlines()))
routes = json.loads((skill / "evals/routing-cases.json").read_text(encoding="utf8"))
tools = {item["name"]: item for item in json.loads((root / "helpers/tools.json").read_text(encoding="utf8"))}
files = {file.relative_to(skill).as_posix() for file in skill.rglob("*") if file.is_file() and file.name != "manifest.json"}
assert len(prompts) == manifest["validation"]["eval_prompt_count"]
assert len(routes) == manifest["validation"]["wayfarer_route_cases"]
assert files == set(manifest["files"])
links = set(re.findall(r"\]\((references/[^ )]+)\)", entry))
assert links <= files
for case in routes:
    assert set(case["read"]) <= links
    if case.get("capability"):
        assert case["capability"] in tools
        if case["capability"].startswith("map_testing"):
            assert tools[case["capability"]]["annotations"]["readOnlyHint"]
assert "map_testingRun" not in tools
print(f"{len(prompts)} upstream prompts and {len(routes)} route cases checked against packaged files and MCP schema.")
