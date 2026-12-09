# Wayfarer workloads

Run from the Wayfarer checkout with its locked npm dependencies. The runner uses Core and real NativeEndpoint file transfer. It allocates a private temp directory and verifies the copied bytes independently. It never targets a machine supplied by a workload manifest.

```sh
mkdir -p .local/v04
node --cpu-prof --cpu-prof-dir=.local/v04 --import tsx testing/workloads/transfer.ts testing/workloads/local-transfer-smoke.json .local/v04/transfer-smoke.json
```

The manifest controls the seed, admitted test size, arrival schedule (closed/constant/burst/step), client population, transfer concurrency, file size, deadline, and peak RSS guard. In open-loop workloads the client population does not limit offered requests; the recorded arrival schedule and the transfer concurrency are authoritative. The fixture prep cap protects temporary storage. RSS and deadline sampling trigger cancellation of the runner's own operations. This guard is for the isolated workload and is not a service capacity setting.

The report retains per-job offered/sent/completed timestamps and queue wait, outcome, actual bytes, and integrity status. The end-to-end distribution is for validated successful copies; failure and cancellation counts retain the rest of the denominator. Timings based on fewer than 100 samples explicitly mark the tail as a short-run observation. CPU and RSS cover the harness process, and leases/buffers are read from the actual transfer subsystem. No disk/lock attribution follows from the Node CPU profile alone.

For a comparison, retain the manifest, revision, profile, and report together. Use an unused path for each report. Avoid comparing a generated report from a dirty checkout with a release candidate.
