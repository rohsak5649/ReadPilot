import { createAnalyzer, createSmartCache } from './index.js';

export async function runDemo({ requests = 5, delay = 0, onUpdate = () => {} } = {}) {
  const baseline = createAnalyzer();
  const cache = createSmartCache();
  const key = 'services.active';
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const read = async () => {
    if (delay) await wait(delay);
    return { size: 100, metadata: { fromCache: false } };
  };
  const events = [];
  function state() {
    const after = cache.report();
    const before = baseline.report()[0] ?? { calls: 0, documents: 0 };
    return { before, after, events: [...events] };
  }
  const unsubscribe = cache.subscribe(() => onUpdate(state()));
  async function request() {
    const previous = cache.report();
    const start = performance.now();
    const raw = baseline.track(key, read);
    const optimized = cache.get(key, read);
    const current = cache.report();
    const source =
      current.calls > previous.calls
        ? 'Database'
        : current.hits > previous.hits
          ? 'Cache hit'
          : 'Shared';
    const result = await optimized;
    const duration = performance.now() - start;
    const original = await raw;
    events.push({
      key,
      source,
      duration,
      before: original.size,
      after: source === 'Database' ? result.size : 0,
    });
    onUpdate(state());
  }
  try {
    // The first pair overlaps. Later requests reuse the resolved snapshot.
    await Promise.all(Array.from({ length: Math.min(requests, 2) }, request));
    for (let i = 2; i < requests; i++) await request();
    return state();
  } finally {
    unsubscribe();
    cache.clear();
  }
}
