import { MemoryCache } from './memory-cache.js';
import { SingleFlight } from '../deduplication/single-flight.js';

/**
 * L3 Optional Server-Side Shared Cache & L4 CDN Cache Header Helper.
 *
 * Security rule:
 * - Server-side and CDN sharing are ONLY allowed for explicitly approved
 *   `public` datasets. Attempting to store `private`, `realtime`, or `critical`
 *   data throws an error so cross-user leakage is impossible.
 */
export class ServerSharedCache {
  #store;
  #flight = new SingleFlight();
  #epoch = 0;
  #disabled = false;
  #ttl;
  #barrier = Promise.resolve();
  #stats = { storageFailures: 0, requests: 0, hits: 0, misses: 0, joined: 0, invalidations: 0 };
  constructor({
    store,
    defaultTtlMs = 60000,
    maxEntries = 500,
    maxBytes = 64 * 1024 * 1024,
    now = Date.now,
  } = {}) {
    this.#ttl = defaultTtlMs;
    this.#store = store ?? new MemoryCache({ defaultTtlMs, maxEntries, maxBytes, now });
    if (
      store &&
      !['get', 'setIfCurrent', 'invalidate', 'invalidateByTag', 'clear'].every(
        (k) => typeof store[k] === 'function',
      )
    )
      throw new TypeError('External store requires atomic setIfCurrent and invalidation methods');
  }
  async getOrLoad(
    key,
    loader,
    { policy = 'public', ttlMs = this.#ttl, tags = [], signal, timeoutMs = 0 } = {},
  ) {
    if (policy !== 'public') throw Error('ServerSharedCache only accepts "public" policy data');
    this.#stats.requests++;
    const epoch = this.#epoch;
    const barrier = this.#barrier;
    const { value, joined, stale } = await this.#flight.execute(
      key,
      async (current) => {
        await barrier.catch(() => {});
        let cached;
        try {
          if (!this.#disabled && ttlMs > 0) cached = await this.#store.get(key);
        } catch {
          this.#stats.storageFailures++;
        }
        if (cached?.state === 'fresh' && current())
          return {
            value: cached.value,
            hit: true,
            layer: 'L3',
            etag: cached.etag ?? cached.entry?.etag,
          };
        const data = await loader();
        const etag = '"rp-' + crypto.randomUUID() + '"';
        if (
          !this.#disabled &&
          ttlMs > 0 &&
          current() &&
          !data?.docChanges &&
          typeof data?.exists !== 'function'
        ) {
          const opts = { ttlMs, tags, policy, etag };
          try {
            if (this.#store instanceof MemoryCache) this.#store.set(key, data, opts);
            else if (cached?.revision !== undefined)
              await this.#store.setIfCurrent(key, data, opts, cached.revision);
          } catch {
            this.#stats.storageFailures++;
          }
        }
        return { value: data, hit: false, layer: 'source', etag };
      },
      { epoch, getEpoch: () => this.#epoch, signal, timeoutMs },
    );
    this.#stats[value.hit ? 'hits' : joined ? 'joined' : 'misses']++;
    return { ...value, joined, stale };
  }
  #change(fn) {
    // A global fence conservatively detaches unrelated loads, never their entries.
    this.#epoch++;
    this.#flight.clear();
    this.#stats.invalidations++;
    this.#barrier = this.#barrier.then(fn, fn);
    this.#barrier.catch(() => {
      this.#disabled = true;
      this.#stats.storageFailures++;
    });
    return this.#barrier;
  }
  invalidate(key) {
    return this.#change(() => this.#store.invalidate(key));
  }
  invalidateByTag(tag) {
    return this.#change(() => this.#store.invalidateByTag(tag));
  }
  clear() {
    return this.#change(() => this.#store.clear());
  }
  stats() {
    return { ...this.#stats };
  }
}

/**
 * L4 CDN Cache-Control header builder for explicitly public endpoints.
 * Returns `no-store, private` for any non-public policy.
 */
export function buildCdnHeaders({
  policy = 'private',
  maxAgeSeconds = 60,
  sMaxAgeSeconds = 300,
  staleWhileRevalidateSeconds = 60,
  etag = null,
} = {}) {
  if (policy !== 'public') {
    return { 'Cache-Control': 'private, no-store' };
  }
  const directives = [
    'public',
    `max-age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    `s-maxage=${Math.max(0, Math.floor(sMaxAgeSeconds))}`,
  ];
  if (staleWhileRevalidateSeconds > 0) {
    directives.push(`stale-while-revalidate=${Math.floor(staleWhileRevalidateSeconds)}`);
  }
  const headers = { 'Cache-Control': directives.join(', ') };
  if (etag) headers.ETag = etag;
  return headers;
}
