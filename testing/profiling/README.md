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
