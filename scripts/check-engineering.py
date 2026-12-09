#!/usr/bin/env python3
"""Check review materials using Git objects and the GitHub review receipt."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path, PurePosixPath

SECTIONS = (
    "Stack Overview", "Motivation", "Reproduction", "Changed Code & Invasiveness",
    "Function Removal Audit", "Architecture Diagram & Critical Path",
    "Validation & Evidence",
)
CORE = re.compile(
    r"^((src/core/(core|jobs|lifecycle|operations|peerTransfer|transfer)\.ts)$|"
    r"src/(mcp|adapters)/|helpers/endpoint\.py$)"
)
PERFORMANCE = re.compile(r"^(testing/(profiling|workloads)/|docs/engineering/benchmark/|(?:PERFORMANCE\.md|docs/performance-data/))")
SHA = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"[0-9a-f]{64}")
REPORT_PATH = re.compile(r"(?:docs/engineering/|testing/reports/)[A-Za-z0-9_./-]+")
REVIEWERS = {"OWNER", "MEMBER", "COLLABORATOR"}
CASES = {"a7-s20", "scheduler", "transfer-persistence"}


def git(*argv):
    return subprocess.check_output(["git", *argv], stderr=subprocess.DEVNULL)


def revision(value):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise ValueError("expected a full Git commit SHA")
    git("cat-file", "-e", f"{value}^{{commit}}")
    return value


def ancestor(old, new):
    return subprocess.run(
        ["git", "merge-base", "--is-ancestor", old, new],
        check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ).returncode == 0


def artifact(commit, path):
    if (
        not isinstance(path, str) or not REPORT_PATH.fullmatch(path)
        or ".." in PurePosixPath(path).parts or path.endswith("/")
    ):
        raise ValueError(f" invalid evidence path {path!r}")
    entry = git("ls-tree", commit, "--", path).decode().split()
    if len(entry) < 4 or entry[0] not in {"100644", "100755"} or entry[1] != "blob":
        raise ValueError(f"expected tracked evidence file {path}")
    size = int(git("cat-file", "-s", entry[2]))
    if not 0 < size <= 8 * 1024 * 1024:
        raise ValueError(f"invalid evidence file size for {path}")
    return git("cat-file", "blob", entry[2])


def evidence(commit, item, label):
    if not isinstance(item, dict) or not DIGEST.fullmatch(str(item.get("sha256", ""))):
        raise ValueError(f"{label} requires path and SHA-256")
    data = artifact(commit, item.get("path"))
    if hashlib.sha256(data).hexdigest() != item["sha256"]:
        raise ValueError(f"{label} SHA-256 differs from the Git artifact")
    return data


def pr_sections(body):
    # Ignore template comments and fenced blocks so a heading inside a sample
    # command cannot supply a review section.
    body = re.sub(r"<!--.*?-->", "", body or "", flags=re.S)
    headings = re.split(r"(?m)^#{2,3}\s+([^\n]+?)\s*$",
                        re.sub(r"(?ms)^ *([~\x60]{3,})[^\n]*\n.*?^ *\1 *$", "COMMAND_BLOCK", body))
    sections = dict(zip(headings[1::2], headings[2::2]))
    for section in SECTIONS:
        content = sections.get(section, "").strip()
        if not re.search(r"[^\W\d_]{2,}", content):
            raise ValueError(f"fill in the {section} section")
    if not (
        "COMMAND_BLOCK" in sections["Reproduction"]
        or re.search(r"\x60[^\x60\n]* [^\x60\n]+\x60", sections["Reproduction"])
        or re.search(r"(?m)^\s*1[.)]\s+\S", sections["Reproduction"])
    ):
        raise ValueError("Reproduction needs a command or numbered manual steps")


def design_review(head, base, author, reviews, design):
    if not isinstance(design, dict):
        raise ValueError("core changes require a Design Proposal and an independent review")
    commit = revision(design.get("commit"))
    if not ancestor(commit, head):
        raise ValueError("design commit needs to be in the PR history")
    original = artifact(commit, design.get("path"))
    if artifact(head, design.get("path")) != original:
        raise ValueError("design changed; request a review for the new design commit")
    core_changes = git("diff", "--name-only", "-z", base, commit).decode().split("\0")
    if any(CORE.search(path) for path in core_changes):
        raise ValueError("record the proposal in a commit preceding the core implementation")
    latest = {}
    for review in sorted(reviews, key=lambda r: (r.get("submitted_at") or "", r.get("id", 0))):
        if review["state"] in {"APPROVED", "CHANGES_REQUESTED", "DISMISSED"}:
            latest[review["user"]["login"].lower()] = review
    for login, review in latest.items():
        if login == author.lower() or review["state"] != "APPROVED" or review.get("author_association") not in REVIEWERS:
            continue
        if "Design-commit: " + commit not in (review.get("body") or "").splitlines():
            continue
        reviewed = revision(review.get("commit_id"))
        if ancestor(commit, reviewed) and ancestor(reviewed, head):
            return
    raise ValueError(f"need independent GitHub approval with a Design-commit: {commit} line")


def check_pr(args):
    head, base = revision(args.head), revision(args.base)
    changed = git("diff", "--name-only", "-z", base, head).decode().split("\0")
    metadata = json.loads(Path(args.pr).read_bytes())
    reviews = json.loads(Path(args.reviews).read_bytes())
    pr_sections(metadata.get("body"))
    match = re.findall(r"(?m)^Evidence index: " + r"(" + REPORT_PATH.pattern + r")\s*$",
                       metadata.get("body") or "")
    if len(match) != 1 or not match[0].endswith(".json"):
        raise ValueError("add one Evidence index: path/to/index.json line")
    index = json.loads(artifact(head, match[0]))
    candidate = revision(index.get("candidate"))
    if not ancestor(candidate, head):
        raise ValueError("evidence candidate must be in PR history")
    uncovered = git("diff", "--name-only", "-z", candidate, head).decode().split("\0")
    if any(path.startswith(("src/", "helpers/", "tests/", "testing/", ".agents/", "scripts/", "package"))
           and not path.startswith("testing/reports/") for path in uncovered):
        raise ValueError("evidence candidate predates changes to implementation or validation")
    for label in ("test", "benchmark", "architecture", "criticalPath"):
        evidence(head, index.get(label), label)
    if any(CORE.search(path) for path in changed) or index.get("coreRefactor") is True:
        design_review(head, base, metadata["user"]["login"], reviews, index.get("design"))
    if any(PERFORMANCE.search(path) for path in changed) or index.get("performance") is True:
        baseline = revision(index.get("baseline"))
        if baseline == candidate or not ancestor(baseline, candidate):
            raise ValueError("performance baseline must predate the candidate")
        for label in ("beforeProfile", "afterProfile", "performanceReport"):
            evidence(head, index.get(label), label)


def check_release(args):
    head, main = revision(args.head), revision(args.main)
    index = json.loads(artifact(head, args.index))
    version = json.loads(git("show", f"{head}:package.json"))["version"]
    if args.tag != "v" + version or index.get("version") != version:
        raise ValueError("package, tag and release evidence must have the same version")
    candidate = revision(index.get("candidate"))
    if not ancestor(candidate, head):
        raise ValueError("release candidate must be in the tag history")
    paths = git("diff", "--name-only", "-z", candidate, head).decode().split("\0")
    if any(path.startswith(("src/", "helpers/", ".agents/", "package",
                            "tests/", "scripts/", "testing/", ".github/"))
           and not path.startswith("testing/reports/") for path in paths):
        raise ValueError("release evidence predates changes to runtime, tooling or workflow")
    cases = index.get("cases") or {}
    if set(cases) != CASES:
        raise ValueError("provide a7-s20, scheduler and transfer-persistence case reports")
    pending = []
    for name, case in sorted(cases.items()):
        evidence(head, case, name)
        if case.get("outcome") != "pass":
            reason = case.get("reason") or "required evidence is incomplete"
            pending.append(f"{name}: {reason}")
    evidence(head, index.get("capacityPerformance"), "capacity and performance")
    evidence(head, index.get("liveAcceptance"), "installed Windows / WSL / SSH acceptance")
    if not ancestor(head, main):
        pending.append("tag commit must be in the main branch history")
    if pending:
        raise ValueError("release verification is incomplete:\n" + "\n".join(pending))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    pr = modes.add_parser("pr")
    for name in ("head", "base", "pr", "reviews"):
        pr.add_argument("--" + name, required=True)
    release = modes.add_parser("release")
    release.add_argument("--head", required=True)
    release.add_argument("--main", required=True, help="Commit at the verified remote main tip")
    release.add_argument("--tag", required=True)
    release.add_argument("--index", default="docs/engineering/release-evidence.json")
    args = parser.parse_args()
    try:
        (check_pr if args.mode == "pr" else check_release)(args)
    except (ValueError, KeyError, TypeError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Engineering gate: {error}\n")
    print("Engineering evidence is present and versioned. Substantive review is separate.")


if __name__ == "__main__":
    main()

