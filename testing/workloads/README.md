# Wayfarer workloads

Run from the Wayfarer checkout with its locked npm dependencies. The runner uses Core and real NativeEndpoint file transfer. It allocates a private temp directory and verifies the copied bytes independently. It never targets a machine supplied by a workload manifest.

```sh
mkdir -p .local/v04
node --cpu-prof --cpu-prof-dir=.local/v04 --import tsx testing/workloads/transfer.ts testing/workloads/local-transfer-smoke.json .local/v04/transfer-smoke.json
```

The manifest controls the seed, admitted test size, arrival schedule (closed/constant/burst/step), client population, transfer concurrency, source layout, file size, deadline, and peak RSS guard. The default `shared` layout gives every job the same source path to exercise path locks. `distinct` assigns separate paths and checks each destination against its own generated content. Check measured `peakRuns` alongside requested concurrency. Optional `runningTransfersPerEndpoint` sets the active transfer budget for every endpoint touched by a task. An endpoint used as both source and destination consumes one share. In open-loop workloads the client population does not limit offered requests; the recorded arrival schedule and the transfer concurrency are authoritative. The fixture prep cap protects temporary storage. RSS and deadline sampling trigger cancellation of the runner's own operations. This guard is for the isolated workload and is not a service capacity setting.

The report retains per-job offered/sent/completed timestamps, queue wait, service span, outcome, actual bytes, and integrity status. The end-to-end distribution is for validated successful copies; failure and cancellation counts retain the rest of the denominator. Timings based on fewer than 100 samples explicitly mark the tail as a short-run observation. CPU and RSS cover the harness process, and leases/buffers are read from the actual transfer subsystem. Compare the two source layouts under the same workload to expose scheduler contention. Aggregate syscall wall spans include avoidable and unavoidable waits across threads.

For a comparison, retain the manifest, revision, profile, and report together. Use an unused path for each report. Avoid comparing a generated report from a dirty checkout with a release candidate.

Run one burst with an explicit queue boundary to validate backpressure. Its success criterion permits expected capacity rejection and requires all other copies to verify. Run a clean checkout for a genuine profile.
```sh
node --import tsx testing/workloads/transfer.ts testing/workloads/local-transfer-queue.json .local/v04/queue.json
node testing/workloads/sweep.mjs testing/workloads/local-transfer-sustained.json .local/v04/sweep
```
The sweep varies both configured transfer concurrency and closed-loop client population. It produces observations, not a release claim. Its default workload is deliberately short; use a reviewed sustained manifest near the target resource and saturation limit for capacity decisions.
