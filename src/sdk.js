import { createAnalyzer, createSmartCache } from './index.js';
import { Shadow } from './analytics/shadow.js';
import { verifyQueryEquality, buildQueryIdentity } from './core/query-identity.js';
import { SessionScope } from './core/session-scope.js';
import { DATA_POLICIES, resolveExecutionPolicy } from './core/policies.js';
import { MemoryCache } from './cache/memory-cache.js';
import { PersistentCache } from './cache/persistent-cache.js';
import { ServerSharedCache, buildCdnHeaders } from './cache/server-cache.js';
import { waitFor, SingleFlight } from './deduplication/single-flight.js';
import { ListenerManager } from './listeners/listener-manager.js';
import { InvalidationEngine, tryPatchQuerySnapshot } from './invalidation/invalidation-engine.js';
import { createWriteAdapters } from './invalidation/write-adapters.js';
import { firestoreQuery, firestoreDoc, firestoreAggregate } from './adapters/firestore-web.js';
import { PLATFORM_ADAPTERS, createCustomAdapter } from './adapters/platform-adapters.js';
import { MetricsCollector, calculateNetReduction } from './analytics/metrics-collector.js';
import { BudgetManager } from './analytics/budgets.js';
import { TelemetryClient } from './analytics/telemetry-client.js';
import { generateRecommendations } from './recommendations/recommendation-engine.js';
import { MaterializedCatalogAdapter } from './synchronization/materialized-catalog.js';
import { SummaryEngine, DistributedCounter } from './synchronization/summary-engine.js';
import { sanitizeLabel, redactString, redactObject } from './utilities/redaction.js';

export {
  createAnalyzer,
  createSmartCache,
  firestoreQuery,
  firestoreDoc,
  firestoreAggregate,
  DATA_POLICIES,
  buildQueryIdentity,
  SessionScope,
  MemoryCache,
  PersistentCache,
  ServerSharedCache,
  buildCdnHeaders,
  SingleFlight,
  ListenerManager,
  InvalidationEngine,
  tryPatchQuerySnapshot,
  MetricsCollector,
  calculateNetReduction,
  BudgetManager,
  TelemetryClient,
  generateRecommendations,
  MaterializedCatalogAdapter,
  SummaryEngine,
  DistributedCounter,
  PLATFORM_ADAPTERS,
  createCustomAdapter,
  redactString,
  redactObject,
};

function notify(fn, value) {
  try {
    fn?.(value);
  } catch (error) {
    console.error('ReadPilot callback failed', error);
  }
}

function measureSnapshotSize(snapshot, kind) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  if (Number.isSafeInteger(snapshot.size) && snapshot.size >= 0) return snapshot.size;
  // DocumentSnapshot support: exists() -> 1 or 0
  if (kind === 'document' && typeof snapshot.exists === 'function') {
    return snapshot.exists() ? 1 : 0;
  }
  return null;
}

