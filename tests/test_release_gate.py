"""Exercise the release gate using isolated Git commits."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

GATE = Path(__file__).resolve().parents[1] / "scripts/check-engineering.py"


class ReleaseGateTest(unittest.TestCase):
    def test_requires_case_evidence_and_main_ancestry(self):
        with tempfile.TemporaryDirectory(prefix="wf-release-gate-") as temp:
            root = Path(temp)

            def git(*args):
                return subprocess.check_output(
                    ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", *args],
                    cwd=root,
                    stderr=subprocess.DEVNULL,
                    text=True,
                ).strip()

            def commit():
                git("add", "-A")
                git("-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
                return git("rev-parse", "HEAD")

            git("init", "-qb", "main")
            (root / "package.json").write_text('{"version":"1.2.3"}', encoding="utf-8")
            report = root / "docs/engineering/evidence.md"
            report.parent.mkdir(parents=True)
            report.write_text("Fixture evidence for exercising the gate.", encoding="utf-8")
            candidate = commit()
            ref = {
                "path": report.relative_to(root).as_posix(),
                "sha256": hashlib.sha256(report.read_bytes()).hexdigest(),
            }
            index = report.parent / "release-evidence.json"
            cases = {
                key: {**ref, "outcome": "pass"}
                for key in ("a7-s20", "scheduler", "transfer-persistence")
            }
            data = {
                "candidate": candidate,
                "version": "1.2.3",
                "cases": cases,
                "capacityPerformance": ref,
                "liveAcceptance": ref,
            }

            def check(head, main):
                result = subprocess.run(
                    [sys.executable, str(GATE), "release", "--head", head, "--main", main, "--tag", "v1.2.3"],
                    cwd=root,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                return result.returncode, result.stdout + result.stderr

            index.write_text(json.dumps(data), encoding="utf-8")
            ready = commit()
            self.assertEqual(check(ready, ready)[0], 0)
            exit_code, message = check(ready, candidate)
            self.assertEqual(exit_code, 1)
            self.assertIn("tag commit must be in the main branch history", message)

            cases["a7-s20"].update(outcome="pending", reason="fixture lacks GPU evidence")
            index.write_text(json.dumps(data), encoding="utf-8")
            pending = commit()
            exit_code, message = check(pending, pending)
            self.assertEqual(exit_code, 1)
            self.assertIn("a7-s20: fixture lacks GPU evidence", message)

            report.write_text("Changed fixture evidence bytes.", encoding="utf-8")
            changed = commit()
            exit_code, message = check(changed, changed)
            self.assertEqual(exit_code, 1)
            self.assertIn("a7-s20 SHA-256 differs from the Git artifact", message)


if __name__ == "__main__":
    unittest.main()
