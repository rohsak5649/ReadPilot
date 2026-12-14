import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReadPilot, DATA_POLICIES, BudgetManager } from '../src/sdk.js';

function snap(n) {
  return {
    docs: Array.from({ length: n }, (_, i) => ({ id: `d${i}`, data: () => ({ id: `d${i}` }) })),
    size: n,
    empty: n === 0,
    docChanges: () => [],
    metadata: { fromCache: false }
  };
}

test('listener grace period absorbs React Strict Mode unmount/remount without re-subscribing', async () => {
  let physicalStarts = 0;
  let physicalStops = 0;
  let emitFn;

  const pilot = new ReadPilot({
    project: 'StrictMode',
    mode: 'optimize',
    listenerGracePeriodMs: 40,
    queries: {
      feed: {
        read: async () => snap(5),
        listen: next => {
          physicalStarts++;
          emitFn = next;
          return () => { physicalStops++; };
        },
        policy: DATA_POLICIES.REALTIME,
        shareListener: true
      }
    }
  });

  const seen = [];
  const u1 = pilot.watch('feed', s => seen.push(s.size));
  emitFn(snap(5));
  // Strict Mode unmounts and immediately remounts within 40ms grace period
  u1();
  const u2 = pilot.watch('feed', s => seen.push(s.size));
  assert.equal(physicalStarts, 1);
  assert.equal(physicalStops, 0);
  assert.deepEqual(seen, [5, 5]); // replayed latest snapshot!

  u2();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(physicalStops, 1);
  pilot.close();
});

test('listener visibility policy pauses and resumes opted-in listeners', () => {
  let starts = 0;
  let stops = 0;
  const pilot = new ReadPilot({
    project: 'Visibility',
    mode: 'optimize',
    queries: {
      bgFeed: {
        read: async () => snap(1),
        listen: () => { starts++; return () => { stops++; }; },
        pauseWhenHidden: true,
        shareListener: true
      }
    }
  });

  const unsub = pilot.watch('bgFeed', () => {});
  assert.equal(starts, 1);
  pilot.setVisibility(false);
  assert.equal(stops, 1);
  pilot.setVisibility(true);
  assert.equal(starts, 2);
  assert.equal(pilot.report().listenerDetails.stats.reconnections, 1);
  unsub();
  pilot.close();
});

test('recommendations detect repeated scans, empty queries, and budget regressions', async () => {
  const baseline = new ReadPilot({
    project: 'RegTest',
    mode: 'analyze',
    queries: {
      items: { read: async () => snap(20), descriptor: { collectionPath: 'items' } }
    }
  });
  await baseline.get('items', { feature: 'Home' });
  const baseReport = baseline.report();
  baseline.close();

  const current = new ReadPilot({
    project: 'RegTest',
    mode: 'recommend',
    budgets: { Home: 100 },
    queries: {
      items: { read: async () => snap(250), descriptor: { collectionPath: 'items' } },
      emptySearch: { read: async () => snap(0), descriptor: { collectionPath: 'search' } }
    }
  });
  await current.get('items', { feature: 'Home' });
  await current.get('items', { feature: 'Home' });
  await current.get('emptySearch', { feature: 'Search' });
  await current.get('emptySearch', { feature: 'Search' });
  await current.get('emptySearch', { feature: 'Search' });

  const report = current.report();
  const categories = report.recommendations.map(r => r.category);
  assert.ok(categories.includes('missing-pagination-or-limit'));
  assert.ok(categories.includes('summary-document-opportunity'));
  assert.ok(categories.includes('repeated-empty-queries'));

  const diff = BudgetManager.compareAgainstBaseline(baseReport, report);
  assert.equal(diff.passed, false);
  assert.equal(diff.regressions[0].feature, 'Home');
  assert.equal(diff.regressions[0].deltaDocuments, 480);

  assert.throws(() => current.assertBudgets(), /Home/);
  current.close();
});

test('long-running memory stability: bounded maps and latency buffers do not grow unboundedly', async () => {
  const pilot = new ReadPilot({
    project: 'Stability',
    mode: 'optimize',
    maxEntries: 20,
    queries: {
      q: {
        read: async ({ i }) => snap(i % 5),
        cache: true,
        ttlMs: 60000
      }
    }
  });

  for (let i = 0; i < 600; i++) {
    await pilot.get('q', { feature: 'Loop', params: { i } });
  }
  const rep = pilot.report();
  assert.ok(rep.cache.entries <= 20, `Cache exceeded cap: ${rep.cache.entries}`);
  assert.ok(rep.totals.latency.samples <= 256, `Latency buffer exceeded cap: ${rep.totals.latency.samples}`);
  pilot.close();
});
