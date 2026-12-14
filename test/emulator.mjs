import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getDoc,
  getDocs,
  getDocFromServer,
  getDocsFromServer,
  getDocsFromCache,
  onSnapshot,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  runTransaction,
  refEqual,
  queryEqual,
  disableNetwork,
  enableNetwork,
  increment,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  deleteField,
} from 'firebase/firestore';
import {
  MaterializedCatalogAdapter,
  firestoreRevisionStore,
  ReadPilot,
  firestoreQuery,
  firestoreDoc,
  createDeltaList,
} from 'readpilot';
const projectId = 'demo-readpilot';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18086');
assert.equal(process.env.GCLOUD_PROJECT, projectId);
test('Firestore Web SDK • loopback only', { timeout: 50000 }, async (t) => {
  const env = await initializeTestEnvironment({
    projectId,
    firestore: { host: '127.0.0.1', port: 18086 },
  });
  const editor = (uid) => env.authenticatedContext(uid, { editor: true }).firestore();
  const db = editor('a'),
    other = editor('b');
  const items = collection(db, 'items'),
    a = doc(items, 'a'),
    b = doc(items, 'b');
  const list = query(items, where('active', '==', true), orderBy('price'));
  const rows = (s) => s.docs.map((d) => [d.id, d.data()]);
  let qe = 0,
    re = 0;
  const pilot = new ReadPilot({
    mode: 'optimize',
    queries: {
      list: {
        ...firestoreQuery(list, {
          getDocs,
          onSnapshot,
          descriptor: { collectionPath: 'items' },
          queryEqual: (x, y) => {
            qe++;
            return queryEqual(x, y);
          },
          snapshotOptions: { includeMetadataChanges: true },
        }),
        cache: true,
        shareListener: true,
      },
      a: {
        ...firestoreDoc(a, {
          getDoc,
          refEqual: (x, y) => {
            re++;
            return refEqual(x, y);
          },
        }),
        cache: true,
      },
    },
  });
  const w = pilot.writes;
  try {
    await t.test(
      'rules, identity, batch, filters, ordered pagination and native snapshots',
      async () => {
        await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'items')));
        await assertFails(
          setDoc(doc(env.authenticatedContext('a').firestore(), 'items/a'), { price: 0 }),
        );
        await assertFails(getDoc(doc(other, 'users/a')));
        await w
          .wrapWriteBatch(writeBatch(db))
          .set(a, { active: true, price: 4 })
          .set(b, { active: true, price: 7 })
          .commit();
        const result = await pilot.get('list');
        assert.equal(result.metadata.fromCache, false);
        assert.deepEqual(rows(result), rows(await getDocsFromServer(list)));
        assert.equal(await pilot.get('list'), result);
        assert.deepEqual((await pilot.get('a')).data(), (await getDoc(a)).data());
        assert.ok(qe && re);
        const page = query(list, startAfter(result.docs[0]), limit(1));
        pilot.registerQuery('page', { ...firestoreQuery(page, { getDocs }), cache: true });
        assert.deepEqual(rows(await pilot.get('page')), rows(result).slice(1));
      },
    );
    await t.test('mergeFields, transforms and delete retain native contract', async () => {
      await w.setDoc(setDoc, a, { tags: ['x'], unused: true }, { mergeFields: ['tags'] });
      await w.updateDoc(updateDoc, a, {
        price: increment(1),
        tags: arrayUnion('y'),
        'nested.n': 9,
        ts: serverTimestamp(),
      });
      await w.updateDoc(updateDoc, a, { tags: arrayRemove('x'), 'nested.n': deleteField() });
      const after = await pilot.get('a');
      assert.equal(after.get('price'), 5);
      assert.deepEqual(after.get('tags'), ['y']);
      assert.equal(after.get('unused'), undefined);
      assert.equal(after.get('nested.n'), undefined);
      assert.ok(after.get('ts').seconds);
      const extra = await w.addDoc(addDoc, items, { active: false });
      await w.deleteDoc(deleteDoc, extra);
      assert.equal((await getDoc(extra)).exists(), false);
    });
    await t.test('transaction conflict forces a real retry', async () => {
      let attempts = 0;
      const result = await w.runTransaction(
        runTransaction,
        db,
        async (tx) => {
          const prev = await tx.get(a);
          if (++attempts === 1) await updateDoc(doc(other, 'items/a'), { price: 10 });
          tx.update(a, { price: prev.get('price') + 1 });
          return prev.get('price');
        },
        { maxAttempts: 4 },
      );
      assert.ok(attempts >= 2);
      assert.equal(result, 10);
      assert.equal((await pilot.get('a')).get('price'), 11);
    });
    await t.test('cross-client listener, replay, removal, move and invalidation', async () => {
      const update = createDeltaList((d) => d.id);
      let resolve, reject;
      const observe = (predicate) =>
        new Promise((ok, fail) => {
          resolve = (s) => {
            if (predicate(s)) ok(s);
          };
          reject = fail;
        });
      let waiting = observe((s) => !s.metadata.fromCache);
      const stop = pilot.watch(
        'list',
        (s) => {
          try {
            assert.deepEqual(
              update(s),
              s.docs.map((d) => d.id),
            );
            resolve(s);
          } catch (e) {
            reject(e);
          }
        },
        (e) => reject(e),
      );
      await waiting;
      const late = createDeltaList((d) => d.id);
      let ids;
      const off = pilot.watch('list', (s) => {
        ids = late(s);
      });
      assert.deepEqual(ids, ['b', 'a']);
      assert.equal(pilot.report().listeners, 1);
      await pilot.get('list');
      waiting = observe((s) => s.docs[0]?.id === 'a');
      await updateDoc(doc(other, 'items/a'), { price: 1 });
      await waiting;
      assert.deepEqual(ids, ['a', 'b']);
      assert.deepEqual(rows(await pilot.get('list')), rows(await getDocsFromServer(list)));
      waiting = observe((s) => s.size === 1);
      await deleteDoc(doc(other, 'items/b'));
      await waiting;
      assert.deepEqual(ids, ['a']);
      off();
      stop();
    });
    await t.test('offline metadata and authoritative reconnect', async () => {
      await disableNetwork(db);
      assert.equal((await getDocsFromCache(list)).metadata.fromCache, true);
      await enableNetwork(db);
      pilot.invalidate('list');
      assert.deepEqual(rows(await pilot.refresh('list')), rows(await getDocsFromServer(list)));
    });
    await t.test('two Firestore catalog writers race and preserve both edits', async () => {
      const create = (db) => {
        const store = firestoreRevisionStore(doc(db, 'items/catalog'), {
          getDocFromServer,
          runTransaction,
        });
        return {
          store,
          c: new MaterializedCatalogAdapter({ ...store, loadSourceCollection: async () => [] }),
        };
      };
      const left = create(db),
        right = create(other);
      await left.c.reconcile();
      await Promise.all([left.c.readCatalog(), right.c.readCatalog()]);
      await Promise.all([
        left.c.applyTargetedUpdate({ id: 'one', data: { n: 1 } }),
        right.c.applyTargetedUpdate({ id: 'two', data: { n: 2 } }),
      ]);
      const stored = (await getDocFromServer(doc(db, 'items/catalog'))).data();
      assert.equal(stored.revision, 3);
      assert.deepEqual(stored.items, { one: { id: 'one', n: 1 }, two: { id: 'two', n: 2 } });
      assert.ok(left.store.stats().conflicts + right.store.stats().conflicts >= 1);
    });
    await t.test('account and permission transitions rebind native loaders', async () => {
      const profile = doc(db, 'users/a');
      await setDoc(profile, { owner: 'a' });
      pilot.registerQuery('me', {
        ...firestoreDoc(profile, { getDoc: getDocFromServer, refEqual }),
        cache: true,
      });
      assert.equal((await pilot.get('me')).get('owner'), 'a');
      pilot.setSession({ userId: 'b', tenantId: 'two', permissions: [] });
      pilot.registerQuery('me', {
        ...firestoreDoc(doc(other, 'users/a'), { getDoc: getDocFromServer, refEqual }),
        cache: true,
      });
      await assert.rejects(pilot.get('me'), (e) => e.code === 'permission-denied');
    });
  } finally {
    pilot.close();
    await env.cleanup();
  }
});