function capture(value, seen = new WeakMap(), depth = 0) {
  if (!value || typeof value !== 'object' || depth > 12) return value;
  if (value instanceof Date) return new Date(value);
  if (value instanceof Uint8Array) return value.slice();
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return value;
  if (seen.has(value)) return seen.get(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const result = Array.isArray(value) ? [] : {};
  seen.set(value, result);
  for (const d of Object.values(descriptors))
    if ('value' in d) d.value = capture(d.value, seen, depth + 1);
  return Object.defineProperties(result, descriptors);
}

export class ReadPilot {
  #queries = new Map();
  #pendingByIdentity = new Map();
  #memoryCache;
  #persistentCache;
  #serverCache;
  #singleFlight = new SingleFlight();
  #listenerManager;
  #invalidationEngine = new InvalidationEngine();
  #metrics;
  #budgets;
  #session;
  #telemetry;
  #subscribers = new Set();
  #closed = false;
  #mode;
  #bypass = false;
  #project;
  #defaultTtlMs;
  #defaultTimeoutMs;
  #writes;

  constructor({
    project = 'Local project',
    mode = 'analyze',
    bypass = false,
    queries = {},
    ttlMs = 30000,
    maxEntries = 100,
    maxBytes = 16 * 1024 * 1024,
    cacheVersion = '1',
    persistentCache = null,
    serverCache = null,
    timeoutMs = 0,
    listenerGracePeriodMs = 0,
    budgets = {},
    queryBudgets = {},
    sessionBudget = null,
    warnThresholdRatio = null,
    onAlert = null,
    session = {},
    telemetry = null,
    now = Date.now,
  } = {}) {
    if (!['analyze', 'recommend', 'shadow', 'optimize'].includes(mode)) {
      throw new RangeError('Unknown mode');
    }
    this.#mode = mode;
    this.#bypass = Boolean(bypass);
    this.#project = sanitizeLabel(project);
    this.#now = now;
    this.#shadow = new Shadow();
    this.#defaultTtlMs = ttlMs;
    this.#defaultTimeoutMs = timeoutMs;

    this.#session =
      session instanceof SessionScope ? session : new SessionScope({ projectId: project, ...session });

    this.#memoryCache = new MemoryCache({
      defaultTtlMs: ttlMs,
      maxEntries,
      maxBytes,
      version: cacheVersion,
      now,
    });

    this.#persistentCache =
      persistentCache instanceof PersistentCache
        ? persistentCache
        : persistentCache
          ? new PersistentCache({ ...persistentCache, version: cacheVersion, now })
          : null;

    this.#serverCache = serverCache instanceof ServerSharedCache ? serverCache : null;

    this.#listenerManager = new ListenerManager({
      gracePeriodMs: listenerGracePeriodMs,
      now,
    });

    this.#budgets = new BudgetManager({
      featureBudgets: budgets,
      queryBudgets,
      sessionBudget,
      warnThresholdRatio,
      onAlert,
    });

    this.#metrics = new MetricsCollector({ now, budgets: this.#budgets });
    this.#telemetry =
      telemetry instanceof TelemetryClient
        ? telemetry
        : new TelemetryClient(telemetry ?? { enabled: false });

    this.#detach = this.#session.onChange(() => {
      this.#reset();
      this.#budgets.reset();
      this.#metrics = new MetricsCollector({ now, budgets: this.#budgets });
      this.#publish();
    });

    for (const [key, query] of Object.entries(queries)) {
      this.registerQuery(key, query);
    }

    this.#writes = createWriteAdapters(this);
  }

  get writes() {
    return this.#writes;
  }

  get mode() {
    return this.#mode;
  }

  get bypass() {
    return this.#bypass;
  }

  get session() {
    return this.#session.snapshot();
  }

  registerQuery(key, config) {
    this.#ensureOpen();
    sanitizeLabel(key);
    if (typeof config?.read !== 'function') {
      throw new TypeError('Missing loader for ' + key);
    }
    for (const n of [config.ttlMs, config.staleWhileRevalidateMs, config.staleIfErrorMs]) {
      if (n !== undefined && (!Number.isSafeInteger(n) || n < 0 || n > 2147483647))
        throw RangeError('Invalid query TTL');
    }
    if (
      config.jitter !== undefined &&
      (!Number.isFinite(config.jitter) || config.jitter < 0 || config.jitter > 1)
    )
      throw RangeError('Invalid jitter');
    if (!Object.values(DATA_POLICIES).includes(config.policy ?? 'private'))
      throw RangeError('Invalid policy');
    if (
      config.tags !== undefined &&
      (!Array.isArray(config.tags) || !config.tags.every((t) => typeof t === 'string'))
    )
      throw TypeError('Invalid tags');
    const old = this.#queries.get(key);
    if (old) {
      this.#detachQuery(key, true);
      this.#listenerManager.removeLabel(key);
    }
    const d = capture(config.descriptor);
    const tags = [...(config.tags ?? [])];
    if (d?.collectionPath) tags.push('collection:' + d.collectionPath);
    if (d?.documentPath) tags.push('collection:' + d.documentPath.split('/').slice(0, -1).join('/'));
    if (d?.collectionGroup) tags.push('group:' + d.collectionGroup);
    const equivalent =
      old &&
      config.queryObject &&
      verifyQueryEquality(old.queryObject, config.queryObject, config.queryEqual);
    this.#queries.set(key, {
      ...config,
      descriptor: d,
      policy: config.policy ?? 'private',
      tags,
      tag: 'query:' + key,
      revision: old ? crypto.randomUUID() : 0,
      representative: equivalent ? old.queryObject : config.queryObject,
    });
    return this;
  }

  setMode(mode) {
    this.#ensureOpen();
    if (!['analyze', 'recommend', 'shadow', 'optimize'].includes(mode)) {
      throw new RangeError('Unknown mode');
    }
    if (this.#mode !== mode) this.clearCache();
    this.#mode = mode;
    this.#publish();
  }

  setBypass(enabled) {
    this.#ensureOpen();
    if (this.#bypass !== Boolean(enabled)) this.clearCache();
    this.#bypass = Boolean(enabled);
    this.#publish();
  }

  setSession(updates) {
    this.#ensureOpen();
    return this.#session.update(updates);
  }

  logout() {
    this.#ensureOpen();
    this.#session.logout();
  }

  setVisibility(visible) {
    this.#ensureOpen();
    this.#listenerManager.setVisibility(visible);
  }

  refresh(key, options = {}) {
    return this.get(key, { ...options, forceRefresh: true });
  }

  #authority = new AbortController();
  #detach;
  #now;
  #shadow;

  #reset() {
    const previous = this.#authority;
    this.#authority = new AbortController();
    this.#singleFlight.clear();
    this.#pendingByIdentity.clear();
    this.#memoryCache.clear();
    this.#listenerManager.closeAll();
    this.#shadow = new Shadow();
    previous.abort(new DOMException('ReadPilot session changed', 'AbortError'));
  }
  #identity(key, query, params) {
    const identity = buildQueryIdentity({
      label: key,
      descriptor: query.descriptor,
      params,
      scope: this.#session,
      policy: query.policy,
    });
    if (!identity.cacheable) return identity;
    // Native adapters are bound to a single immutable reference. Equality
    // is checked against the representative retained by this registration.
    if (
      query.queryObject &&
      !verifyQueryEquality(query.representative, query.queryObject, query.queryEqual)
    ) {
      return { cacheable: false, key: null };
    }
    identity.key = JSON.stringify([
      this.#memoryCache.version,
      query.revision,
      query.ttlMs ?? this.#defaultTtlMs,
      identity.key,
    ]);
    return identity;
  }
  async get(
    key,
    {
      feature = key,
      params,
      forceRefresh = false,
      signal = null,
      timeoutMs = this.#defaultTimeoutMs,
      background = false,
    } = {},
  ) {
    const query = this.#query(key);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647)
      throw RangeError('Invalid timeout');
    const name = sanitizeLabel(feature);
    const epoch = this.#session.epoch;
    const boundary = this.#authority.signal;
    const cancel = AbortSignal.any(signal ? [signal, boundary] : [boundary]);
    // Snapshot plain parameter trees at the call boundary. Immutable SDK
    // objects retain their native prototypes and identity.
    params = capture(params);
    const id = this.#identity(key, query, params);
    const policy = resolveExecutionPolicy({
      mode: this.#mode,
      bypass: this.#bypass,
      queryConfig: query,
      identityCacheable: id.cacheable,
    });
    const identity = id.key ?? Symbol();
    const ttl = query.ttlMs ?? this.#defaultTtlMs;
    const tags = [...query.tags, query.tag];
    const cacheable = policy.allowCache && ttl > 0;
    // Use one authoritative backing layer. A local copy could bypass a
    // concurrent eviction from a different tab or server.
    const server = cacheable && policy.allowSharedServerCache && !query.queryObject && this.#serverCache;
    const persistent =
      cacheable &&
      !server &&
      policy.allowPersistentCache &&
      !query.queryObject &&
      this.#persistentCache?.available;
    cancel.throwIfAborted();
    if (forceRefresh) this.#detachQuery(key, true);
    const active = this.#pendingByIdentity.get(identity) ?? { key, count: 0 };
    this.#pendingByIdentity.set(identity, active);
    const overlap = active.count++ > 0;
    const current = () =>
      !cancel.aborted &&
      this.#pendingByIdentity.get(identity) === active &&
      this.#queries.get(key) === query;
    const observedAt = this.#now();
    const start = performance.now();
    const mode = this.#mode;
    let source = 'loader',
      started = false;
    const read = () => {
      boundary.throwIfAborted();
      started = true;
      return query.read(params);
    };
    const record = (snapshot, error) => {
      const docCount = error ? null : measureSnapshotSize(snapshot, query.kind);
      const { fRow, qRow, previousFeatureDocs } = this.#metrics.recordOutcome({
        feature: name,
        query: key,
        featureBudget: this.#budgets.getFeatureBudget(name),
        meta: { identity, policy: query.policy, descriptor: query.descriptor, kind: query.kind },
        source,
        overlap,
        mode,
        docCount,
        fromSdkCache: snapshot?.metadata?.fromCache === true,
        confirmed: snapshot?.metadata?.fromCache === false && !snapshot?.metadata?.hasPendingWrites,
        durationMs: performance.now() - start,
        failed: !!error,
        errorName: cancel.aborted ? 'AbortError' : error?.name,
        background,
        bypassed: !!policy.bypassReason && mode === 'optimize',
      });
      if (!error && source === 'loader') {
        this.#budgets.checkThresholds({
          feature: name,
          previousFeatureDocs,
          currentFeatureDocs: fRow.documents,
          query: sanitizeLabel(key),
          currentQueryDocs: qRow.documents,
          totalSessionDocs: this.#metrics.documents,
        });
        if (mode === 'shadow' && id.cacheable && current() && query.policy !== 'critical')
          this.#shadow.observe(
            identity,
            observedAt,
            this.#now(),
            overlap,
            docCount,
            snapshot?.metadata?.fromCache,
          );
      }
      this.#publish();
    };
    const deliver = (value, origin) => {
      cancel.throwIfAborted();
      source = origin;
      record(value);
      cancel.throwIfAborted();
      return value;
    };
    try {
      if (cacheable && !forceRefresh && !background && !server && !persistent) {
        const hit = this.#memoryCache.get(identity, { allowStale: policy.allowStaleIfError });
        if (hit.state === 'fresh') return deliver(hit.value, 'l1');
        if (
          hit.state === 'stale' &&
          policy.allowStaleWhileRevalidate &&
          this.#now() < hit.entry.expiresAt + hit.entry.staleWhileRevalidateMs
        ) {
          if (!this.#singleFlight.has(identity))
            this.get(key, { feature, params, background: true }).catch(() => {});
          return deliver(hit.value, 'l1');
        }
      }
      const revision = persistent ? this.#persistentCache.revision : null;
      if (persistent && !forceRefresh && revision !== null) {
        const hit = this.#persistentCache.get(identity, {
          deserialize: query.deserialize,
          expectedScopeKey: 'public',
        });
        if (
          hit &&
          hit.envelope.storedAt + ttl > this.#now() &&
          measureSnapshotSize(hit.value, query.kind) !== null
        )
          return deliver(hit.value, 'l2');
      }
      if (server) {
        const hit = await server.getOrLoad(identity, read, {
          ttlMs: ttl,
          tags,
          signal: cancel,
          timeoutMs,
        });
        return deliver(hit.value, hit.hit ? 'l3' : hit.joined ? 'shared' : 'loader');
      }
      const load = async (valid) => {
        const value = await read();
        const docCount = measureSnapshotSize(value, query.kind);
        if (
          cacheable &&
          valid() &&
          this.#pendingByIdentity.get(identity) === active &&
          docCount !== null &&
          !value?.metadata?.hasPendingWrites
        ) {
          const ttlMs = Math.max(1, Math.floor(ttl * (1 - (query.jitter ?? 0) * Math.random())));
          if (persistent) {
            if (revision !== null && revision === this.#persistentCache.revision)
              this.#persistentCache.set(identity, value, {
                ttlMs,
                tags,
                scopeKey: 'public',
                serialize: query.serialize,
              });
          } else {
            this.#memoryCache.set(identity, value, {
              ttlMs,
              tags,
              policy: query.policy,
              label: key,
              docCount,
              staleWhileRevalidateMs: policy.allowStaleWhileRevalidate
                ? query.staleWhileRevalidateMs
                : 0,
              staleIfError: policy.allowStaleIfError,
              staleIfErrorMs: query.staleIfErrorMs ?? 30000,
            });
          }
        }
        return value;
      };
      if (policy.allowDedupe) {
        const outcome = await this.#singleFlight.execute(identity, load, {
          signal: cancel,
          timeoutMs,
          epoch,
          getEpoch: () => this.#session.epoch,
        });
        return deliver(outcome.value, outcome.joined ? 'shared' : 'loader');
      }
      return deliver(await waitFor(Promise.resolve().then(read), cancel, timeoutMs), 'loader');
    } catch (error) {
      source = started ? 'loader' : 'shared';
      if (
        policy.allowStaleIfError &&
        current() &&
        ['unavailable', 'deadline-exceeded'].includes(error?.code)
      ) {
        const entry = this.#memoryCache.peek(identity);
        if (entry?.staleIfError && this.#now() < entry.errorDeadline) {
          this.#metrics.recordFallback(name, key);
          return deliver(entry.value, 'l1');
        }
      }
      if (['permission-denied', 'unauthenticated'].includes(error?.code) && current())
        this.#detachQuery(key, true);
      if (!boundary.aborted) record(null, error || Error('Unknown failure'));
      throw error;
    } finally {
      if (--active.count === 0 && this.#pendingByIdentity.get(identity) === active)
        this.#pendingByIdentity.delete(identity);
    }
  }

  #detachQuery(key, evict) {
    const q = this.#queries.get(key);
    if (!q) return 0;
    for (const [id, active] of this.#pendingByIdentity)
      if (active.key === key) {
        this.#singleFlight.invalidate(id);
        this.#pendingByIdentity.delete(id);
      }
    this.#shadow.clear();
    if (q.persist) this.#persistentCache?.invalidateByTag(q.tag);
    if (q.sharedServerCache) this.#serverCache?.invalidateByTag(q.tag).catch(() => {});
    return evict ? this.#memoryCache.invalidateByTag(q.tag) : 0;
  }
  invalidate(key) {
    this.#query(key);
    this.#detachQuery(key, true);
    this.#metrics.recordInvalidation(key);
    this.#publish();
  }
  invalidateByTag(tag) {
    this.#ensureOpen();
    this.#persistentCache?.invalidateByTag(tag);
    this.#serverCache?.invalidateByTag(tag).catch(() => {});
    let n = 0;
    for (const [key, q] of this.#queries)
      if (q.tags.includes(tag)) {
        n += this.#detachQuery(key, true);
        this.#metrics.recordInvalidation(key);
      }
    this.#publish();
    return n;
  }
  invalidateCollection(path) {
    let n = this.invalidateByTag('collection:' + path);
    n += this.invalidateByTag('group:' + path.split('/').at(-1));
    return n;
  }
  applyMutation(mutations) {
    this.#ensureOpen();
    const list = Array.isArray(mutations) ? mutations : [mutations];
    this.#metrics.recordWrite(list.filter((m) => m?.committed).length);
    for (const m of list) {
      if (!m?.collection) {
        this.clearCache();
        continue;
      }
      for (const tag of ['collection:' + m.collection, 'group:' + m.collection.split('/').at(-1)]) {
        this.#persistentCache?.invalidateByTag(tag);
        this.#serverCache?.invalidateByTag(tag).catch(() => {});
      }
      for (const [key, q] of this.#queries) {
        const d = q.descriptor;
        if (!d?.collectionPath && !d?.collectionGroup && !d?.documentPath) {
          this.#detachQuery(key, true);
        } else if (
          d.collectionPath === m.collection ||
          d.collectionGroup === m.collection?.split('/').at(-1) ||
          d.documentPath === m.collection + '/' + m.id ||
          q.tags.includes(m.collection) ||
          q.tags.includes('collection:' + m.collection)
        ) {
          this.#detachQuery(key, !!(q.queryObject || m.unsafe || d.documentPath || d.collectionGroup));
        }
      }
    }
    const result = this.#invalidationEngine.applyMutations(list, {
      memoryCache: this.#memoryCache,
      singleFlight: this.#singleFlight,
      queryRegistry: this.#queries,
      onInvalidated: (_, key) => this.#metrics.recordInvalidation(key),
    });
    for (const id of result.patchedKeys) {
      const entry = this.#memoryCache.peek(id);
      if (entry) this.#metrics.recordTargetedPatch(entry.label);
    }
    this.#publish();
    return result;
  }
  clearCache({ keepPublic = false } = {}) {
    this.#ensureOpen();
    for (const [key, q] of this.#queries)
      if (!keepPublic || q.policy !== 'public') this.#detachQuery(key, true);
    this.#publish();
  }

  watch(key, next, error, options = {}) {
    const query = this.#query(key);
    if (typeof query.listen !== 'function' || typeof next !== 'function') {
      throw new TypeError('Expected a listener adapter and callback');
    }

    const params = capture(options.params);
    const identity = this.#identity(key, query, params);

    const execPolicy = resolveExecutionPolicy({
      mode: this.#mode,
      bypass: this.#bypass,
      queryConfig: query,
      identityCacheable: identity.cacheable,
    });

    if (this.#mode === 'shadow' && identity.cacheable && query.policy !== 'critical')
      this.#shadow.listener(this.#listenerManager.has(identity.key));
    return this.#listenerManager.watch({
      identityKey: identity.key ?? `${key}#unshared`,
      label: key,
      listen: (next, fail) => query.listen(next, fail, params),
      next,
      error: (reason) => {
        if (!this.#closed && this.#queries.get(key) === query) this.invalidate(key);
        notify(error ?? console.error, reason);
      },
      share: execPolicy.allowListenerSharing,
      policy: execPolicy.policy,
      gracePeriodMs: options.gracePeriodMs ?? query.gracePeriodMs,
      pauseWhenHidden: options.pauseWhenHidden ?? query.pauseWhenHidden ?? false,
      onSnapshotEmit: () => {
        // Incoming live snapshots invalidate cached one-time reads for this key
        if (!this.#closed && this.#queries.has(key)) {
          this.invalidate(key);
        }
      },
    });
  }

  subscribe(listener) {
    this.#ensureOpen();
    this.#subscribers.add(listener);
    return () => this.#subscribers.delete(listener);
  }

  report() {
    const metrics = this.#metrics.snapshot();
    const listenerInfo = this.#listenerManager.inspect();
    const cacheInfo = this.#memoryCache.inspect();
    const recommendations = generateRecommendations(metrics, listenerInfo);
    const budgetEval = this.#budgets.evaluate({
      project: this.#project,
      features: metrics.features,
      queries: metrics.queries,
      totals: metrics.totals,
    });

    return {
      schema: 'readpilot/1',
      version: '1.0.0',
      project: this.#project,
      mode: this.#mode,
      bypass: this.#bypass,
      generatedAt: new Date().toISOString(),
      session: { epoch: this.#session.epoch, authenticated: this.#session.userId !== null },
      shadow: this.#mode === 'shadow' ? this.#shadow.report() : undefined,
      features: metrics.features,
      queries: metrics.queries,
      totals: metrics.totals,
      savings: metrics.savings,
      cache: {
        ...cacheInfo,
        persistent: this.#persistentCache?.stats() ?? { available: false },
        server: this.#serverCache?.stats() ?? null,
      },
      listeners: listenerInfo.activeListeners,
      subscribers: listenerInfo.activeSubscribers,
      listenerDetails: listenerInfo,
      recommendations,
      budgets: budgetEval,
    };
  }

  exportReport() {
    return JSON.stringify(this.report(), null, 2);
  }

  compareBaseline(baselineReport, options = {}) {
    return BudgetManager.compareAgainstBaseline(baselineReport, this.report(), options);
  }

  assertBudgets() {
    const evaluation = this.#budgets.evaluate(this.report());
    if (!evaluation.passed) {
      const names = evaluation.violations.map((v) => v.name).join(', ');
      throw new Error('Read budget exceeded for ' + names);
    }
    return evaluation;
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#detach();
    this.#reset();
    this.#listenerManager.closeAll();
    this.#singleFlight.clear();
    this.#memoryCache.clear();
    this.#pendingByIdentity.clear();
    this.#queries.clear();
    this.#subscribers.clear();
    this.#telemetry.stop();
  }

  #ensureOpen() {
    if (this.#closed) throw new Error('ReadPilot session closed');
  }

  #query(key) {
    this.#ensureOpen();
    const query = this.#queries.get(key);
    if (!query) throw new Error('Unknown query ' + key);
    return query;
  }

  #publish() {
    if (!this.#subscribers.size && !this.#telemetry.enabled) return;
    if (this.#subscribers.size) {
      const snap = this.report();
      for (const fn of [...this.#subscribers]) notify(fn, snap);
    }
    if (this.#telemetry.enabled) this.#telemetry.enqueue(() => this.report());
  }
}

// Feed consecutive snapshots from one subscription. Reset on every new watch.
export function createDeltaList(mapDocument = (doc) => doc.data()) {
  let rows;
  return (snapshot) => {
    if (!rows) {
      rows = snapshot.docs.map((doc) => mapDocument(doc));
    } else {
      const updated = rows.slice();
      for (const change of snapshot.docChanges()) {
        const { type, oldIndex, newIndex, doc } = change;
        if (type !== 'added') updated.splice(oldIndex, 1);
        if (type !== 'removed') updated.splice(newIndex, 0, mapDocument(doc));
      }
      const docs = snapshot.docs;
      rows = docs && docs.length !== updated.length ? docs.map((doc) => mapDocument(doc)) : updated;
    }
    return rows.slice();
  };
}

export { firestoreRevisionStore } from './adapters/revision-store.js';
