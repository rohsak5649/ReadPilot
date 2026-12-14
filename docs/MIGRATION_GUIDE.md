# Migrating an application

1. Save baseline measurements before changing behavior. Install from the private tarball and keep the existing authenticated Firebase client.
2. Register existing getDocs, getDoc or onSnapshot operations. Use a separate key for each static operation. Keep critical operations on server-authoritative paths.
3. Replace one call at a time and verify IDs, fields, order, metadata, errors and authorization. Start with analyze. Use shadow to compare candidate reuse windows.
4. Wire writes through the adapters, including batch commit and transaction retry handling. For other writers use a listener or explicit invalidation. On account changes close the old engine and create new registrations.
5. Enable dedupe on suitable requests first. Consider bounded TTL reuse only after checking freshness. Re-run comparison and budget tests. Use setBypass(true) or create a fresh analyze instance to roll back.

## Behavior changes in this private checkout

Pending calls reject on session changes. Private persistence is disabled. Persistent or server reuse is limited to public DTOs. External shared stores require conditional writes. Optimistic writes are handled by the host database client's pending-write state. Pass a local token for live telemetry. Legacy telemetry is disabled until configured. Saving a full report locally preserves developer labels. All published package decisions remain deferred.
