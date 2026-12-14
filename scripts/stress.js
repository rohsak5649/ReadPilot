import { ReadPilot } from 'readpilot';
import assert from 'node:assert/strict';
const heap = () => {
  global.gc();
  return process.memoryUsage().heapUsed;
};
const baseline = heap(),
  samples = [];
for (let pass = 0; pass < 3; pass++) {
  let active = 0,
    errors = 0;
  const p = new ReadPilot({
    mode: 'optimize',
    maxEntries: 64,
    queries: {
      q: {
        cache: true,
        shareListener: true,
        read: async (i) => {
          if (i % 997 === 1) throw Error('synthetic');
          if (i % 2000 === 0) await new Promise((r) => setTimeout(r, 1));
          return { size: 1, i };
        },
        listen: (next) => {
          active++;
          next({ size: 1 });
          return () => active--;
        },
      },
    },
  });
  for (let i = 0; i < 100000; i++) {
    if (i % 1000 === 0) {
      p.logout();
      p.setSession({ userId: String(i) });
    }
    if (i % 100 === 0) {
      p.watch('q', () => {})();
      p.invalidate('q');
    }
    try {
      const snap = await p.get('q', { params: i % 10000, feature: 'feature' + (i % 1000) });
      assert.equal(snap.i, i % 10000);
    } catch (e) {
      assert.equal(e.message, 'synthetic');
      errors++;
    }
    if (i % 25000 === 24999) samples.push({ pass, requests: i + 1, bytes: heap() });
  }
  const report = p.report();
  assert.ok(
    report.cache.entries <= 64 &&
      report.features.length <= 500 &&
      report.queries[0].features.length <= 64,
  );
  assert.equal(active, 0);
  assert.ok(errors > 0);
  p.close();
  assert.equal(p.report().cache.entries, 0);
  samples.push({ pass, requests: 'closed', bytes: heap() });
}
console.log(JSON.stringify({ baseline, samples, final: heap() }));
assert.ok(heap() - baseline < 32 * 1024 * 1024, 'Retained heap growth above 32 MiB');
