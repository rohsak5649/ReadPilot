/**
 * Smart Database Summary & Aggregation Engine.
 *
 * Provides reusable patterns for dashboard KPIs and compact summaries without
 * downloading tens of thousands of source documents:
 *
 * 1. Native Firestore aggregation adapter (count/sum/avg — bills 1 read per 1,000 index entries)
 * 2. Maintained summary document with idempotent incremental updates & versioned schema
 * 3. Distributed counter shards for high-write-contention counters (>1 write/sec per doc)
 * 4. Honest overhead accounting (reads, writes, reconciliation, index-entry cost)
 *
 * Never silently alters customer database schemas or writes to production without explicit calls.
 */

export class SummaryEngine {
  #summaryStore;
  #ttl;
  #maxEventIds;
  #schemaVersion;
  #overhead = {
    summaryReads: 0,
    summaryWrites: 0,
    nativeAggregationReads: 0,
    reconciliationSourceReads: 0,
    idempotentSkips: 0,
  };

  constructor({ summaryStore = null, schemaVersion = '1', ttlMs = Infinity, maxEventIds = 5000 } = {}) {
    this.#summaryStore = summaryStore ?? createInMemorySummaryStore();
    this.#schemaVersion = String(schemaVersion);
    if (!Number.isSafeInteger(maxEventIds) || maxEventIds < 1) throw RangeError('Invalid maxEventIds');
    this.#ttl = ttlMs;
    this.#maxEventIds = maxEventIds;
  }

  /**
   * Reads a maintained summary document (1 document read).
   */
  async readSummary(summaryId) {
    this.#overhead.summaryReads++;
    const doc = await this.#summaryStore.get(summaryId);
    if (!doc || doc.schemaVersion !== this.#schemaVersion || Date.now() - doc.updatedAt >= this.#ttl)
      return null;
    return structuredClone(doc);
  }

  /**
   * Applies an idempotent incremental update to a summary document.
   * Prevents double-counting on retries by tracking `eventId`.
   */
  async applyEvent(summaryId, { eventId, deltas = {}, setFields = {} }) {
    for (let attempt = 0; attempt < 5; attempt++) {
      this.#overhead.summaryReads++;
      const current = (await this.#summaryStore.get(summaryId)) ?? { revision: 0, metrics: {} };
      const events = current.events ?? [];
      if (eventId && events.includes(eventId)) {
        this.#overhead.idempotentSkips++;
        return { skipped: true, reason: 'duplicate-event' };
      }
      const nextMetrics = { ...(current.metrics ?? {}) };
      for (const [field, delta] of Object.entries(deltas)) {
        if (typeof delta === 'number' && Number.isFinite(delta)) {
          nextMetrics[field] = Number(((nextMetrics[field] ?? 0) + delta).toFixed(6));
        }
      }
      for (const [field, val] of Object.entries(setFields)) {
        nextMetrics[field] = val;
      }

      const revision = current.revision ?? 0;
      const next = {
        revision: revision + 1,
        schemaVersion: this.#schemaVersion,
        updatedAt: Date.now(),
        metrics: nextMetrics,
        events: eventId ? [...events, eventId].slice(-this.#maxEventIds) : events,
      };
      if (await this.#save(summaryId, next, revision)) return { skipped: false, summary: next };
    }
    throw Error('Summary revision conflict');
  }
  async #save(id, next, revision) {
    this.#overhead.summaryWrites++;
    if (this.#summaryStore.compareAndSet)
      return this.#summaryStore.compareAndSet(id, structuredClone(next), revision);
    await this.#summaryStore.set(id, structuredClone(next));
    return true;
  }
  async reconcileFromSource(id, records, reducer) {
    if (!Array.isArray(records) || typeof reducer !== 'function')
      throw TypeError('Expected records and reducer');
    this.#overhead.summaryReads++;
    const current = await this.#summaryStore.get(id);
    const revision = current?.revision ?? 0;
    this.#overhead.reconciliationSourceReads += records.length;
    const next = {
      revision: revision + 1,
      schemaVersion: this.#schemaVersion,
      updatedAt: Date.now(),
      reconciledAt: Date.now(),
      metrics: records.reduce(reducer, {}),
      events: current?.events ?? [],
    };
    if (!(await this.#save(id, next, revision))) throw Error('Summary revision conflict');
    return next;
  }

  async runNativeAggregation(aggregateFn, { estimatedIndexEntries = 1 } = {}) {
    const result = await aggregateFn();
    const billedEquivalentReads = Math.max(1, Math.ceil(estimatedIndexEntries / 1000));
    this.#overhead.nativeAggregationReads += billedEquivalentReads;
    return {
      result,
      estimatedAggregationReads: billedEquivalentReads,
    };
  }

  getOverhead() {
    return { ...this.#overhead };
  }
}

/**
 * Distributed Counter helper for high-contention counters (>1 write/sec).
 * Spreads writes across `numShards` documents and sums them on read.
 */
export class DistributedCounter {
  #shards;
  #numShards;
  #overhead = { shardReads: 0, shardWrites: 0 };

  constructor({ numShards = 10 } = {}) {
    if (!Number.isSafeInteger(numShards) || numShards < 1 || numShards > 100) {
      throw new RangeError('numShards must be between 1 and 100');
    }
    this.#numShards = numShards;
    this.#shards = new Array(numShards).fill(0);
  }

  increment(delta = 1, shardIndex = Math.floor(Math.random() * this.#numShards)) {
    const idx = Math.abs(shardIndex) % this.#numShards;
    this.#shards[idx] += delta;
    this.#overhead.shardWrites++;
    return this.#shards[idx];
  }

  getTotal() {
    this.#overhead.shardReads += this.#numShards;
    return this.#shards.reduce((sum, v) => sum + v, 0);
  }

  getOverhead() {
    return { ...this.#overhead, numShards: this.#numShards };
  }
}

function createInMemorySummaryStore() {
  const map = new Map();
  return {
    async get(id) {
      return map.get(id) ?? null;
    },
    async compareAndSet(id, value, revision) {
      if ((map.get(id)?.revision ?? 0) !== revision) return false;
      map.set(id, value);
      return true;
    },
  };
}
