# Release gates

**READY FOR EMULATOR TESTING** includes local development. Staging, controlled production pilot and general production remain unapproved.

- Local gates cover offline tests, strict consumer compilation, bundling, package smoke tests, bounded synthetic memory runs and comparable workload outputs.
- Emulator gates cover the modular Web SDK in Node, rules contexts, retries, offline behavior, cross-client listeners and transactional catalog publication. The harness does not test production credentials or replace load testing.
- Browser coverage uses a single Chromium engine with multiple simulated viewport sizes. Native mobile SDKs, Next deployment, Safari, Firefox and real devices remain unverified.
- Before staging, validate a real host application's auth lifecycle, authoritative read sources, connector failure behavior, trusted DTO schema, cross-tab races, index requirements and actual load distribution. Exercise multi-process conditional invalidation against the intended external store.
- Start staging in analyze or shadow. Compare against independent source results. Approve one public, read-mostly query with short TTL, explicit invalidation and monitored failures. Disable optimization and recreate the session on anomalies.
- A production pilot requires separate authorization, rollback ownership, a privacy review and independent cloud usage data. Compare matched intervals including retries, index, listener, summary, storage and write costs. No production savings were verified.
