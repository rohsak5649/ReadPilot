# Architecture

Previously L1, persistent hits, server reads, forced reads and background loads made separate publication decisions. The SDK now owns the session and registration boundaries. An active group object acts as the authority for local publication, so old operations need no permanent version map.

```text
get / refresh / background
  -> resolve registration and copy ordinary parameter values
  -> capture session signal and canonical identity
  -> policy gate
      -> analyze, recommend, shadow, critical or bypass -> source
      -> public shared DTO -> server flight -> store lookup -> loader -> conditional write
      -> public persistent DTO -> storage lookup -> local flight -> revision check
      -> session snapshot -> memory lookup -> local flight -> current group check
  -> measure outcome -> check delivery signal -> consumer

watch -> identity + visibility policy -> source generation -> invalidation -> subscribers
write -> native commit -> winning journal -> detach reads -> invalidate or patch
session change -> abort old waits -> discard cache, streams, counters and shadow history
```

One cache authority is selected per registration. A second local copy of a remote result would need a reliable coherence channel. Avoiding promotion removes that requirement and preserves expiration. A public cache must have equivalent public data for every client of its namespace.

Identity construction is proportional to serialized input plus sorting object keys. Normal L1 operations use maps with expected constant-time lookup, bounded sampling and LRU eviction. Tag removal scans registrations and active identities. Local mutation patching can scan cached variants and sort rows in O(n log n). L2 writes scan and order the bounded storage namespace. Listener joins scan active streams. Analytics uses up to 500 rows per dimension, 64 feature references per query and 256 latency samples per row. Reports sort samples only on demand. Explicit subscribers requesting every report pay the reconstruction cost.

Callers own the lifetime of registrations, pending loaders and subscriptions. Deadlines detach waits. The SDK cannot terminate arbitrary promises or undo an accepted Firestore commit. Separate analysis helpers in readpilot/analyzer are process-local utilities without the main coordinator's session or policy guarantees.
