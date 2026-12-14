export class Shadow {
  windows = [0, 5000, 15000, 30000, 60000, 300000, Infinity].map((ttl) => ({
    ttl,
    map: new Map(),
    hits: 0,
    refreshes: 0,
    documents: 0,
  }));
  listenerJoins = 0;
  subscriptions = 0;
  listener(duplicate) {
    this.subscriptions++;
    if (duplicate) this.listenerJoins++;
  }
  observed = 0;
  invalidations = 0;
  clear() {
    for (const w of this.windows) w.map.clear();
    this.invalidations++;
  }
  observe(key, start, end, overlap, size, native) {
    if (native || size === null) return;
    this.observed++;
    for (const w of this.windows) {
      const until = w.map.get(key);
      if (overlap || until > start) {
        w.hits++;
        w.documents += size;
        continue;
      }
      if (until !== undefined) w.refreshes++;
      if (w.map.size >= 500) w.map.delete(w.map.keys().next().value);
      w.map.set(key, end + w.ttl);
    }
  }
  report() {
    return {
      listenerOpportunity: {
        observed: this.subscriptions,
        estimatedJoins: this.listenerJoins,
        configuration: { shareListener: true },
      },
      freshness:
        'TTL allows changes to remain invisible until expiry. Session reuse requires reliable invalidation.',
      observed: this.observed,
      invalidations: this.invalidations,
      confidence:
        'Exploratory. Assumes identical data until expiry and complete write coverage. Only SDK invalidations observed.',
      policies: this.windows.map(({ ttl, hits, refreshes, documents }) => ({
        windowMs: Number.isFinite(ttl) ? ttl : 'session',
        estimatedReuse: hits,
        estimatedDocuments: documents,
        estimatedRefreshes: refreshes,
        configuration:
          ttl === 0 ? { dedupe: true } : Number.isFinite(ttl) ? { cache: true, ttlMs: ttl } : null,
      })),
    };
  }
}
