// Waiters own their deadlines. Removing the last waiter detaches the source
// without relying on cancellation support in Firestore.
export function waitFor(promise, signal, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    let timer;
    function finish(fn, value) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      fn(value);
    }
    const abort = () => finish(reject, signal.reason ?? new DOMException('Cancelled', 'AbortError'));
    promise.then(
      (v) => finish(resolve, v),
      (e) => finish(reject, e),
    );
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (timeoutMs > 0)
      timer = setTimeout(
        () =>
          finish(
            reject,
            Object.assign(Error('ReadPilot request timed out'), {
              name: 'TimeoutError',
              code: 'ETIMEDOUT',
            }),
          ),
        timeoutMs,
      );
  });
}
export class SingleFlight {
  #inflight = new Map();
  get size() {
    return this.#inflight.size;
  }
  has(key) {
    return this.#inflight.has(key);
  }
  invalidate(key) {
    const entry = this.#inflight.get(key);
    if (entry) entry.invalid = true;
    this.#inflight.delete(key);
  }
  clear() {
    for (const key of this.#inflight.keys()) this.invalidate(key);
  }
  async execute(key, loader, { signal, timeoutMs = 0, epoch = 0, getEpoch } = {}) {
    signal?.throwIfAborted();
    let entry = this.#inflight.get(key);
    const joined = entry?.epoch === epoch;
    if (!joined) {
      this.invalidate(key);
      const start = performance.now();
      entry = { epoch, waiters: 0, invalid: false };
      this.#inflight.set(key, entry);
      const current = () => !entry.invalid && (!getEpoch || getEpoch() === epoch);
      entry.promise = Promise.resolve()
        .then(() => loader(current))
        .then((value) => ({ value, durationMs: performance.now() - start }));
    }
    entry.waiters++;
    try {
      const result = await waitFor(entry.promise, signal, timeoutMs);
      return { ...result, joined, stale: entry.invalid || Boolean(getEpoch && getEpoch() !== epoch) };
    } finally {
      if (--entry.waiters === 0 && this.#inflight.get(key) === entry) this.invalidate(key);
    }
  }
}
