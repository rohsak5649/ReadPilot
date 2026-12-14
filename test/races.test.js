import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ReadPilot,
  ServerSharedCache,
  SingleFlight,
  buildQueryIdentity,
  redactObject,
  SummaryEngine,
} from 'readpilot';
import { createWriteAdapters } from '../src/invalidation/write-adapters.js';
function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { resolve, promise };
}
const snap = (n) => ({ size: n });
for (const op of ['refresh', 'tag', 'register', 'collection', 'mutation']) {
  test('publication fence ' + op, async () => {
    const slow = deferred(),
      started = deferred();
    let n = 0;
    const p = new ReadPilot({
      mode: 'optimize',
      queries: {
        q: {
          cache: true,
          tags: ['t'],
          descriptor: { collectionPath: 'items' },
          read: () => {
            started.resolve();
            return ++n === 1 ? slow.promise : snap(n);
          },
        },
      },
    });
    const opts = { params: { page: 1 } };
    const old = p.get('q', opts);
    await started.promise;
    if (op === 'refresh') await p.refresh('q', opts);
    if (op === 'tag') p.invalidateByTag('t');
    if (op === 'collection') p.invalidateCollection('items');
    if (op === 'mutation') p.applyMutation({ collection: 'items', id: 'a', type: 'delete' });
    if (op === 'register')
      p.registerQuery('q', {
        cache: true,
        descriptor: { collectionPath: 'items' },
        read: () => snap(2),
      });
    slow.resolve(snap(1));
    await old;
    assert.equal((await p.get('q', opts)).size, 2);
    p.close();
  });
}
test('server publication fence', async () => {
  const slow = deferred(),
    started = deferred(),
    s = new ServerSharedCache();
  const old = s.getOrLoad('k', () => {
    started.resolve();
    return slow.promise;
  });
  await started.promise;
  await s.invalidate('k');
  await s.getOrLoad('k', () => 2);
  slow.resolve(1);
  await old;
  assert.equal((await s.getOrLoad('k', () => 3)).value, 2);
});
test('transaction attempts are isolated', async () => {
  const seen = [];
  const writes = createWriteAdapters({ applyMutation: (m) => seen.push(m.map((x) => x.id)) });
  let i = 0;
  const result = await writes.runTransaction(
    async (db, cb) => {
      await cb({ delete() {} });
      return cb({ delete() {} });
    },
    null,
    async (tx) => {
      tx.delete({ path: 'items/' + ++i });
      return 7;
    },
  );
  assert.equal(result, 7);
  assert.deepEqual(seen, [['2']]);
});
for (const mode of ['analyze', 'optimize'])
  test('session delivery ' + mode, async () => {
    const slow = deferred();
    const p = new ReadPilot({
      mode,
      session: { userId: 'A' },
      queries: { q: { cache: true, read: () => slow.promise } },
    });
    const read = p.get('q');
    await Promise.resolve();
    p.setSession({ userId: 'B' });
    slow.resolve(snap(1));
    await assert.rejects(read, { name: 'AbortError' });
  });
test('independent deadlines', async () => {
  const f = new SingleFlight(),
    gate = deferred();
  const first = f.execute('q', () => gate.promise, { timeoutMs: 10 });
  const second = f.execute('q', () => 99);
  second.catch(() => {});
  await assert.rejects(first, { name: 'TimeoutError' });
  gate.resolve(8);
  assert.equal((await second).value, 8);
});
test('distinct long labels and composites', () => {
  const k = (label, or) => buildQueryIdentity({ label, descriptor: { or } }).key;
  const a = 'a'.repeat(181);
  assert.equal(new Set([k(a, 1), k(a + 'b', 1), k(a, 2)]).size, 3);
});
test('late source after reconnect ignored and params delivered', () => {
  const events = [],
    seen = [];
  const p = new ReadPilot({
    queries: {
      q: {
        read: () => null,
        listen: (next, e, params) => {
          events.push(() => next(params));
          return () => {};
        },
        pauseWhenHidden: true,
      },
    },
  });
  p.watch('q', (x) => seen.push(x), null, { params: 'page' });
  p.setVisibility(false);
  p.setVisibility(true);
  events.forEach((e) => e());
  assert.deepEqual(seen, ['page']);
});
test('no stale fallback on permission denial', async () => {
  let t = 0;
  const p = new ReadPilot({
    mode: 'optimize',
    now: () => t,
    ttlMs: 1,
    queries: {
      q: {
        policy: 'public',
        cache: true,
        staleIfError: true,
        read: () => {
          if (t) throw Object.assign(Error('denied'), { code: 'permission-denied' });
          return snap(1);
        },
      },
    },
  });
  await p.get('q');
  t = 2;
  await assert.rejects(p.get('q'), /denied/);
});
test('deep redaction stops recursion', () => {
  let obj = { token: 'plaintext' };
  for (let i = 0; i < 10; i++) obj = { obj };
  assert.ok(!JSON.stringify(redactObject(obj)).includes('plaintext'));
});
test('summary event IDs scoped per summary', async () => {
  const s = new SummaryEngine();
  for (const id of ['x', 'y']) await s.applyEvent(id, { eventId: '1', deltas: { n: 1 } });
  assert.equal((await s.readSummary('y'))?.metrics.n, 1);
});
