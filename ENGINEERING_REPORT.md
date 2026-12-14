# ReadPilot engineering verification · 14 December 2026

## Decision

Ready for emulator testing. Keep the package private. The original v1.0.0 implementation had useful adapters, analyses and UI, with independent publication paths that allowed stale work and a test suite that missed delivery across logout. The corrections and reproductions are documented in the [26-entry audit](AUDIT_REPORT.md).

## Changes

- SDK read authority now uses an abortable session, registration revision and active request group. Single-flight consumers wait independently. Old reads cannot replace newer local cache state. Writes apply a committed-attempt journal. Session changes terminate previous listeners. ReadPilot delegates optimistic state to the Firebase client.
- Full internal keys replace short hashes for equality. Private results remain memory-only. One authoritative cache layer handles each request. Revision-aware external writes and Firestore catalog transactions provide explicit conflict handling.
- Shadow, recommend and analyze can observe operations without additional billing probes. Feature/query regression thresholds and a JSON workload reference support local CI.
- Telemetry defaults off. The opt-in stream authenticates and sends numeric aggregates with ordinal labels. The read-only dashboard separates imported history, samples and telemetry snapshots. Benchmarks and cost assumptions remain local.

## File map

| Area | Main files |
| --- | --- |
| Execution | src/sdk.js, src/index.js, core, deduplication, listeners, cache, invalidation, adapters and synchronization under src |
| New mechanisms | src/adapters/revision-store.js, src/analytics/shadow.js, src/analytics/report.js |
| Reporting | src/analytics, src/recommendations, src/utilities, server/telemetry-server.js, public/index.html, app.js and style.css |
| Verification | test/races.test.js, test/quality.test.js, test/emulator.mjs, test/firestore.rules, firebase.json, e2e/dashboard.spec.js, playwright.config.js, scripts, benchmarks, tsconfig.json, test/consumer.ts and test/temporal.d.ts |
| Packaging | package.json, package-lock.json, types, .github/workflows/verify.yml, .gitignore |
| Developer guidance | README, CHANGELOG, DEVELOPMENT_STATUS, docs, examples, audit and this report |

## Gates

| Check | Original | Final |
| --- | --- | --- |
| Offline tests | Passed 37/37 | Passed 78/78, 75 unit plus 3 integration |
| Race reproductions | Failed all initial 15 against original | Passed all 15, included above |
| Firestore emulator | Not executed | Passed 7 subtests plus parent, 8/8 TAP |
| Browser | Not executed in baseline | Passed 5/5 Chrome cases |
| Benchmark | Passed original assertions with weak controls | Passed 15/15 paired executions and regression comparison |
| Build | Passed 23 name checks with no TS compilation | Passed 31 runtime exports, strict TS 5.9 fixtures and bundling |
| Installation | Initial dry run blocked by cache permissions, rerun passed | Passed pack dry-run, offline local tarball install, subpath execution and TS consumer |
| Stress | Short 600-request test | Passed three 100,000-request cycles |
| CLI, vanilla example and npm run verify | CLI passed | Passed |
| Hosted GitHub Actions | Not executed | Not executed. Workflow supplied |
| Staging and production | Not executed | Not executed. No authorization or cloud measurements |
| Native mobile, other browser engines and deployed framework applications | Not executed | Not executed |

No final executed gate failed or was skipped. Intermediate failures included Firebase's missing Temporal type in TS 5.9, missing MetricsCollector declarations, a broken analyzer subpath during editing and an ambiguous button selector in an added browser test. These were corrected and rerun. The Temporal type is supplied to the test compilation via a dev-only polyfill. The production runtime does not depend on it.

## Emulator and browser evidence

Firebase JS 12.19.0, CLI 13.35.1, Java 17 and local Firestore emulator 1.19.8 ran under demo-readpilot. Cases included direct Web SDK controls, ordered pagination, authenticated and denied access, writes and transforms, conflict retry, listener replay and changes from a second client, offline metadata, reconnect, racing transactional catalogs and a permission transition. Expected denied writes logged a permission error. No production credentials were loaded by the isolated runner.

