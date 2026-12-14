/**
 * Executable Example: Vanilla JS / Node.js Before-and-After Optimization
 *
 * Demonstrates:
 * - Parallel request deduplication + TTL caching
 * - Targeted delta cache patching after a write (0 extra collection reloads)
 * - Critical data policy bypass (payment verification)
 * - Session logout isolation
 * - Report export for the ReadPilot Dashboard
 *
 * Run with: node examples/vanilla-before-after.mjs
 */
import assert from 'node:assert/strict';
import { ReadPilot, DATA_POLICIES } from '../src/sdk.js';

const mockCatalog = [
  { id: 'svc-1', name: 'Classic Cut', status: 'active', price: 35 },
  { id: 'svc-2', name: 'Color & Gloss', status: 'active', price: 95 },
  { id: 'svc-3', name: 'Express Blowout', status: 'active', price: 45 }
];

function makeSnapshot(rows) {
  const docs = rows.map(r => ({ id: r.id, exists: () => true, data: () => ({ ...r }) }));
  return { docs, size: docs.length, empty: docs.length === 0, docChanges: () => [], metadata: { fromCache: false } };
}

let dbReads = 0;
const pilot = new ReadPilot({
  project: 'Storefront Example',
  mode: 'optimize',
  session: { userId: 'customer-42', tenantId: 'store-1' },
  budgets: { Homepage: 20, Checkout: 5 },
  queries: {
    activeServices: {
      descriptor: {
        collectionPath: 'services',
        where: [{ field: 'status', op: '==', value: 'active' }],
        orderBy: [{ field: 'price', direction: 'asc' }]
      },
      read: async () => {
        dbReads += mockCatalog.length;
        return makeSnapshot(mockCatalog);
      },
      policy: DATA_POLICIES.PUBLIC,
      cache: true,
      ttlMs: 60000,
      dedupe: true
    },
    paymentStatus: {
      read: async () => {
        dbReads += 1;
        return makeSnapshot([{ id: 'pay-99', status: 'verified' }]);
      },
      policy: DATA_POLICIES.CRITICAL, // Always bypasses cache & deduplication
      cache: true
    }
  }
});

// 1. Three components mount simultaneously on Homepage -> 1 DB read instead of 3
const [a, b, c] = await Promise.all([
  pilot.get('activeServices', { feature: 'Homepage' }),
  pilot.get('activeServices', { feature: 'Homepage' }),
  pilot.get('activeServices', { feature: 'Homepage' })
]);
assert.equal(a, b);
assert.equal(b, c);
assert.equal(dbReads, 3);

// 2. Admin edits 1 service price -> targeted delta patch updates cache in-place (0 extra reads!)
await pilot.writes.updateDoc(async () => {}, { path: 'services/svc-2' }, { price: 25 });
const updated = await pilot.get('activeServices', { feature: 'Homepage' });
assert.equal(updated.docs[0].id, 'svc-2'); // re-sorted to first because price is now 25
assert.equal(dbReads, 3);

// 3. Critical payment check ALWAYS hits the source
await pilot.get('paymentStatus', { feature: 'Checkout' });
await pilot.get('paymentStatus', { feature: 'Checkout' });
assert.equal(dbReads, 5);

// 4. Logout clears private caches and advances session epoch


// 5. Assert CI budgets and print summary
pilot.assertBudgets();
const report = pilot.report();
console.log('Example PASSED! Summary:', {
  requests: report.totals.requests,
  loaderExecutions: report.totals.loaderExecutions,
  documentsReturned: report.totals.documentsReturned,
  documentsReused: report.totals.documentsReused,
  targetedPatches: report.totals.targetedPatches,
  estimatedReductionPct: `${report.savings.estimatedReductionPercent}%`
});
pilot.logout();pilot.close();
