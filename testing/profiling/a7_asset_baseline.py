"""Measure the audited A7 verification calls, without starting models or an actor."""
from argparse import ArgumentParser
from collections import Counter
from contextlib import contextmanager
import cProfile
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from time import perf_counter
from unittest.mock import patch


@contextmanager
def measure(label, asset_root, output):
    counts = Counter()
    original_open, original_rglob, original_sha = Path.open, Path.rglob, hashlib.sha256
    label_bytes = 0

    def opened(file, *args, **kwargs):
        nonlocal label_bytes
        mode = args[0] if args else kwargs.get("mode", "r")
        if mode in ("r", "rt", "rb"):
            counts["read_opens"] += 1
            if file.is_relative_to(asset_root):
                counts["asset_read_opens"] += 1
                label_bytes += file.stat().st_size
        return original_open(file, *args, **kwargs)

    def walked(file, *args, **kwargs):
        counts["recursive_walks"] += 1
        return original_rglob(file, *args, **kwargs)

    def digest(*args, **kwargs):
        counts["sha256_calls"] += 1
        return original_sha(*args, **kwargs)

    row = {"stage": label}
    started = perf_counter()
    with (
        patch.object(Path, "open", opened),
        patch.object(Path, "rglob", walked),
        patch.object(hashlib, "sha256", digest),
    ):
        try:
            yield row
        finally:
            row.update(counts)
            row["asset_file_bytes_opened"] = label_bytes
            row["wall_ms"] = (perf_counter() - started) * 1000
            output.append(row)


def verify(inference, config_path, profiler):
    sys.path.insert(0, str(inference / "algorithms/a7-fusion/src"))
    sys.path.insert(0, str(inference))
    from a7_fusion import CALCULATION_PARAMETERS
    from a7_fusion.assets import configuration
    from a7_fusion.deployment import ROLE, bind_profile, model_files
    from runtime.releases.local import LocalCatalog

    root = Path(json.loads(config_path.read_text())["assetRoot"]).resolve(strict=True)
    release = {
        "algorithmId": "a7-fusion",
        "calculationParameters": CALCULATION_PARAMETERS,
        "models": [{"role": ROLE, "files": model_files(root)}],
    }
    profile = {
        "algorithmId": "a7-fusion", "runtimeConfigPath": str(config_path),
        "models": {"device": "cuda:0", "dtype": "float32", "gpuUuid": "benchmark-only", "gpuMemoryLimitMiB": 1024},
    }
    rows = []
    profiler.enable()
    try:
        with measure("node-admission/model-binding", root, rows):
            bind_profile(release, profile, {ROLE: str(root)})
        with measure("actor-construction/configuration-only", root, rows):
            configuration(config_path, verify_contents=True)
        with measure("catalog-construction", root, rows):
            catalog = LocalCatalog({"benchmark-a7": profile})
        for _ in range(3):
            with measure("catalog-get", root, rows):
                catalog.get("benchmark-a7")
    finally:
        profiler.disable()
    return rows


def suite(args):
    from hashlib import sha256
    sys.path.insert(0, str(args.inference_root / "algorithms/a7-fusion/src"))
    from a7_fusion import VERSION

    profiler = cProfile.Profile()
    if args.config:
        rows = verify(args.inference_root, args.config.resolve(strict=True), profiler)
        result = {"fixture": False, "stages": rows}
    else:
        with tempfile.TemporaryDirectory(prefix="wf-a7-verify-") as tmp:
            root = Path(tmp)
            asset = root / "payload.bin"
            asset.write_bytes(bytes(range(256)) * 16384)
            original_hash = sha256(asset.read_bytes()).hexdigest()
            manifest = root / "asset-manifest.json"
            manifest.write_text(json.dumps({
                "schemaVersion": 1, "version": VERSION,
                "files": [{"path": asset.name, "byteLength": asset.stat().st_size, "sha256": original_hash}],
            }))
            with tempfile.TemporaryDirectory(prefix="wf-a7-profile-") as profile:
                config = Path(profile) / "runtime.json"
                config.write_text(json.dumps({
                    "schemaVersion": 1, "device": "cuda:0", "dtype": "float32", "assetRoot": str(root),
                    "assetManifestSha256": sha256(manifest.read_bytes()).hexdigest(),
                }))
                rows = verify(args.inference_root, config, profiler)
                size = asset.stat().st_size
                from a7_fusion.assets import configuration
                asset.write_bytes(b"\x00" * size)
                try:
                    configuration(config, verify_contents=True)
                except ValueError as error:
                    if str(error) != "A7_ASSET_CONTENT_CHANGED":
                        raise
                else:
                    raise AssertionError("A7 accepted the changed asset")
        result = {"fixture": True, "payload_bytes": size, "stages": rows, "changed_content_rejected": True}
    args.profile.parent.mkdir(parents=True, exist_ok=True)
    profiler.dump_stats(args.profile)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump({
            **result, "inference_commit": args.revision,
            "scope": "A7 verification only; no GPU or inference calls; bytes are sizes of opened asset files",
        }, stream, indent=2)
        stream.write("\n")


def main():
    parser = ArgumentParser(__doc__)
    parser.add_argument("--inference-root", type=Path, required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--config", type=Path)
    parser.add_argument("--profile", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.inference_root = args.inference_root.resolve(strict=True)
    suite(args)


if __name__ == "__main__":
    main()
