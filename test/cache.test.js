import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSmartCache } from '../src/index.js';
import { runDemo } from '../src/scenario.js';

test('identical workloads reduce five sample reads to one', async () => {
  const { before, after, events } = await runDemo();
  assert.deepEqual([before.calls, before.documents, after.calls, after.documents,
    after.documentsSaved, after.reduction], [5, 500, 1, 100, 400, 80]);
  assert.deepEqual(events.map(e => e.source), ['Database','Shared','Cache hit','Cache hit','Cache hit']);
});

test('expiry is measured from resolution, hits do not extend TTL', async () => {
  let time = 0;
  const cache = createSmartCache({ ttlMs: 1000, now: () => time });
  const read = () => ({ size: 0 });
  const first = await cache.get('a', read);
  time = 999;
  assert.equal(await cache.get('a', read), first);
  time++;
  assert.notEqual(await cache.get('a', read), first);
  cache.clear();
});

test('expiry releases idle entries and subscribers receive counts only', async () => {
  const cache = createSmartCache({ ttlMs: 5 });
  const updates = [];
  const stop = cache.subscribe(report => updates.push(report));
  await cache.get('a', () => ({ size: 1, docs: ['secret'] }));
  await new Promise(resolve => setTimeout(resolve, 30));
  stop();
  assert.deepEqual(updates.map(row => row.entries), [0,1,0]);
  assert.equal(JSON.stringify(updates).includes('secret'), false);
});

test('concurrent failure propagates to all callers and can be retried', async () => {
  const cache = createSmartCache();
  const error = new Error('offline');
  const load = () => cache.get('x', () => { throw error; });
  const results = await Promise.allSettled([load(),load()]);
  for (const result of results) assert.equal(result.reason, error);
  await cache.get('x', () => ({ size: 2 }));
  assert.equal(cache.report().failures, 1);
  assert.equal(cache.report().calls, 2);
  assert.equal(cache.report().documentsSaved, 0);
});

test('an invalidated pending read cannot overwrite a newer snapshot', async () => {
  const cache = createSmartCache();
  let resolve;
  const old = cache.get('x', () => new Promise(done => { resolve = done; }));
  cache.invalidate('x');
  const fresh = await cache.get('x', () => ({ size: 7 }));
  resolve({ size: 1 });
  await old;
  assert.equal(await cache.get('x', assert.fail), fresh);
});

test('keys are isolated and least recently used values evicted', async () => {
  const cache = createSmartCache({ maxEntries: 2 });
  const read = () => ({ size: 1, metadata: { fromCache: true } });
  const a = await cache.get('a', read);
  const b = await cache.get('b', read);
  assert.equal(await cache.get('a', read), a);
  await cache.get('c', read);
  assert.notEqual(await cache.get('b', read), b);
  assert.equal(cache.report().queries[0].cachedResults, 1);
  cache.clear();
  assert.equal(cache.report().entries, 0);
});

test('zero TTL only shares pending reads and invalid snapshots are not stored', async () => {
  const cache = createSmartCache({ ttlMs: 0 });
  const get = () => cache.get('a', () => ({ size: 1 }));
  await Promise.all([get(),get()]);
  await get();
  assert.equal(cache.report().calls, 2);
  const other = createSmartCache();
  await other.get('a', () => ({}));
  assert.equal(other.report().entries, 0);
  await assert.rejects(other.get('', get), TypeError);
  assert.throws(() => createSmartCache({ttlMs:-1}), RangeError);
});
