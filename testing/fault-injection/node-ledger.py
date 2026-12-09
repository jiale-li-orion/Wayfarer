"""Verify SQLite failure and replay against a pinned inference-service NodeLedger."""

from argparse import ArgumentParser
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def exercise(ledger_type, root):
    local = ledger_type(root / "faulted")
    peer = ledger_type(root / "independent")
    command = {
        "commandSequence": 1,
        "kind": "START",
        "assignment": {"executionId": "infexec_" + "a" * 32},
    }

    # SQLite aborts the cursor write after NodeLedger has inserted the command.
    with local.connect() as db:
        db.execute(
            """CREATE TRIGGER fixture_cursor_failure BEFORE INSERT ON meta
               WHEN NEW.key = 'cursor'
               BEGIN SELECT RAISE(ABORT, 'fixture cursor write rejected'); END"""
        )
    try:
        local.receive_command(command)
    except sqlite3.IntegrityError as error:
        require(str(error) == "fixture cursor write rejected", "unexpected SQLite error")
    else:
        raise AssertionError("the transaction should have failed")
    restarted = ledger_type(root / "faulted")
    require(restarted.meta("cursor", 0) == 0, "fault advanced the cursor")
    require(restarted.pending_commands() == [], "fault left a partially committed command")
    peer.receive_command(command)
    require(peer.pending_commands() == [command], "independent ledger stopped advancing")

    with restarted.connect() as db:
        db.execute("DROP TRIGGER fixture_cursor_failure")
    restarted.receive_command(command)
    restarted.receive_command(command)
    restarted = ledger_type(root / "faulted")
    require(restarted.meta("cursor") == 1, "replay did not advance the cursor")
    require(restarted.pending_commands() == [command], "replay did not leave exactly one command")
    restarted.processed(1)
    require(ledger_type(root / "faulted").pending_commands() == [], "processing did not persist")

    for ledger in (restarted, peer):
        with ledger.connect() as db:
            require(db.execute("PRAGMA quick_check").fetchone()[0] == "ok", "invalid ledger")
    return {
        "fault": "sqlite cursor write abort",
        "partialCommand": False,
        "cursorAfterFailure": 0,
        "independentLedgerAdvanced": True,
        "pendingAfterRepeatedSubmission": 1,
        "pendingAfterProcessingAndRestart": 0,
        "integrityCheck": "ok",
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("inference_root", type=Path)
    args = parser.parse_args()
    sys.path.insert(0, str(args.inference_root.resolve(strict=True)))
    from runtime.node.ledger import NodeLedger

    with TemporaryDirectory(prefix="wf-node-ledger-") as directory:
        print(json.dumps(exercise(NodeLedger, Path(directory)), indent=2))


if __name__ == "__main__":
    main()

