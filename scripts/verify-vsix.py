"""Verify the runtime payload and, when requested, the CI release receipt."""

from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify_receipt(file, archive, commit, version):
    receipt = json.loads((file.parent / "release.json").read_bytes())
    build = json.loads(archive.read("extension/dist/build-info.json"))
    package = json.loads(archive.read("extension/package.json"))
    require(build["commit"] == commit == receipt["commit"], "VSIX commit does not match CI")
    require(build["dirty"] is False and receipt["dirty"] is False, "VSIX source tree was dirty")
    require(
        build["version"] == package["version"] == receipt["version"]
        and (version is None or version == receipt["version"]),
        "VSIX version does not match the release",
    )
    require(receipt["artifact"] == file.name, "VSIX name does not match the receipt")
    require(receipt["bytes"] == file.stat().st_size, "VSIX size does not match the receipt")
    checksum = sha256()
    with file.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            checksum.update(chunk)
    digest = checksum.hexdigest()
    require(receipt["sha256"] == digest, "VSIX SHA-256 does not match the receipt")
    detached = file.with_suffix(file.suffix + ".sha256").read_text().strip()
    require(detached == f"{digest}  {file.name}", "VSIX detached checksum does not match")
    print(f"Verified {file.name} from commit {commit}, SHA-256 {digest}.")


def verify(file, commit, version):
    with ZipFile(file) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)), "Duplicate archive entry")
        skill = "extension/dist/skills/testing-skill/"
        required = [
            "extension/dist/extension.cjs",
            skill + "SKILL.md",
            skill + "tooling/scripts/testing.mjs",
            skill + "tooling/scripts/testing.py",
        ]
        for name in required:
            require(name in names, f"Missing runtime file: {name}")
        for name in names:
            require(not name.startswith((
                "extension/testing/", "extension/tests/", "extension/node_modules/",
                "extension/.local/", "extension/engineering/", "extension/.agents/",
                "extension/reports/", "extension/.testing-skill/", "extension/docs/engineering/",
                "extension/stryker.pressure.config.mjs", skill + "evals/",
            )), f"Dev file in normal VSIX: {name}")
            require(not any(
                part in {"__pycache__", ".stryker-tmp"} for part in PurePosixPath(name).parts
            ), f"Generated file in normal VSIX: {name}")
            require(
                not name.endswith((".cpuprofile", ".cpuprofile.gz", ".heapprofile", ".pstats")),
                f"Profile in normal VSIX: {name}",
            )
        manifest = json.loads(archive.read(skill + "manifest.json"))
        published = {
            name[len(skill):] for name in names if name.startswith(skill) and not name.endswith("/")
        }
        require(
            set(manifest["files"]) == published - {"manifest.json"},
            "Skill manifest differs from runtime payload",
        )
        print(f"{len(names)} entries; runtime Testing Skill {manifest['version']}; dev harness excluded.")
        if commit:
            verify_receipt(file, archive, commit, version)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("vsix", type=Path)
    parser.add_argument("--commit", help="Expected CI commit, required when checking a receipt")
    parser.add_argument("--version", help="Expected release version without the tag prefix")
    args = parser.parse_args()
    if args.version and not args.commit:
        parser.error("--version requires --commit")
    verify(args.vsix, args.commit, args.version)


if __name__ == "__main__":
    main()
