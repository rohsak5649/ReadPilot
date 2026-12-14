# Workload methodology

Run `npm run benchmark` and inspect .local/benchmarks.json. Each side constructs its own deterministic data and executes the workload. The simulated storage adapter counts calls and returned documents. All scenarios compare full ordered outputs and final source data, including user and cache metadata where present. A mismatch throws. Memory deltas are process heap observations subject to garbage collection. Timings include JavaScript fixture and copying costs. They cannot forecast production latency.

A–C examine coalescing, TTL and shared public DTOs. D begins with a provisioned snapshot of 45 services and adds 98 in sequence. Each optimized edit reads a service and snapshot and writes one snapshot. L races pairs of administrators and counts conflict reloads. Initial provisioning is excluded on both sides. A Firestore transaction adds verification reads absent in this simulated store. E counts source subscriptions. F is an indexed lookup redesign. G and H include initial summary materialization and ten lookups. I mixes access policies. J–O exercise unique pages, invalidation, concurrency, account switching, simulated offline metadata and mutations.

Regression comparison uses the checked-in optimized counters by scenario. E is in registrations. A new reference must be deliberately reviewed. For application CI, save a representative pilot.report() and pass it to compareBaseline. Use the same workload, labels and session boundaries. New features have unknown percentage growth from zero. Absolute growth controls that case.

| Evidence | Interpretation |
| --- | --- |
| Measured | Invoked loaders, observed SDK document counts, cache hits, adapter events |
| Estimated | Reuse assuming each avoided call would return the same documents, hypothetical shadow opportunities and user-supplied price scenarios |
| Simulated | Deterministic A–O workloads on local adapters |
| Verified cloud usage | Unavailable. No billing integration ran |

Empty results, missing documents, index entries, dependent Rules reads, aggregation, retries, listener reconnects, native cache and maintenance operations can differ from loader output. No conversion from snapshot size to a bill is justified here. An average across these scenarios would mix incompatible units.
