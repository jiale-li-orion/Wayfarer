# Cross-repository verification profiles

The A7 fixture probe uses the audited code in inference-service. It invokes model binding, the exact configuration/verification entry at the start of the A7 Actor constructor, and catalog construction/get separately. It records filesystem opens, asset file sizes, SHA-256 calls, tree walks and a cProfile file. It does not import a running neural model. This explains CPU verification and the hot catalog lookup, not GPU startup or inference latency.

```sh
python3 testing/profiling/a7_asset_baseline.py \
  --inference-root <fixed-inference-service-checkout> \
  --revision <commit> \
  --output .local/v04/a7-fixture.json \
  --profile .local/v04/a7-fixture.pstats
```

The default input is a generated release fixture with a same-size changed-asset negative control. An authorized configuration can be specified with `--config`; that path and its weights are read without staging or modifying the deployment. Run actual Actor startup and model request measurement separately under the workload owner's resource budget. For S20 use the provider's published per-role asset metrics rather than infer reuse from omission of reads.

## Wayfarer transfer process

```sh
node testing/profiling/transfer-profile.mjs \
  testing/workloads/local-transfer-sustained.json .local/v04/transfer-profile --syscalls
```

The runner writes Node CPU samples, sampled heap allocations, a summary by frame and stack, and the workload report. CPU samples cover the subprocess, including fixture setup and cleanup. Inclusive stacks overlap their descendants. The workload report's elapsed window covers offered requests through job and integrity checks. Heap sampling measures JavaScript allocation samples, while peak RSS includes native memory.

On Linux, `--syscalls` adds a separate strace aggregate and its own workload report. The syscall wall spans include time blocked or descheduled in each syscall. Overlapping thread spans are added. Filesystem syscall time is distinct from device service time, and futex time includes idle workers. Use the shared-source versus distinct-source queue measurements to attribute the path-lock effect.
