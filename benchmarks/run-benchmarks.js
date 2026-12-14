import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import {
  ReadPilot,
  ServerSharedCache,
  MaterializedCatalogAdapter,
  SummaryEngine,
  calculateNetReduction,
  BudgetManager,
} from 'readpilot';

const names = [
  'Parallel requests',
  'Repeated navigation',
  'Public DTO across sessions',
  '45 + 98 services',
  'Shared listener subscriptions',
  'Exact lookup · query redesign',
  'Wallet · summary redesign',
  'Dashboard · summary redesign',
  'Mixed public, private and critical',
  'Unique pages',
  'Continuous invalidation',
  'Concurrent administrators',
  'Rapid account switches',
  'Offline and reconnect',
  'Frequent mutations',
];
const rows = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i + 1).padStart(5, '0'),
    price: i + 1,
    active: true,
  }));
const order = (items) => items.slice().sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
const snapshot = (items, fromCache = false) => ({ size: items.length, items, metadata: { fromCache } });
async function execute(id, optimize) {
  const start = performance.now(),
    heap = process.memoryUsage().heapUsed;
  const metrics = {
    calls: 0,
    documents: 0,
    maintenanceReads: 0,
    writes: 0,
    maintenanceWrites: 0,
    subscriptions: 0,
    hits: 0,
    reused: 0,
    joined: 0,
  };
  const db = rows({ D: 45, L: 45, F: 10000, G: 52, H: 50000, J: 200 }[id] ?? 100);
  const output = [];
  const fetch = (items, maintenance = false) => {
    metrics.calls++;
    metrics.documents += items.length;
    if (maintenance) metrics.maintenanceReads += items.length;
    return structuredClone(items);
  };
  const server = new ServerSharedCache();
  let user = 'alpha',
    offline = false;
  const make = () =>
    new ReadPilot({
      mode: optimize ? 'optimize' : 'analyze',
      serverCache: server,
      session: { userId: user },
      queries: {
        catalog: {
          policy: 'public',
          cache: true,
          sharedServerCache: id === 'C',
          descriptor: { collectionPath: 'items' },
          read: (page) =>
            snapshot(fetch(page === undefined ? db : db.slice(page * 10, page * 10 + 10)), offline),
          shareListener: true,
          listen: (next) => {
            metrics.subscriptions++;
            next(snapshot(structuredClone(db)));
            return () => {};
          },
        },
        me: { cache: true, read: () => snapshot(fetch([{ user }])) },
        checkout: { policy: 'critical', cache: true, read: () => snapshot(fetch([db[0]])) },
      },
    });
  const finish = (p) => {
    const totals = p.report().totals;
    metrics.hits += totals.cacheHits;
    metrics.joined += totals.sharedPending;
    metrics.reused += totals.documentsReused;
    p.close();
  };
  const p = make();
  const read = async (key = 'catalog', params) => output.push(await p.get(key, { params }));
  let revision;
  switch (id) {
    case 'A':
      output.push(...(await Promise.all(Array.from({ length: 5 }, () => p.get('catalog')))));
      break;
    case 'B':
      for (let i = 0; i < 20; i++) await read();
      break;
    case 'C':
      for (let i = 0; i < 100; i++) {
        const instance = make();
        output.push(await instance.get('catalog'));
        finish(instance);
      }
      break;
    case 'D':
    case 'L': {
      // Both sides begin with a provisioned index. Update traffic is counted separately.
      let stored = {
        schema: 'readpilot-catalog/1',
        revision: 1,
        count: db.length,
        items: Object.fromEntries(db.map((d) => [d.id, d])),
      };
      const create = () =>
        new MaterializedCatalogAdapter({
          loadSnapshot: async () => fetch([stored], true)[0],
          compareAndSet: async (next, expected) => {
            if (stored.revision !== expected) return false;
            stored = next;
            metrics.maintenanceWrites++;
            return true;
          },
        });
      const admins = [create(), create()];
      const additions = rows(143).slice(45);
      let items;
      const step = id === 'L' ? 2 : 1;
      for (let i = 0; i < 98; i += step) {
        const batch = additions.slice(i, i + step);
        await Promise.all(
          batch.map(async (d, j) => {
            db.push(d);
            metrics.writes++;
            if (optimize) {
              const data = fetch([d])[0];
              await admins[j].readCatalog({ forceRefresh: true });
              await admins[j].applyTargetedUpdate({ id: d.id, data });
            } else items = fetch(db);
          }),
        );
        output.push(order(optimize ? Object.values(stored.items) : items));
      }
      revision = optimize ? stored.revision : 1 + metrics.writes;
      assert.equal(revision, 99);
      assert.equal(output.at(-1).length, 143);
      assert.deepEqual(output.at(-1), rows(143));
      break;
    }
    case 'E': {
      const stops = Array.from({ length: 10 }, () => p.watch('catalog', (s) => output.push(s)));
      stops.forEach((stop) => stop());
      break;
    }
    case 'F': {
      const target = db.at(-1).id;
      const index = new Map(db.map((x) => [x.id, x]));
      output.push(optimize ? fetch([index.get(target)])[0] : fetch(db).find((x) => x.id === target));
      break;
    }
    case 'G':
    case 'H': {
      const project = (items) =>
        id === 'G'
          ? { active: items.filter((d) => d.price % 2 === 0) }
          : { total: items.reduce((n, d) => n + d.price, 0), count: items.length };
      let stored;
      const s = new SummaryEngine({
        summaryStore: {
          get: async () => fetch(stored ? [stored] : [], !stored)[0],
          set: async (_, next) => {
            stored = next;
            metrics.maintenanceWrites++;
          },
        },
      });
      if (optimize)
        await s.applyEvent('dashboard', { eventId: 'seed', setFields: project(fetch(db, true)) });
      for (let i = 0; i < 10; i++)
        output.push(optimize ? (await s.readSummary('dashboard')).metrics : project(fetch(db)));
      break;
    }
    case 'I':
      for (let i = 0; i < 10; i++) {
        await read();
        if (i % 2) {
          await read('me');
          await read('checkout');
        }
      }
      break;
    case 'J':
      for (let i = 0; i < 20; i++) await read('catalog', i);
      break;
    case 'K':
      for (let i = 0; i < 10; i++) {
        p.invalidateCollection('items');
        await read();
      }
      break;
    case 'M':
      for (let i = 0; i < 10; i++) {
        user = i % 2 ? 'alpha' : 'bravo';
        p.setSession({ userId: user });
        await read('me');
        assert.equal(output.at(-1).items[0].user, user);
      }
      break;
    case 'N':
      for (const state of [false, true, false]) {
        offline = state;
        p.invalidate('catalog');
        await read();
        await read();
      }
      break;
    case 'O':
      for (let i = 0; i < 10; i++) {
        db[0].price++;
        metrics.writes++;
        p.applyMutation({
          type: 'update',
          collection: 'items',
          id: db[0].id,
          data: { price: db[0].price },
        });
        await read();
        await read();
      }
      break;
  }
  finish(p);
  await server.clear();
  metrics.storageOperations =
    metrics.calls + metrics.writes + metrics.maintenanceWrites + metrics.subscriptions;
  metrics.durationMs = +(performance.now() - start).toFixed(2);
  metrics.heapDeltaBytes = process.memoryUsage().heapUsed - heap;
  return { metrics, result: { output, db, revision } };
}
export async function runAllBenchmarks() {
  const scenarios = [];
  for (const [index, name] of names.entries()) {
    const id = String.fromCharCode(65 + index);
    const baseline = await execute(id, false);
    const optimized = await execute(id, true);
    assert.deepStrictEqual(optimized.result, baseline.result);
    const field = id === 'E' ? 'subscriptions' : 'documents';
    const before = baseline.metrics,
      after = optimized.metrics;
    scenarios.push({
      id,
      name,
      baseline: before,
      optimized: after,
      unit: field,
      baselineReads: before[field],
      optimizedReads: after[field],
      extraWrites: after.maintenanceWrites,
      estimatedBillingImpact: null,
      reductionPct: calculateNetReduction(before[field], after[field]),
      durationMs: +(before.durationMs + after.durationMs).toFixed(2),
      verifiedEquivalent: assertionPassed(baseline.result, optimized.result),
      notes:
        id === 'E'
          ? 'Source registrations only'
          : id === 'D' || id === 'L'
            ? 'Prebuilt catalog, includes snapshot reads'
            : id === 'N'
              ? 'Simulated metadata'
              : 'Synthetic returned documents',
    });
  }
  return {
    generatedAt: new Date().toISOString(),
    scenarios,
    disclaimer: 'Simulated local workloads. E counts registrations. Cloud billing unknown.',
  };
}
function assertionPassed(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runAllBenchmarks();
  await mkdir('.local', { recursive: true });
  await writeFile('.local/benchmarks.json', JSON.stringify(report, null, 2));
  console.table(
    report.scenarios.map(
      ({ id, name, baselineReads, optimizedReads, extraWrites, reductionPct, verifiedEquivalent }) => ({
        id,
        name,
        baselineReads,
        optimizedReads,
        extraWrites,
        reductionPct,
        verifiedEquivalent,
      }),
    ),
  );
  const features = report.scenarios.map((s) => ({ feature: s.id, documents: s.optimizedReads }));
  if (process.argv.includes('--compare')) {
    const baseline = JSON.parse(await readFile(new URL('baseline.json', import.meta.url)));
    const diff = BudgetManager.compareAgainstBaseline(
      baseline,
      { features },
      { maxIncreasePercent: 0, minDeltaDocs: 1 },
    );
    console.table(diff.regressions);
    assert.deepEqual(
      features.map((x) => x.feature),
      baseline.features.map((x) => x.feature),
    );
    assert.ok(diff.passed, 'Performance regression');
  }
}
