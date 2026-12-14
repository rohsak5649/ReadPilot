import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnalyzer } from '../src/index.js';

test('returns original snapshots and counts only overlapping calls under the same label', async () => {
  const pilot = createAnalyzer();
  const result = { size: 100 };
  const load = () => pilot.track('services', async () => result);
  const runs = Array.from({ length: 5 }, load);
  const other = pilot.track('offers', async () => ({ size: 0 }));
  for (const snapshot of await Promise.all(runs)) assert.equal(snapshot, result);
  await other;
  await load();
  const [services, offers] = pilot.report();
  assert.equal(services.calls, 6);
  assert.equal(services.overlaps, 4);
  assert.equal(services.documents, 600);
  assert.equal(services.inFlight, 0);
  assert.equal(offers.overlaps, 0);
  assert.equal(offers.documents, 0);
});

test('propagates failures and clears the in-flight count', async () => {
  const pilot = createAnalyzer();
  const error = new Error('offline');
  await assert.rejects(pilot.track('a', async () => { throw error; }), e => e === error);
  await pilot.track('a', async () => ({ size: 1 }));
  const [row] = pilot.report();
  assert.equal(row.failures, 1);
  assert.equal(row.overlaps, 0);
  assert.equal(row.inFlight, 0);
});

test('keeps cached results distinct and does not retain document contents', async () => {
  const pilot = createAnalyzer();
  await pilot.track('a', async () => ({ size: 2, docs: ['private'], metadata: { fromCache: true } }));
  await pilot.track('a', async () => ({}));
  const [row] = pilot.report();
  assert.equal(row.cachedResults, 1);
  assert.equal(row.documents, 2);
  assert.equal(row.unmeasured, 1);
  assert.equal(JSON.stringify(row).includes('private'), false);
  row.documents = -1;
  assert.equal(pilot.report()[0].documents, 2);
});
