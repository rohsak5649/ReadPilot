# SDK reference

The package root exports the ESM SDK. Type declarations are in [types/index.d.ts](../types/index.d.ts).

| Entry | Behavior |
| --- | --- |
| new ReadPilot(options) | Accepts project, mode, session, queries, ttlMs, maxEntries, maxBytes, cacheVersion, timeoutMs, budgets, queryBudgets, sessionBudget, warnThresholdRatio, onAlert, listenerGracePeriodMs, persistentCache, serverCache, telemetry and bypass |
| registerQuery(key, config) | Bind a stable label to read(params) and optional listen(next, error, params). Replacement retires prior work and streams |
| get(key, options) | Returns original adapter result. Options include feature, params, signal, timeoutMs and forceRefresh |
| refresh(key, options) | Retire every cached variant for this registration and run again. Concurrent identical callers can join the new load |
| invalidate(key), invalidateByTag(tag), invalidateCollection(path) | Detach outstanding reads and remove matching entries. Tag counts refer to memory entries. Shared-store maintenance may be queued |
| applyMutation(change), clearCache({keepPublic}) | Invalidate dependencies or patch eligible local DTOs. Changes contain collection, id, type and data |
| watch(key, next, error, options) | Returns an idempotent unsubscribe. Options include params, pauseWhenHidden and gracePeriodMs |
| setVisibility(visible) | Pause or reattach opted-in streams |
| setSession(changes), logout(), close() | Abort old waits. Close is terminal |
| subscribe(fn), report(), exportReport() | Observe local activity, read an aggregate snapshot or serialize JSON |
| assertBudgets(), compareBaseline(previous, options) | Throw for budget violations or return a regression diff. Default tolerance is 20% and five documents. Override percentages in features or queries maps |
| setBypass(flag), setMode(mode) | Change future execution and retire cached state. Recreate existing subscriptions to change their sharing policy |

Modes are analyze (default), recommend, shadow and optimize. Shadow evaluates pending joins, TTL windows of 5, 15, 30, 60 and 300 seconds, session reuse and simultaneous listener opportunities. It excludes known native cache responses, unknown document counts and critical reads. The model conservatively drops all windows on observed invalidation. It cannot detect unobserved database changes or prove billable savings. It uses the observed workload and can overestimate reuse when data changes.

The query flags cache, dedupe, persist, sharedServerCache, shareListener and staleIfError require explicit true. Default policy is private. Public permits shared DTOs. Realtime uses explicit opt-in. Critical bypasses ReadPilot caching and coalescing. Choose a server-only Firebase function for critical reads. See [cache details](CACHE_CONSISTENCY.md).

The write adapters accept the native Firebase function as first argument. Use pilot.writes.wrapWriteBatch(writeBatch(db)) and pilot.writes.runTransaction(runTransaction, db, callback, {maxAttempts: 4}). The transaction wrapper forwards native options separately from invalidateTags and onMaintenanceError. Set, update and delete are chainable. Publish happens after commit.