Playwright ran all 14 sections in both themes at 1440×960, 1200×800, 768×1024 and 390×844. It checked viewport overflow, source filtering, report handling, clipboard and download initiation, oversize rejection, confirmations, cost controls, sample simulation, benchmark execution and telemetry. These are desktop Chrome viewport emulations. No device or full accessibility certification was performed.

## Performance

Node 20.19.6 / npm 10.8.2. Three cycles used 10,000 repeating identities, 1,000 feature labels, 64 L1 entries, periodic failures, slow loads, subscriptions, explicit invalidations and login/logout. With forced GC the baseline was 3,521,808 bytes, highest sampled in-workload heap 7,073,320 bytes and post-close samples 7,114,592, 7,185,568 and 7,184,864 bytes. Final heap was 7,183,432 bytes. Growth stayed below the 32 MiB guard. The heap did not return to baseline. These samples cannot establish long-term leak freedom.

The tested tarball has 56 files, 85,711 bytes compressed and 306,943 bytes unpacked. The browser ESM build measured 78,285 minified bytes for all exports and 2,186 bytes for analyzer-only use. There are zero required production dependencies and one optional Firebase peer.

## Paired synthetic workloads

All comparisons include full result equality. Values are returned documents except E, which uses subscription registrations. Calls count simulated storage loader invocations. Extra writes are maintenance writes. D and L begin with a prebuilt index. Deployment-specific transaction verification and initialization costs are excluded.

| Scenario | Calls before → after | Units before → after | Reduction | Extra writes | Total ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| A Parallel requests | 5 → 1 | 500 → 100 | 80% | 0 | 7.42 |
| B Repeated navigation | 20 → 1 | 2000 → 100 | 95% | 0 | 4.56 |
| C Public DTO across sessions | 100 → 1 | 10000 → 100 | 99% | 0 | 24.22 |
| D 45 + 98 services | 98 → 196 | 9261 → 196 | 97.88% | 98 | 33.14 |
| E Shared listener subscriptions | 0 → 0 | 10 → 1 | 90% | 0 | 1.79 |
| F Exact lookup · query redesign | 1 → 1 | 10000 → 1 | 99.99% | 0 | 8.45 |
| G Wallet · summary redesign | 10 → 12 | 520 → 62 | 88.08% | 1 | 1.18 |
| H Dashboard · summary redesign | 10 → 12 | 500000 → 50010 | 90% | 1 | 244.27 |
| I Mixed public, private and critical | 20 → 7 | 1010 → 106 | 89.5% | 0 | 2.81 |
| J Unique pages | 20 → 20 | 200 → 200 | 0% | 0 | 2.51 |
| K Continuous invalidation | 10 → 10 | 1000 → 1000 | 0% | 0 | 2.06 |
| L Concurrent administrators | 98 → 245 | 9261 → 245 | 97.35% | 98 | 44.23 |
| M Rapid account switches | 10 → 10 | 10 → 10 | 0% | 0 | 1.55 |
| N Offline and reconnect | 6 → 3 | 600 → 300 | 50% | 0 | 0.87 |
| O Frequent mutations | 20 → 10 | 2000 → 1000 | 50% | 0 | 3.54 |

See [machine-readable observations](verification/benchmarks.json) for memory deltas, timings, reused documents, source counters and storage costs. F–H involve query or data-model redesign. The zero improvements on J, K and M are expected. N simulates metadata separately from the real emulator reconnect check. The dashboard sample is explicitly synthetic. SDK reports measure loader outcomes and estimate avoided documents. Verified cloud usage remains unknown.

## Integration and next milestones

1. Install [the tested private tarball](verification/readpilot-1.0.0.tgz) in a development app using npm install with its absolute path. Follow [quick start](docs/QUICK_START.md) and run the demo-only emulator suite before integration. Start in analyze or shadow mode.
2. Test the intended host with actual authorization transitions, query converters, indexed pagination, simultaneous tabs and distributed storage failures. Evaluate durable invalidation and trusted backend reconciliation. Shadow estimates assume stable results within each window. Ordinal telemetry labels cannot establish identity across sessions.
3. Before any production pilot, validate staging, long-running load and rollback. Obtain separate approval for production instrumentation. Record billing independently and include writes, aggregation, indexes, rules and listeners.

No external deployment, publication, changes to other applications or production database access occurred. See [remaining limits](docs/PRODUCTION_READINESS.md).
