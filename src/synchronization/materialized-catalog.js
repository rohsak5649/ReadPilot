/**
 * Materialized Public Catalog Snapshot Adapter.
 *
 * Inspired by real-world high-read public catalog workloads (e.g., 500-item
 * service/product catalogs where 1 edit previously forced 500-document reloads).
 *
 * Features:
 * - Revision checks & monotonic version tracking
 * - Targeted single-item upsert/delete into the materialized snapshot
 * - Transaction-safe update hook
 * - Periodic reconciliation & stale-snapshot recovery
 * - Honest Firestore document size limit guard (1 MiB limit; warns/guards at 900 KB)
 * - Explicitly tracks ALL overhead (snapshot reads, snapshot writes, reconciliations)
 *   so net optimization calculations are completely transparent.
 */

const FIRESTORE_SAFE_DOC_BYTES = 900 * 1024; // Safety margin below Firestore's 1 MiB doc limit

export class MaterializedCatalogAdapter {
  #loadSnapshot;
  #saveSnapshot;
  #cas;
  #retries;
  #loadSourceCollection;
  #maxDocBytes;
  #reconcileIntervalMs;
  #cached = null;
  #overhead = {
    snapshotReads: 0,
    snapshotWrites: 0,
    reconciliationReads: 0,
    fallbackSourceReads: 0,
  };

  constructor({
    loadSnapshot,
    saveSnapshot,
    compareAndSet,
    maxRetries = 4,
    loadSourceCollection,
    maxDocBytes = FIRESTORE_SAFE_DOC_BYTES,
    reconcileIntervalMs = 3600000,
  }) {
    if (typeof loadSnapshot !== 'function' || typeof (compareAndSet ?? saveSnapshot) !== 'function') {
      throw new TypeError('MaterializedCatalogAdapter requires loadSnapshot and saveSnapshot functions');
    }
    this.#loadSnapshot = loadSnapshot;
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > 20)
      throw RangeError('Invalid retry limit');
    this.#cas = compareAndSet;
    this.#retries = maxRetries;
    this.#saveSnapshot = saveSnapshot;
    this.#loadSourceCollection = loadSourceCollection ?? null;
    this.#maxDocBytes = maxDocBytes;
    this.#reconcileIntervalMs = reconcileIntervalMs;
  }

  /**
   * Reads the materialized catalog (1 document read instead of N collection reads).
   * Falls back to source collection if snapshot is missing or corrupted.
   */
  #bytes(value) {
    const n = new TextEncoder().encode(JSON.stringify(value)).length;
    if (n > this.#maxDocBytes) throw RangeError('Catalog too large. Shard the catalog.');
    return n;
  }
  async #publish(next, revision) {
    this.#bytes(next);
    this.#overhead.snapshotWrites++;
    if (this.#cas) {
      if ((await this.#cas(structuredClone(next), revision)) !== true) return false;
    } else await this.#saveSnapshot(structuredClone(next));
    this.#cached = next;
    return true;
  }
  async readCatalog({ forceRefresh = false } = {}) {
    if (!forceRefresh && this.#cached && !this.needsReconciliation() && !this.#cas)
      return {
        items: structuredClone(this.#cached.items),
        revision: this.#cached.revision,
        fromMemory: true,
        reads: 0,
      };
    this.#overhead.snapshotReads++;
    const snap = await this.#loadSnapshot();
    if (
      snap?.schema === 'readpilot-catalog/1' &&
      Number.isSafeInteger(snap.revision) &&
      snap.revision >= 0 &&
      snap.items &&
      typeof snap.items === 'object' &&
      !Array.isArray(snap.items) &&
      Object.entries(snap.items).every(([key, item]) => item?.id === key) &&
      (snap.count === undefined || snap.count === Object.keys(snap.items).length)
    ) {
      this.#bytes(snap);
      this.#cached = structuredClone(snap);
      return {
        items: structuredClone(snap.items),
        revision: snap.revision,
        fromMemory: false,
        reads: 1,
      };
    }
    if (this.#loadSourceCollection) return this.reconcile(snap?.revision ?? 0);
    throw Error('Missing or invalid catalog snapshot');
  }
  async applyTargetedUpdate({ id, type = 'upsert', data = null, expectedRevision = null, sequence }) {
    if (typeof id !== 'string' || !id || !['upsert', 'delete'].includes(type))
      throw TypeError('Invalid catalog change');
    for (let i = 0; i <= this.#retries; i++) {
      if (
        !this.#cached ||
        i ||
        (expectedRevision !== null && expectedRevision !== this.#cached.revision)
      )
        await this.readCatalog({ forceRefresh: true });
      const current = this.#cached;
      if (expectedRevision !== null && current.revision !== expectedRevision)
        throw Error('Catalog revision conflict');
      if (sequence !== undefined) {
        if (!Number.isSafeInteger(sequence) || sequence < 1) throw RangeError('Invalid sequence');
        if (sequence <= (current.sequence ?? 0)) return { skipped: true, revision: current.revision };
        if (sequence !== (current.sequence ?? 0) + 1)
          throw Error('Missed event. Reconcile before applying changes.');
      }
      const items = { ...current.items };
      if (type === 'delete') delete items[id];
      else
        Object.defineProperty(items, id, {
          value: { ...(Object.hasOwn(items, id) ? items[id] : {}), ...structuredClone(data), id },
          enumerable: true,
          configurable: true,
        });
      const next = {
        ...current,
        items,
        count: Object.keys(items).length,
        updatedAt: Date.now(),
        revision: current.revision + 1,
        ...(sequence !== undefined && { sequence }),
      };
      if (await this.#publish(next, current.revision))
        return { revision: next.revision, count: next.count, bytes: this.#bytes(next) };
    }
    throw Error('Catalog revision conflict');
  }
  async reconcile(revision, sequence) {
    if (!this.#loadSourceCollection) throw Error('Cannot reconcile without loadSourceCollection');
    if (revision === undefined) {
      this.#overhead.snapshotReads++;
      revision = (await this.#loadSnapshot())?.revision ?? 0;
    }
    const docs = await this.#loadSourceCollection();
    this.#overhead.reconciliationReads += docs.length;
    this.#overhead.fallbackSourceReads += docs.length;
    const items = Object.fromEntries(
      docs.map((d) => [d.id, { ...(typeof d.data === 'function' ? d.data() : d), id: d.id }]),
    );
    if (Object.keys(items).length !== docs.length) throw Error('Duplicate IDs');
    const next = {
      items,
      schema: 'readpilot-catalog/1',
      revision: revision + 1,
      updatedAt: Date.now(),
      count: docs.length,
      ...(sequence !== undefined && { sequence }),
    };
    if (!(await this.#publish(next, revision))) throw Error('Catalog revision conflict');
    return {
      items: structuredClone(items),
      revision: next.revision,
      fromMemory: false,
      reconciled: true,
      reads: docs.length,
    };
  }

  needsReconciliation(now = Date.now()) {
    if (!this.#cached) return true;
    return now - this.#cached.updatedAt >= this.#reconcileIntervalMs;
  }

  getOverhead() {
    return { ...this.#overhead };
  }
}
