# Troubleshooting

| Symptom | Check |
| --- | --- |
| Unexpected misses | Confirm optimize mode, policy, cache or dedupe, TTL, query identity, source metadata, matching parameters and session. Unsupported values bypass optimization |
| Old data | Explicitly invalidate the registration, check listeners and permission changes, use a server-only read, and discard stale UI state |
| AbortError | Discard work from a retired session. Recreate references before reading again |
| Missing listener data | Check active subscribers, visibility, access rules and the error callback. Re-register after a terminal error |
| Catalog conflict | Reload a current revision and retry within a bound. Reconcile gaps from a trusted ordered source |
| No telemetry | Check token on both endpoints, port, exact loopback origin and payload size. Reports can be imported without telemetry |
| Browser suite unavailable | Install Chrome locally or run CI with Playwright Chromium. Port 14273 is reserved for isolated tests |
| Emulator unavailable | Verify Java 17, npm ci, a free port 18086 and local download access. Do not substitute a real Firebase project |
| npm cache permission error | Use a writable project-local cache with npm --cache .local/npm. Avoid global ownership changes |
| Temporal type error | Firebase 12.19 declarations reference Temporal.Instant. The TS 5.9 test fixture uses @js-temporal/polyfill types in test/temporal.d.ts |
