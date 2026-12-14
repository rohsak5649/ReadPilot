import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ReadPilot,
  ServerSharedCache,
  SingleFlight,
  PersistentCache,
  MaterializedCatalogAdapter,
  SummaryEngine,
  BudgetManager,
  TelemetryClient,
  buildQueryIdentity,
} from 'readpilot';
import { wireReport, validateReportPayload } from '../src/analytics/report.js';
import { createWriteAdapters } from '../src/invalidation/write-adapters.js';
function gate() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { resolve, promise };
}
const tick = () => new Promise((r) => setImmediate(r));
for (const n of [1, 10, 100, 1000])
  test('shared operation x' + n, async () => {
    const f = new SingleFlight();
    let calls = 0;
    const results = await Promise.all(Array.from({ length: n }, () => f.execute('k', () => ++calls)));
    assert.equal(calls, 1);
    assert.equal(f.size, 0);
    assert.equal(results.filter((r) => r.joined).length, n - 1);
  });
test('last cancellation detaches work, joined deadline does not stop the leader', async () => {
  const f = new SingleFlight(),
    slow = gate(),
    ac = new AbortController();
  const first = f.execute('k', () => slow.promise, { signal: ac.signal });
  await assert.rejects(
    f.execute('k', () => 2, { timeoutMs: 10 }),
    { name: 'TimeoutError' },
  );
  assert.equal(f.size, 1);
  ac.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(f.size, 0);
  assert.equal((await f.execute('k', () => 3)).value, 3);
  slow.resolve(1);
});
test('session and role switches detach cached and pending work', async () => {
  for (const change of [
    { role: 'admin' },
    { tenantId: 'other' },
    { permissions: ['staff'] },
    { userId: 'x' },
  ]) {
    const p = new ReadPilot({
      session: { strict: true },
      queries: { q: { read: () => new Promise(() => {}) } },
    });
    const a = p.get('q');
    p.setSession(change);
    await assert.rejects(a, { name: 'AbortError' });
    p.close();
  }
});
test('external cache commits check revision after delayed store write', async () => {
  let revision = 0,
    stored;
  const slow = gate(),
    started = gate();
  const store = {
    get: async () => (stored ? { state: 'fresh', value: stored } : { state: 'miss', revision }),
    setIfCurrent: async (k, v, options, rev) => {
      if (v === 1) {
        started.resolve();
        await slow.promise;
      }
      if (revision !== rev) return false;
      stored = v;
      revision++;
      return true;
    },
    invalidate() {
      stored = null;
      revision++;
    },
    invalidateByTag() {
      this.invalidate();
    },
    clear() {
      this.invalidate();
    },
  };
  const a = new ServerSharedCache({ store }),
    b = new ServerSharedCache({ store });
  const old = a.getOrLoad('q', () => 1);
  await started.promise;
  await b.invalidateByTag('items');
  await b.getOrLoad('q', () => 2);
  slow.resolve();
  await old;
  assert.equal((await a.getOrLoad('q', () => 3)).value, 2);
});
test('two L2 clients invalidate tagged variants including pending responses', async () => {
  const map = new Map();
  const storage = {
    get length() {
      return map.size;
    },
    key: (i) => Array.from(map.keys())[i],
    getItem: (k) => map.get(k),
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
  const slow = gate();
  let calls = 0;
  const make = () =>
    new ReadPilot({
      mode: 'optimize',
      persistentCache: new PersistentCache({ storage }),
      queries: {
        q: {
          read: () => (++calls === 2 ? slow.promise : { size: calls }),
          cache: true,
          persist: true,
          policy: 'public',
          tags: ['items'],
        },
      },
    });
  const a = make(),
    b = make();
  await a.get('q');
  assert.equal((await b.get('q')).size, 1);
  const pending = a.get('q', { params: 2 });
  await tick();
  b.invalidateByTag('items');
  slow.resolve({ size: 2 });
  await pending;
  assert.equal((await b.get('q', { params: 2 })).size, 3);
  assert.equal((await a.get('q')).size, 4);
});
test('zero TTL remains single-flight only across layers', async () => {
  const p = new ReadPilot({
    mode: 'optimize',
    ttlMs: 0,
    serverCache: new ServerSharedCache(),
    queries: {
      q: { read: () => ({ size: 1 }), cache: true, sharedServerCache: true, policy: 'public' },
    },
  });
  await Promise.all([p.get('q'), p.get('q')]);
  await p.get('q');
  assert.equal(p.report().totals.loaderExecutions, 2);
});
test('SWR is coalesced, invalidation fences late completions, stale window expires', async () => {
  let calls = 0,
    t = 0;
  const slow = gate();
  const p = new ReadPilot({
    mode: 'optimize',
    now: () => t,
    queries: {
      q: {
        policy: 'public',
        cache: true,
        ttlMs: 1000,
        staleWhileRevalidateMs: 100,
        staleIfError: true,
        staleIfErrorMs: 200,
        read: () => {
          if (++calls === 2) return slow.promise;
          if (calls > 3) throw Object.assign(Error('down'), { code: 'unavailable' });
          return { size: calls };
        },
      },
    },
  });
  await p.get('q');
  t = 1001;
  const result = await Promise.all([p.get('q'), p.get('q')]);
  assert.deepEqual(
    result.map((x) => x.size),
    [1, 1],
  );
  assert.equal(calls, 2);
  p.invalidate('q');
  slow.resolve({ size: 2 });
  await tick();
  assert.equal((await p.get('q')).size, 3);
  t = 2150;
  assert.equal((await p.get('q')).size, 3);
  t = 2202;
  await assert.rejects(p.get('q'), /down/);
});
test('retry journals preserve chained semantics, options and result despite maintenance failure', async () => {
  let applied = [],
    clears = 0;
  const writes = createWriteAdapters({
    applyMutation: (m) => {
      applied.push(m);
      throw Error('storage');
    },
    clearCache: () => clears++,
  });
  let attempt = 0;
  const tx = { get: async () => 2, set() {}, update() {}, delete() {} };
  const run = async (db, fn, options) => {
    assert.equal(options.maxAttempts, 4);
    return (await Promise.all([fn(tx), fn(tx), fn(tx)]))[1];
  };
  const value = await writes.runTransaction(
    run,
    null,
    async (tx) => {
      const ref = { path: 'items/' + ++attempt };
      const n = await tx.get(ref);
      tx.set(ref, {}).update(ref, { n }).delete(ref);
      return n;
    },
    { maxAttempts: 4 },
  );
  assert.equal(value, 2);
  assert.equal(clears, 1);
  assert.deepEqual(
    applied.map((a) => a.map((x) => x.id)),
    [['2', '2', '2']],
  );
  await assert.rejects(
    writes.runTransaction(
      async (db, fn) => {
        await fn(tx);
        throw Error('cancelled');
      },
      null,
      (t) => t.delete({ path: 'items/0' }),
    ),
    /cancelled/,
  );
  assert.equal(applied.length, 1);
});
test('catalog rejects oversized reconciliation, stale events and retry exhaustion', async () => {
  const base = { schema: 'readpilot-catalog/1', items: {}, revision: 1, count: 0 };
  let attempts = 0;
  const c = new MaterializedCatalogAdapter({
    loadSnapshot: () => base,
    compareAndSet: () => {
      attempts++;
      return false;
    },
    maxRetries: 2,
    maxDocBytes: 300,
    loadSourceCollection: () => [{ id: '0', value: 'x'.repeat(500) }],
  });
  await assert.rejects(c.reconcile(), RangeError);
  await assert.rejects(c.applyTargetedUpdate({ id: 'a', data: { x: 'x'.repeat(500) } }), RangeError);
  await assert.rejects(c.applyTargetedUpdate({ id: 'a' }), /conflict/);
  assert.equal(attempts, 3);
  const s = new MaterializedCatalogAdapter({ loadSnapshot: () => base, saveSnapshot: () => {} });
  await s.applyTargetedUpdate({ id: 'a', sequence: 1 });
  assert.equal((await s.applyTargetedUpdate({ id: 'a', sequence: 1 })).skipped, true);
  await assert.rejects(s.applyTargetedUpdate({ id: 'a', sequence: 3 }), /Missed/);
});
test('two summary writers deduplicate and retry conflicts across instances', async () => {
  let doc;
  const store = {
    get: async () => doc,
    compareAndSet: async (id, next, r) => {
      if ((doc?.revision ?? 0) !== r) return false;
      doc = next;
      return true;
    },
  };
  const a = new SummaryEngine({ summaryStore: store }),
    b = new SummaryEngine({ summaryStore: store, ttlMs: 0 });
  await Promise.all(
    [a, b, a].map((s, i) => s.applyEvent('id', { eventId: String(i % 2), deltas: { orders: 1 } })),
  );
  assert.equal((await a.readSummary('id')).metrics.orders, 2);
  assert.equal(await b.readSummary('id'), null);
});
test('shadow never executes extra reads, guard identifies query and feature regressions', async () => {
  let calls = 0;
  const p = new ReadPilot({
    mode: 'shadow',
    queries: { q: { cache: true, read: () => ({ size: ++calls === 1 ? 100 : 400 }) } },
  });
  await p.get('q');
  const before = p.report();
  await p.get('q');
  assert.equal(calls, 2);
  assert.equal(p.report().shadow.policies[1].estimatedReuse, 1);
  const diff = BudgetManager.compareAgainstBaseline(before, p.report(), {
    features: { q: 500 },
    queries: { q: 100 },
  });
  assert.equal(diff.regressions.length, 1);
  assert.equal(diff.regressions[0].query, 'q');
  assert.equal(diff.regressions[0].percentChange, 400);
});
test('wire format drops free text, query parameters, tags, IDs, custom fields and credentials', async () => {
  const p = new ReadPilot({
    project: 'secret',
    mode: 'optimize',
    queries: { secret: { cache: true, tags: ['secret'], read: () => ({ size: 1 }) } },
  });
  await p.get('secret', { params: 'secret' });
  const report = p.report();
  assert.ok(!JSON.stringify(wireReport({ ...report, token: 'secret' })).includes('secret'));
  assert.ok(
    !validateReportPayload({ ...report, features: [{ ...report.features[0], documents: 'bad' }] }),
  );
  assert.equal(new TelemetryClient().enabled, false);
});
test('unsupported cyclic params bypass sharing, numeric distinctions preserved', () => {
  const k = (params) => buildQueryIdentity({ label: 'q', params }).key;
  const cyclic = {};
  cyclic.x = cyclic;
  assert.equal(k(cyclic), null);
  assert.equal(new Set([0, -0, NaN, null, Infinity, '0', new Date(0)].map(k)).size, 7);
});
test('mode transition never revives pre-bypass state', async () => {
  let n = 0;
  const p = new ReadPilot({
    mode: 'optimize',
    queries: { q: { read: () => ({ size: ++n }), cache: true } },
  });
  await p.get('q');
  p.setBypass(true);
  await p.get('q');
  p.setBypass(false);
  assert.equal((await p.get('q')).size, 3);
});
test('parameter mutation cannot publish under another identity', async () => {
  const p = new ReadPilot({
    mode: 'optimize',
    queries: { q: { read: (params) => ({ size: params.id }), cache: true } },
  });
  const params = { id: 1 };
  const a = p.get('q', { params });
  params.id = 2;
  await a;
  assert.equal((await p.get('q', { params: { id: 1 } })).size, 1);
});
test('a delayed write from a previous login cannot patch the new session', async () => {
  const fake = () => ({ size: 1, docs: [{ id: '1', data: () => ({ owner: 'B' }) }] });
  const p = new ReadPilot({
    mode: 'optimize',
    queries: { q: { descriptor: { collectionPath: 'items' }, read: fake, cache: true } },
  });
  const slow = gate();
  const write = p.writes.updateDoc(() => slow.promise, { path: 'items/1' }, { owner: 'A' });
  p.setSession({ userId: 'B' });
  await p.get('q');
  slow.resolve();
  await write;
  assert.equal((await p.get('q')).docs[0].data().owner, 'B');
});
test('guard maintains budget across feature churn', async () => {
  const p = new ReadPilot({ budgets: { home: 1 }, queries: { q: { read: () => ({ size: 1 }) } } });
  await p.get('q', { feature: 'home' });
  for (let i = 0; i < 510; i++) await p.get('q', { feature: String(i) });
  await p.get('q', { feature: 'home' });
  assert.throws(() => p.assertBudgets(), /home/);
});
test('one thousand consumers on a shared read have exact loader attribution', async () => {
  const p = new ReadPilot({
    mode: 'optimize',
    queries: { q: { cache: true, read: () => ({ size: 4 }) } },
  });
  await Promise.all(Array.from({ length: 1000 }, () => p.get('q')));
  const { totals } = p.report();
  assert.equal(totals.loaderExecutions, 1);
  assert.equal(totals.sharedPending, 999);
});
test('shared cache tag invalidation works without a local registration', async () => {
  const store = new ServerSharedCache();
  let version = 0;
  const client = new ReadPilot({
    mode: 'optimize',
    serverCache: store,
    queries: {
      list: {
        cache: true,
        policy: 'public',
        sharedServerCache: true,
        tags: ['all'],
        read: () => ({ size: ++version }),
      },
    },
  });
  await client.get('list');
  new ReadPilot({ serverCache: store }).invalidateByTag('all');
  assert.equal((await client.get('list')).size, 2);
});
test('delta resets on a replacement listener initial snapshot', async () => {
  const { createDeltaList } = await import('readpilot');
  const update = createDeltaList((d) => d);
  update({ docs: ['old'] });
  assert.deepEqual(
    update({
      docs: ['new'],
      docChanges: () => [{ type: 'added', doc: 'new', newIndex: 0, oldIndex: -1 }],
    }),
    ['new'],
  );
});
test('storage failure during optional server publication preserves loader result', async () => {
  const store = {
    get: () => ({ state: 'miss', revision: 0 }),
    setIfCurrent: () => {
      throw Error('unavailable');
    },
    clear() {},
    invalidate() {},
    invalidateByTag() {},
  };
  assert.equal((await new ServerSharedCache({ store }).getOrLoad('q', () => 42)).value, 42);
});
test('listener permission denial invalidates cached reads', async () => {
  let fail,
    n = 0;
  const p = new ReadPilot({
    mode: 'optimize',
    queries: {
      q: {
        cache: true,
        read: () => ({ size: ++n }),
        listen: (_, error) => {
          fail = error;
          return () => {};
        },
      },
    },
  });
  await p.get('q');
  p.watch(
    'q',
    () => {},
    () => {},
  );
  fail(Object.assign(Error(), { code: 'permission-denied' }));
  assert.equal((await p.get('q')).size, 2);
});
test('expiry cannot be extended by crossing persistence clients with different clocks', async () => {
  let time = 0,
    n = 0;
  const m = new Map();
  const storage = {
    get length() {
      return m.size;
    },
    key: (i) => Array.from(m.keys())[i],
    getItem: (k) => m.get(k),
    setItem: (k, v) => m.set(k, v),
    removeItem: (k) => m.delete(k),
  };
  const p = new ReadPilot({
    mode: 'optimize',
    now: () => time,
    ttlMs: 10,
    persistentCache: { storage },
    queries: { q: { cache: true, policy: 'public', persist: true, read: () => ({ size: ++n }) } },
  });
  await p.get('q');
  time = 9;
  assert.equal((await p.get('q')).size, 1);
  time = 10;
  assert.equal((await p.get('q')).size, 2);
});
