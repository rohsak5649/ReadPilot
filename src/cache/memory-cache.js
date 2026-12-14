import { sanitizeLabel } from '../utilities/redaction.js';
import { estimateBytes } from '../utilities/size-estimator.js';

/**
 * L1 In-Memory Smart Cache.
 *
 * Features:
 * - Per-entry TTL configuration
 * - Maximum entry count & maximum memory byte budget with LRU eviction
 * - Cache tags & cache versioning
 * - Stale-while-revalidate (SWR) & stale-if-error (for approved public entries)
 * - Automatic expiration cleanup with unref'd timers
 * - Separate public/private metadata tracking
 */
export class MemoryCache {
  #entries = new Map();
  #tagIndex = new Map();
  #maxEntries;
  #maxBytes;
  #defaultTtlMs;
  #version;
  #now;
  #currentBytes = 0;
  #stats = {
    hits: 0,
    staleHits: 0,
    misses: 0,
    sets: 0,
    evictions: 0,
    invalidations: 0,
    expirations: 0,
  };

  constructor({
    defaultTtlMs = 30000,
    maxEntries = 200,
    maxBytes = 16 * 1024 * 1024, // 16 MB default cap
    version = '1',
    now = Date.now,
  } = {}) {
    if (!Number.isSafeInteger(defaultTtlMs) || defaultTtlMs < 0 || defaultTtlMs > 2147483647) {
      throw new RangeError('Invalid cache TTL');
    }
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError('Invalid cache maxEntries');
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024) {
      throw new RangeError('Invalid cache maxBytes (minimum 1024)');
    }
    this.#defaultTtlMs = defaultTtlMs;
    this.#maxEntries = maxEntries;
    this.#maxBytes = maxBytes;
    this.#version = String(version);
    this.#now = now;
  }

  get size() {
    return this.#entries.size;
  }
  get currentBytes() {
    return this.#currentBytes;
  }
  get maxBytes() {
    return this.#maxBytes;
  }
  get maxEntries() {
    return this.#maxEntries;
  }
  get version() {
    return this.#version;
  }

  /**
   * Retrieves an entry with freshness state:
   * - { state: 'fresh', value, entry }
   * - { state: 'stale', value, entry } (within SWR or stale-if-error window)
   * - { state: 'miss' }
   */
  get(key, { allowStale = false } = {}) {
    const entry = this.#entries.get(key);
    if (!entry) {
      this.#stats.misses++;
      return { state: 'miss', value: undefined, entry: null };
    }

    if (entry.version !== this.#version) {
      this.#deleteInternal(key, 'expired');
      this.#stats.misses++;
      return { state: 'miss', value: undefined, entry: null };
    }

    const t = this.#now();
    // Refresh LRU position
    this.#entries.delete(key);
    this.#entries.set(key, entry);

    if (entry.expiresAt > t) {
      this.#stats.hits++;
      entry.hits++;
      entry.lastAccessedAt = t;
      return { state: 'fresh', value: entry.value, entry };
    }

    const swrLimit = entry.expiresAt + entry.staleWhileRevalidateMs;
    if (
      (allowStale && entry.staleIfError && t < entry.errorDeadline) ||
      (entry.staleWhileRevalidateMs > 0 && swrLimit > t)
    ) {
      this.#stats.staleHits++;
      entry.hits++;
      entry.lastAccessedAt = t;
      return { state: 'stale', value: entry.value, entry };
    }

    // Expired beyond any stale grace window
    this.#deleteInternal(key, 'expired');
    this.#stats.misses++;
    return { state: 'miss', value: undefined, entry: null };
  }

  /**
   * Peeks at an entry without recording a hit/miss or changing LRU order.
   */
  peek(key) {
    return this.#entries.get(key) ?? null;
  }

  /**
   * Stores a value in L1 cache with per-entry TTL, tags, and memory accounting.
   */
  set(
    key,
    value,
    {
      ttlMs = this.#defaultTtlMs,
      tags = [],
      policy = 'private',
      staleWhileRevalidateMs = 0,
      staleIfError = false,
      staleIfErrorMs = 30000,
      label = key,
      scopeKey = null,
      etag = null,
      docCount = null,
    } = {},
  ) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) return false;

    let bytes;
    try {
      bytes = estimateBytes(value) + String(key).length * 2;
    } catch {
      return false;
    }
    if (bytes > this.#maxBytes) {
      // Single item exceeds total memory budget — skip caching safely
      return false;
    }

    if (this.#entries.has(key)) {
      this.#deleteInternal(key, 'replace');
    }

    // Evict LRU entries until both entry count and memory budget are satisfied
    while (
      this.#entries.size >= this.#maxEntries ||
      (this.#currentBytes + bytes > this.#maxBytes && this.#entries.size > 0)
    ) {
      const oldestKey = this.#entries.keys().next().value;
      this.#deleteInternal(oldestKey, 'evict');
    }

    const nowMs = this.#now();
    const expiresAt = nowMs + ttlMs;
    const totalRetentionMs =
      ttlMs + Math.max(0, staleWhileRevalidateMs || 0, staleIfError ? staleIfErrorMs : 0);

    let timer = null;
    if (totalRetentionMs > 0 && totalRetentionMs <= 2147483647) {
      timer = setTimeout(() => {
        const current = this.#entries.get(key);
        if (current && current.timer === timer) {
          this.#deleteInternal(key, 'expired');
        }
      }, totalRetentionMs);
      timer.unref?.();
    }

    const cleanTags = Array.isArray(tags) ? [...new Set(tags.map(String))] : [];
    const entry = {
      key,
      label,
      value,
      bytes,
      docCount: Number.isSafeInteger(docCount)
        ? docCount
        : Number.isSafeInteger(value?.size)
          ? value.size
          : null,
      policy,
      scopeKey,
      tags: cleanTags,
      version: this.#version,
      etag,
      storedAt: nowMs,
      lastAccessedAt: nowMs,
      expiresAt,
      ttlMs,
      staleWhileRevalidateMs: Math.max(0, staleWhileRevalidateMs || 0),
      staleIfError: Boolean(staleIfError),
      errorDeadline: expiresAt + staleIfErrorMs,
      hits: 0,
      timer,
    };

    this.#entries.set(key, entry);
    this.#currentBytes += bytes;
    this.#stats.sets++;

    for (const tag of cleanTags) {
      let set = this.#tagIndex.get(tag);
      if (!set) {
        set = new Set();
        this.#tagIndex.set(tag, set);
      }
      set.add(key);
    }

    return true;
  }

  /**
   * Updates an existing cached entry's value in-place (used by targeted delta engine)
   * while preserving its remaining TTL and tags.
   */
  patch(key, nextValue, nextDocCount = null) {
    const entry = this.#entries.get(key);
    if (!entry) return false;
    const nextBytes = estimateBytes(nextValue) + String(key).length * 2;
    if (nextBytes + this.#currentBytes - entry.bytes > this.#maxBytes) {
      this.invalidate(key);
      return false;
    }
    this.#currentBytes = Math.max(0, this.#currentBytes - entry.bytes + nextBytes);
    entry.value = nextValue;
    entry.bytes = nextBytes;
    if (Number.isSafeInteger(nextDocCount)) entry.docCount = nextDocCount;
    else if (Number.isSafeInteger(nextValue?.size)) entry.docCount = nextValue.size;
    return true;
  }

  invalidate(key) {
    if (!this.#entries.has(key)) return 0;
    this.#deleteInternal(key, 'invalidate');
    return 1;
  }

  invalidateByTag(tag) {
    const keys = this.#tagIndex.get(String(tag));
    if (!keys || !keys.size) return 0;
    let count = 0;
    for (const key of [...keys]) {
      if (this.#entries.has(key)) {
        this.#deleteInternal(key, 'invalidate');
        count++;
      }
    }
    return count;
  }

  invalidateByPredicate(predicate) {
    let count = 0;
    for (const [key, entry] of [...this.#entries]) {
      if (predicate(entry, key)) {
        this.#deleteInternal(key, 'invalidate');
        count++;
      }
    }
    return count;
  }

  /**
   * Invalidates all private/realtime entries (e.g., on user logout or account switch)
   * while optionally preserving explicitly public catalog entries.
   */
  clearPrivate({ keepPublic = false } = {}) {
    if (!keepPublic) {
      const n = this.#entries.size;
      this.clear();
      return n;
    }
    return this.invalidateByPredicate((entry) => entry.policy !== 'public');
  }

  clear() {
    for (const key of [...this.#entries.keys()]) {
      this.#deleteInternal(key, 'clear');
    }
    this.#tagIndex.clear();
    this.#currentBytes = 0;
  }

  keys() {
    return [...this.#entries.keys()];
  }

  /**
   * Returns safe, metadata-only inspection rows for the dashboard (never returns
   * raw document contents).
   */
  inspect() {
    const t = this.#now();
    const items = [];
    for (const entry of this.#entries.values()) {
      items.push({
        label: sanitizeLabel(entry.label),
        dataScope: entry.policy === 'private' ? 'user-scoped' : entry.policy,
        tags: [],
        bytes: entry.bytes,
        docCount: entry.docCount,
        hits: entry.hits,
        ageMs: Math.max(0, t - entry.storedAt),
        ttlMs: entry.ttlMs,
        expiresInMs: Math.max(0, entry.expiresAt - t),
        expired: entry.expiresAt <= t,
        staleWhileRevalidateMs: entry.staleWhileRevalidateMs,
      });
    }
    return {
      entries: this.#entries.size,
      maxEntries: this.#maxEntries,
      bytes: this.#currentBytes,
      maxBytes: this.#maxBytes,
      version: this.#version,
      stats: { ...this.#stats },
      items,
    };
  }

  #deleteInternal(key, reason) {
    const entry = this.#entries.get(key);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.#entries.delete(key);
    this.#currentBytes = Math.max(0, this.#currentBytes - entry.bytes);
    for (const tag of entry.tags) {
      const set = this.#tagIndex.get(tag);
      if (set) {
        set.delete(key);
        if (!set.size) this.#tagIndex.delete(tag);
      }
    }
    if (reason === 'evict') this.#stats.evictions++;
    else if (reason === 'invalidate') this.#stats.invalidations++;
    else if (reason === 'expired') this.#stats.expirations++;
  }
}
