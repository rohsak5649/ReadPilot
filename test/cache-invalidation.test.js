import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ReadPilot,
  DATA_POLICIES,
  MemoryCache,
  PersistentCache,
  ServerSharedCache,
  buildCdnHeaders,
  MaterializedCatalogAdapter,
  SummaryEngine,
  DistributedCounter
} from '../src/sdk.js';

function makeDoc(id, data) {
  return { id, exists: () => true, data: () => ({ ...data }), ref: { id, path: `items/${id}` } };
}
function makeSnap(list) {
  const docs = list.map(d => makeDoc(d.id, d));
  return {
    docs,
    size: docs.length,
    empty: docs.length === 0,
    forEach: cb => docs.forEach(cb),
    docChanges: () => [],
    metadata: { fromCache: false }
  };
}

test('L1 MemoryCache enforces max memory bytes, per-query TTL, tags, and SWR', () => {
  let time = 1000;
  const cache = new MemoryCache({ defaultTtlMs: 1000, maxEntries: 50, maxBytes: 4096, now: () => time });

  cache.set('k1', { size: 1, data: 'a'.repeat(400) }, { ttlMs: 500, tags: ['products'], staleWhileRevalidateMs: 500 });
  assert.equal(cache.get('k1').state, 'fresh');

  time = 1600; // expired past 500ms TTL, inside 500ms SWR window
  assert.equal(cache.get('k1').state, 'stale');

  time = 2100; // past SWR window
  assert.equal(cache.get('k1').state, 'miss');

  // Tag invalidation only removes tagged entries
  cache.set('p1', { size: 1 }, { ttlMs: 5000, tags: ['products'] });
  cache.set('u1', { size: 1 }, { ttlMs: 5000, tags: ['users'] });
  assert.equal(cache.invalidateByTag('products'), 1);
  assert.equal(cache.get('p1').state, 'miss');
  assert.equal(cache.get('u1').state, 'fresh');
  cache.clear();
});

test('L2 PersistentCache recovers safely from corrupted JSON and refuses private data by default', async () => {
  const backing = new Map();
  const mockStorage = {
    get length() { return backing.size; },
    key: i => [...backing.keys()][i] ?? null,
    getItem: k => backing.get(k) ?? null,
    setItem: (k, v) => backing.set(k, v),
    removeItem: k => backing.delete(k)
  };

  const l2 = new PersistentCache({ storage: mockStorage });
  // Corrupt entry recovery
  mockStorage.setItem('readpilot:v1:corrupt', '{bad-json');
  assert.equal(l2.get('corrupt'), null);
  assert.equal(l2.stats().corruptions, 1);
  assert.equal(backing.has('readpilot:v1:corrupt'), false);

  // Public data persists with explicit serializer; private data does NOT persist by default
  let pubCalls = 0;
  let privCalls = 0;
  const pilot = new ReadPilot({
    project: 'L2Test',
    mode: 'optimize',
    persistentCache: l2,
    queries: {
      pub: {
        read: async () => { pubCalls++; return { size: 2, items: ['a', 'b'] }; },
        policy: DATA_POLICIES.PUBLIC,
        cache: true,
        persist: true,
        serialize: v => v,
        deserialize: v => v
      },
      priv: {
        read: async () => { privCalls++; return { size: 1, items: ['secret'] }; },
        policy: DATA_POLICIES.PRIVATE,
        cache: true,
        persist: true, // blocked by default for private policy!
        serialize: v => v,
        deserialize: v => v
      }
    }
  });

  await pilot.get('pub');
  await pilot.get('priv');
  assert.equal(pubCalls, 1);
  assert.equal(privCalls, 1);
  assert.equal(backing.size, 1); // only public entry persisted!
  pilot.close();
});

test('L3 ServerSharedCache and L4 CDN headers reject non-public data', async () => {
  const l3 = new ServerSharedCache();
  await assert.rejects(
    l3.getOrLoad('priv-key', async () => ({ ok: true }), { policy: DATA_POLICIES.PRIVATE }),
    /only accepts "public"/
  );
  const res1 = await l3.getOrLoad('pub-catalog', async () => ({ items: [1, 2] }), { policy: DATA_POLICIES.PUBLIC });
  const res2 = await l3.getOrLoad('pub-catalog', async () => assert.fail('should hit L3'), { policy: DATA_POLICIES.PUBLIC });
  assert.equal(res1.hit, false);
  assert.equal(res2.hit, true);

  assert.equal(buildCdnHeaders({ policy: DATA_POLICIES.PRIVATE })['Cache-Control'], 'private, no-store');
  assert.match(buildCdnHeaders({ policy: DATA_POLICIES.PUBLIC, maxAgeSeconds: 60 })['Cache-Control'], /public/);
  await l3.clear();
});

