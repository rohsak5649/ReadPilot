// Create a separate analyzer for each session or test run.
export function createAnalyzer() {
  const stats = new Map();

  /**
   * Run a getDocs-style operation once. Only aggregate counts are retained.
   * Use a stable, non-sensitive label per query shape and permission scope.
   */
  async function track(label, read) {
    if (typeof label !== 'string' || !label.trim() || typeof read !== 'function') {
      throw new TypeError('Expected a query label and a function returning a query snapshot.');
    }
    if (!stats.has(label) && stats.size >= 499) label = '[other]';
    if (!stats.has(label)) {
      stats.set(label, {
        calls: 0,
        inFlight: 0,
        overlaps: 0,
        documents: 0,
        cachedResults: 0,
        failures: 0,
        unmeasured: 0,
      });
    }
    const row = stats.get(label);
    row.calls++;
    if (row.inFlight > 0) row.overlaps++;
    row.inFlight++;
    try {
      const snapshot = await read();
      const size = snapshot?.size;
      if (Number.isSafeInteger(size) && size >= 0) row.documents += size;
      else row.unmeasured++;
      if (snapshot?.metadata?.fromCache === true) row.cachedResults++;
      return snapshot;
    } catch (error) {
      row.failures++;
      throw error;
    } finally {
      row.inFlight--;
    }
  }

  function report() {
    return Array.from(stats, ([label, counts]) => ({ label, ...counts }));
  }

  return { track, report };
}

/**
 * One cache per permission scope. A key must identify the complete query.
 * Shared snapshots are returned by reference and must be treated as immutable.
 */
export function createSmartCache({ ttlMs = 30000, maxEntries = 100, now = Date.now } = {}) {
  if (
    !Number.isSafeInteger(ttlMs) ||
    ttlMs < 0 ||
    ttlMs > 2147483647 ||
    !Number.isSafeInteger(maxEntries) ||
    maxEntries < 1
  ) {
    throw new RangeError('Invalid cache TTL or capacity');
  }
  const entries = new Map();
  const pending = new Map();
  const analyzer = createAnalyzer();
  const counts = { requests: 0, hits: 0, joined: 0, documentsSaved: 0 };
  const listeners = new Set();

  function report() {
    const queries = analyzer.report();
    const sum = (field) => queries.reduce((total, row) => total + row[field], 0);
    const documents = sum('documents');
    const total = documents + counts.documentsSaved;
    return {
      ...counts,
      calls: sum('calls'),
      documents,
      failures: sum('failures'),
      inFlight: sum('inFlight'),
      entries: entries.size,
      queries,
      reduction: total ? (counts.documentsSaved / total) * 100 : 0,
    };
  }

  function publish() {
    for (const listener of listeners) {
      try {
        listener(report());
      } catch (error) {
        console.error('ReadPilot analytics listener failed', error);
      }
    }
  }

  function remove(key) {
    clearTimeout(entries.get(key)?.timer);
    entries.delete(key);
  }

  function invalidate(key) {
    pending.delete(key);
    remove(key);
    publish();
  }

  function clear() {
    pending.clear();
    for (const key of entries.keys()) remove(key);
    publish();
  }

  function store(key, value) {
    if (entries.size >= maxEntries) remove(entries.keys().next().value);
    const timer = setTimeout(() => {
      if (entries.get(key)?.timer === timer) {
        entries.delete(key);
        publish();
      }
    }, ttlMs);
    timer.unref?.();
    entries.set(key, { value, timer, expires: now() + ttlMs });
  }

  async function get(key, read, retain = true) {
    if (typeof key !== 'string' || !key.trim() || typeof read !== 'function') {
      throw new TypeError('Expected a nonempty key and a snapshot loader');
    }
    counts.requests++;
    const entry = entries.get(key);
    if (entry && entry.expires > now()) {
      entries.delete(key);
      entries.set(key, entry);
      counts.hits++;
      counts.documentsSaved += entry.value.size;
      publish();
      return entry.value;
    }
    if (entry) remove(key);
    const active = pending.get(key);
    if (active) {
      counts.joined++;
      publish();
      const value = await active;
      if (measurable(value)) counts.documentsSaved += value.size;
      publish();
      return value;
    }

    // Register the pending read before invoking application code.
    const task = analyzer.track(key, () => Promise.resolve().then(read));
    pending.set(key, task);
    publish();
    try {
      const value = await task;
      if (pending.get(key) === task && retain && ttlMs && measurable(value)) store(key, value);
      return value;
    } finally {
      if (pending.get(key) === task) pending.delete(key);
      publish();
    }
  }

  function measurable(value) {
    return Number.isSafeInteger(value?.size) && value.size >= 0;
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { get, report, invalidate, clear, subscribe };
}
