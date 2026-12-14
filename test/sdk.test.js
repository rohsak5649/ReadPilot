import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReadPilot, firestoreQuery, createDeltaList } from 'readpilot';

function setup(mode, overrides = {}) {
  let n = 0;
  return new ReadPilot({ mode, queries: {
    list: { read: () => ({ size: 10, docs: ['private'], n: ++n }), cache: true },
    fresh: { read: () => ({ size: 1 }) }
  }, ...overrides });
}

test('analysis preserves calls, recommendations estimate overlap without exposing documents', async () => {
  for (const mode of [undefined, 'recommend']) {
    const engine = setup(mode);
    const [a,b] = await Promise.all([engine.get('list'),engine.get('list')]);
    assert.notEqual(a,b);
    const report = engine.report();
    assert.equal(report.features[0].documents, 20);
    assert.equal(report.features[0].potential, mode ? 10 : 0);
    assert.equal(JSON.stringify(report).includes('private'), false);
    assert.equal(engine.report().mode, mode ?? 'analyze');
  }
});

test('optimization needs explicit approval, respects feature attribution and session boundaries', async () => {
  const engine = setup('optimize');
  const [a,b] = await Promise.all(['home','menu'].map(feature => engine.get('list', {feature})));
  assert.equal(a,b);
  assert.equal(engine.report().features[1].reused, 10);
  assert.notEqual(await setup('optimize').get('list'), a);
  engine.invalidate('list');
  assert.notEqual(await engine.get('list'), a);
  const fresh = await Promise.all([engine.get('fresh'),engine.get('fresh')]);
  assert.notEqual(...fresh);
  engine.close();
  await assert.rejects(engine.get('list'), /closed/);
});

test('dedupe only shares pending work', async () => {
  const engine = setup('optimize', { queries: { x: { dedupe: true, read: () => ({size: 1}) } } });
  const [a,b] = await Promise.all([engine.get('x'), engine.get('x')]);
  assert.equal(a,b);
  assert.notEqual(a, await engine.get('x'));
});

test('feature alert fires once, assertion fails in CI', async () => {
  const alerts = [];
  const engine = setup('analyze', { budgets: { list: 10 }, onAlert: a => alerts.push(a) });
  await engine.get('list');
  engine.assertBudgets();
  await engine.get('list');
  await engine.get('list');
  assert.equal(alerts.length,1);
  assert.throws(() => engine.assertBudgets(), /list/);
});

test('listener replay, invalidation, cleanup and recovery after terminal errors', async () => {
  let next, fail, stops = 0;
  const adapter = firestoreQuery('list', {
    getDocs: () => ({size: 1}),
    onSnapshot(key, handler, error) {
      next = handler;
      fail = error;
      return () => stops++;
    }
  });
  const engine = setup('optimize', { queries: { list: { ...adapter, cache: true, shareListener: true } } });
  const original = await engine.get('list');
  const seen = [];
  const watch = () => engine.watch('list', x => seen.push(x), e => seen.push(e));
  const stop = watch();
  next(1);
  const stop2 = watch();
  assert.equal(engine.report().listeners,1);
  assert.notEqual(await engine.get('list'),original);
  stop();
  stop();
  next(2);
  stop2();
  assert.equal(stops,1);
  watch();
  fail('offline');
  watch();
  next(3);
  engine.close();
  assert.equal(stops,3);
  assert.deepEqual(seen,[1,1,2,'offline',3]);
});

test('delta list handles late join, reorder, removal and insert without remapping unchanged docs', () => {
  let mapped = 0;
  const update = createDeltaList(doc => { mapped++; return doc; });
  assert.deepEqual(update({ docs: ['a','b','c'] }), ['a','b','c']);
  assert.deepEqual(update({ docChanges: () => [
    { type:'modified', oldIndex:2, newIndex:0, doc:'C' },
    { type:'removed', oldIndex:1 },
    { type:'added', newIndex:2, doc:'d' }
  ] }), ['C','b','d']);
  assert.equal(mapped,5);
});