test('targeted delta patching handles create, modify, membership change, delete, limit fallback, and write rollback', async () => {
  let reads = 0;
  const pilot = new ReadPilot({
    project: 'DeltaTest',
    mode: 'optimize',
    queries: {
      activeServices: {
        descriptor: {
          collectionPath: 'services',
          where: [{ field: 'active', op: '==', value: true }],
          orderBy: [{ field: 'price', direction: 'asc' }]
        },
        read: async () => {
          reads++;
          return makeSnap([
            { id: 's1', name: 'Cut', active: true, price: 30 },
            { id: 's2', name: 'Color', active: true, price: 80 }
          ]);
        },
        policy: DATA_POLICIES.PUBLIC,
        cache: true,
        ttlMs: 60000
      },
      topTwo: {
        descriptor: {
          collectionPath: 'services',
          where: [{ field: 'active', op: '==', value: true }],
          orderBy: [{ field: 'price', direction: 'asc' }],
          limit: 2
        },
        read: async () => {
          reads++;
          return makeSnap([
            { id: 's1', name: 'Cut', active: true, price: 30 },
            { id: 's2', name: 'Color', active: true, price: 80 }
          ]);
        },
        policy: DATA_POLICIES.PUBLIC,
        cache: true,
        ttlMs: 60000
      }
    }
  });

  await pilot.get('activeServices');
  await pilot.get('topTwo');
  assert.equal(reads, 2);

  // 1. Modify price of s2 so it sorts BEFORE s1 — patched in place (0 extra reads!)
  await pilot.writes.updateDoc(async () => {}, { path: 'services/s2' }, { price: 15 });
  const patched = await pilot.get('activeServices');
  assert.equal(reads, 2);
  assert.deepEqual(patched.docs.map(d => d.id), ['s2', 's1']);

  // 2. Status change: s1 becomes inactive -> leaves query membership
  // activeServices patches cleanly; topTwo (limit: 2, full) safely invalidates due to limit underflow!
  await pilot.writes.updateDoc(async () => {}, { path: 'services/s1' }, { active: false });
  const afterDeactivate = await pilot.get('activeServices');
  assert.equal(reads, 2);
  assert.deepEqual(afterDeactivate.docs.map(d => d.id), ['s2']);

  await pilot.get('topTwo');
  assert.equal(reads, 3); // topTwo safely re-fetched because of limit underflow!

  // 3. Optimistic update rollback on write failure
  await assert.rejects(
    pilot.writes.updateDoc(
      async () => { throw new Error('network failed'); },
      { path: 'services/s2' },
      { price: 999 },
      { optimistic: true }
    ),
    /network failed/
  );
  const rolledBack = await pilot.get('activeServices');
  assert.equal(rolledBack.docs[0].data().price, 15);

  // 4. WriteBatch commits multiple mutations atomically
  const fakeBatch = { set() {}, update() {}, delete() {}, async commit() {} };
  const batch = pilot.writes.wrapWriteBatch(fakeBatch);
  batch.set({ path: 'services/s3' }, { name: 'Spa', active: true, price: 50 });
  batch.delete({ path: 'services/s2' });
  await batch.commit();

  const afterBatch = await pilot.get('activeServices');
  assert.deepEqual(afterBatch.docs.map(d => d.id), ['s3']);
  pilot.close();
});

test('synthetic catalog comparison: 98 service edits with MaterializedCatalogAdapter achieves >95% read reduction', async () => {
  const initialDocs = Array.from({ length: 96 }, (_, i) => ({
    id: `svc-${i + 1}`,
    name: `Service ${i + 1}`,
    price: 20 + i
  }));

  let baselineReads=0
  const direct=structuredClone(initialDocs)
  let stored = {
    schema: 'readpilot-catalog/1',
    revision: 1,
    updatedAt: Date.now(),
    count: initialDocs.length,
    items: Object.fromEntries(initialDocs.map(d => [d.id, d]))
  };

  const catalog = new MaterializedCatalogAdapter({
    loadSnapshot: async () => stored,
    saveSnapshot: async next => { stored = next; },
    loadSourceCollection: async () => initialDocs
  });

  // 98 individual service saves (each reads 1 snapshot if refreshed + writes 1 snapshot)
  for (let i = 0; i < 98; i++) {
    direct[i%96].price=100+i
    const baseline=structuredClone(direct)
    baselineReads+=baseline.length
    await catalog.readCatalog({ forceRefresh: true });
    await catalog.applyTargetedUpdate({ id: `svc-${(i % 96) + 1}`, data: { price: 100 + i } });
  }

  assert.deepEqual(Object.values(stored.items),direct)
  const overhead = catalog.getOverhead();
  assert.equal(overhead.snapshotReads, 98);
  assert.equal(overhead.snapshotWrites, 98);
  const reductionPct = ((baselineReads - overhead.snapshotReads) / baselineReads) * 100;
  assert.ok(reductionPct > 97, `Expected >97% reduction, got ${reductionPct.toFixed(2)}%`);
});

test('SummaryEngine idempotency and DistributedCounter track overhead honestly', async () => {
  const engine = new SummaryEngine();
  await engine.applyEvent('dash', { eventId: 'evt-1', deltas: { revenue: 100, orders: 1 } });
  // Duplicate event retry must be skipped
  const dup = await engine.applyEvent('dash', { eventId: 'evt-1', deltas: { revenue: 100, orders: 1 } });
  assert.equal(dup.skipped, true);

  const doc = await engine.readSummary('dash');
  assert.equal(doc.metrics.revenue, 100);
  assert.equal(doc.metrics.orders, 1);
  assert.equal(engine.getOverhead().idempotentSkips, 1);

  const counter = new DistributedCounter({ numShards: 5 });
  for (let i = 0; i < 20; i++) counter.increment(1, i);
  assert.equal(counter.getTotal(), 20);
  assert.equal(counter.getOverhead().shardWrites, 20);
  assert.equal(counter.getOverhead().shardReads, 5);
});
