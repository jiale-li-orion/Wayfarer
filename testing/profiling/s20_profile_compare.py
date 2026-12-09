"""Collect aggregate S20 placement evidence from isolated benchmark receipts."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import re
from statistics import median

ROLES = ("asr", "v22", "emotion_text", "numeric")
COUNTERS = ("hashed_files", "hashed_bytes", "reused_files", "reused_bytes", "hash_ms", "check_ms")
GPU_FIELDS = (
    "deviceFingerprint", "cpuCount", "totalBudgetMiB", "sampleHz", "maximumSampleGapMs",
    "baselineFramebufferMiB", "peakFramebufferMiB", "peakOwnedComputeMiB",
    "remainingOwnedProcesses", "remainingOwnedGpuProcesses",
)


def read(path):
    return json.loads(path.read_bytes())


def require(test, message):
    if not test:
        raise ValueError(message)


def runtime_events(path):
    by_job = {}
    for line in path.read_text().splitlines():
        if not line.startswith("{"):
            continue
        event = json.loads(line)
        stage = event.get("stage")
        if stage not in {"runtime.load", "runtime.execute"}:
            continue
        job = event["job_id"]
        events = by_job.setdefault(job, {})
        require(stage not in events, "duplicate runtime observation")
        events[stage] = event
    return by_job


def collect(root, arm, events, manifest):
    folder = root / arm
    receipt = read(folder / "receipt.json")
    gpu = read(root / (arm + ".gpu.json"))
    require(
        receipt["allCompleted"] and receipt["allFrozenEquivalent"] and gpu["passed"]
        and not gpu["remainingOwnedProcesses"] and not gpu["remainingOwnedGpuProcesses"]
        and not gpu["externalComputeSeen"] and not gpu["budgetExceeded"],
        "unqualified run or guard",
    )
    attempts = {}
    for fact in (folder / "state/jobs").glob("*/attempt-*/http-observation.private.json"):
        job = read(fact)["jobId"]
        fingerprint = sha256(job.encode()).hexdigest()[:16]
        require(fingerprint not in attempts, "ambiguous attempt fingerprint")
        attempts[fingerprint] = (job, fact.parent)
    rows = []
    for wave in receipt["waves"]:
        require(wave["offered"] == wave["verified"] == 1, "expected a qualified serial request")
        request, = wave["requests"]
        job, attempt = attempts.pop(request["jobFingerprint"])
        observed = events[job]
        execution = observed["runtime.execute"]
        load = observed.get("runtime.load")
        require(bool(load) == wave["cold"], "resident lifetime mismatch")
        require(execution["cache_hit"] == (not wave["cold"]), "incorrect runtime cache identity")
        require(execution["outcome"] == "succeeded", "failed runtime execution")
        if load:
            require(load["outcome"] == "succeeded", "failed runtime load")
        counts = {}
        for role in ROLES:
            value = read(attempt / "s20/receipts" / (role + ".stage.private.json"))
            require(
                value["status"] == "passed" and value["audit"]["weights_manifest_sha256"] == manifest,
                "role result is not bound to the benchmark asset version",
            )
            asset = value["audit"]["assetCheck"]
            counts[role] = {key: asset[key] for key in COUNTERS}
        rows.append({
            "cold": wave["cold"],
            "milliseconds": request["apiMs"],
            "loadMs": load["duration_ms"] if load else None,
            "executionMs": execution["duration_ms"],
            "frozenEquivalent": request["quality"]["passed"],
            "roleAssetChecks": counts,
        })
    require(not attempts and len(rows) > 1 and sum(row["cold"] for row in rows) == 1, "incomplete run")
    require(all(row["frozenEquivalent"] for row in rows), "missing independent equivalence")
    warm = [row for row in rows if not row["cold"]]
    return {
        "workloadSha256": receipt["workloadId"],
        "backend": receipt["decoderBackend"],
        "gpu": {key: gpu[key] for key in GPU_FIELDS if key in gpu},
        "coldMs": next(row["milliseconds"] for row in rows if row["cold"]),
        "warmMedianMs": median(row["milliseconds"] for row in warm),
        "warmMedianHashedBytes": median(
            sum(counts["hashed_bytes"] for counts in row["roleAssetChecks"].values()) for row in warm
        ),
        "requests": rows,
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("trial", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--revision", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.revision):
        parser.error("provide a full inference-service revision")
    stage = read(args.trial / "stage.json")
    manifest = stage["manifestSha256"]
    events = runtime_events(args.trial / "paired-profile.log")
    nfs, ext4 = (collect(args.trial, arm, events, manifest) for arm in ("nfs", "ext4"))
    for key in ("workloadSha256", "backend"):
        require(nfs[key] == ext4[key], "different benchmark " + key)
    for key in ("deviceFingerprint", "cpuCount", "totalBudgetMiB"):
        require(nfs["gpu"][key] == ext4["gpu"][key], "different GPU allocation " + key)
    require(nfs["warmMedianHashedBytes"] > ext4["warmMedianHashedBytes"], "asset reuse was not observed")
    result = {
        "inferenceCommit": args.revision,
        "assetManifestSha256": manifest,
        "placement": {key: stage[key] for key in ("files", "bytes", "seconds")},
        "nfs": nfs,
        "ext4": ext4,
    }
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(result, output, indent=2)
        output.write("\n")


if __name__ == "__main__":
    main()

