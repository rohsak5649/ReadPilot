import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ReadPilot,
  DATA_POLICIES,
  buildQueryIdentity,
  SessionScope,
  redactString,
  redactObject
} from '../src/sdk.js';

function snap(docs) {
  return {
    docs: docs.map(d => ({ id: d.id, data: () => ({ ...d }), exists: () => true })),
    size: docs.length,
    empty: docs.length === 0,
    forEach: cb => docs.forEach(cb),
    docChanges: () => [],
    metadata: { fromCache: false }
  };
}

test('query identity isolates different filters, cursors, projects, databases, tenants, and auth scopes', () => {
  const scopeA = new SessionScope({ projectId: 'proj-a', databaseId: '(default)', tenantId: 't1', userId: 'u1' });
  const scopeB = new SessionScope({ projectId: 'proj-b', databaseId: '(default)', tenantId: 't1', userId: 'u1' });
  const scopeDb2 = new SessionScope({ projectId: 'proj-a', databaseId: 'analytics', tenantId: 't1', userId: 'u1' });
  const scopeTenant2 = new SessionScope({ projectId: 'proj-a', databaseId: '(default)', tenantId: 't2', userId: 'u1' });
  const scopeUser2 = new SessionScope({ projectId: 'proj-a', databaseId: '(default)', tenantId: 't1', userId: 'u2' });

  const baseDesc = { collectionPath: 'orders', where: [{ field: 'status', op: '==', value: 'open' }], limit: 20 };
  const diffFilter = { ...baseDesc, where: [{ field: 'status', op: '==', value: 'closed' }] };
  const diffCursor = { ...baseDesc, startAfter: ['order-20'] };

  const idBase = buildQueryIdentity({ label: 'orders', descriptor: baseDesc, scope: scopeA });
  const idFilter = buildQueryIdentity({ label: 'orders', descriptor: diffFilter, scope: scopeA });
  const idCursor = buildQueryIdentity({ label: 'orders', descriptor: diffCursor, scope: scopeA });
  const idProj = buildQueryIdentity({ label: 'orders', descriptor: baseDesc, scope: scopeB });
  const idDb = buildQueryIdentity({ label: 'orders', descriptor: baseDesc, scope: scopeDb2 });
  const idTenant = buildQueryIdentity({ label: 'orders', descriptor: baseDesc, scope: scopeTenant2 });
  const idUser = buildQueryIdentity({ label: 'orders', descriptor: baseDesc, scope: scopeUser2 });

  const keys = new Set([idBase.key, idFilter.key, idCursor.key, idProj.key, idDb.key, idTenant.key, idUser.key]);
  assert.equal(keys.size, 7);
});

test('query identity handles Firestore Timestamp, GeoPoint, DocumentReference, and bypasses unsafe converters', () => {
  const scope = new SessionScope({ userId: 'u1' });
  const ts1 = { seconds: 1700000000, nanoseconds: 0, toMillis: () => 1700000000000 };
  const ts2 = { seconds: 1700000001, nanoseconds: 0, toMillis: () => 1700000001000 };
  const geo = { latitude: 12.97, longitude: 77.59, isEqual: () => true };
  const docRef = { type: 'document', path: 'users/u1', firestore: { app: { options: { projectId: 'p1' } } } };

  const a = buildQueryIdentity({
    label: 'events',
    descriptor: { collectionPath: 'events', where: [{ field: 'at', op: '>=', value: ts1 }, { field: 'loc', op: '==', value: geo }, { field: 'ref', op: '==', value: docRef }] },
    scope
  });
  const b = buildQueryIdentity({
    label: 'events',
    descriptor: { collectionPath: 'events', where: [{ field: 'at', op: '>=', value: ts2 }, { field: 'loc', op: '==', value: geo }, { field: 'ref', op: '==', value: docRef }] },
    scope
  });
  assert.equal(a.cacheable, true);
  assert.notEqual(a.key, b.key);

  const unsafeConverter = buildQueryIdentity({
    label: 'events',
    descriptor: { collectionPath: 'events', converter: { toFirestore: x => x, fromFirestore: x => x } },
    scope
  });
  assert.equal(unsafeConverter.cacheable, false);
  assert.equal(unsafeConverter.reason, 'unidentified-converter');
});

test('logout during pending queries and rapid user switching prevent cross-user data leakage', async () => {
  let resolveUser1;
  let calls = 0;
  const pilot = new ReadPilot({
    project: 'AuthTest',
    mode: 'optimize',
    session: { userId: 'user-1', tenantId: 't1' },
    queries: {
      profile: {
        read: () => {
          calls++;
          if (calls === 1) {
            return new Promise(resolve => { resolveUser1 = resolve; });
          }
          return Promise.resolve(snap([{ id: 'user-2', name: 'User Two' }]));
        },
        policy: DATA_POLICIES.PRIVATE,
        cache: true,
        ttlMs: 60000
      }
    }
  });

  // User 1 starts a pending request
  const p1 = pilot.get('profile', { feature: 'Profile' });

  // User logs out and switches to User 2 BEFORE User 1's request resolves
  await Promise.resolve();
  const cancelled=assert.rejects(p1,{name:"AbortError"});
  pilot.logout();
  pilot.setSession({ userId: 'user-2' });

  // User 2 fetches profile
  const u2Snap = await pilot.get('profile', { feature: 'Profile' });
  assert.equal(u2Snap.docs[0].id, 'user-2');

  // Now User 1's stale response arrives late — it must NOT overwrite User 2's cache!
  resolveUser1(snap([{ id: 'user-1', name: 'User One' }]));
  await cancelled;

  const u2Again = await pilot.get('profile', { feature: 'Profile' });
  assert.equal(u2Again.docs[0].id, 'user-2');
  assert.equal(calls, 2);
  pilot.close();
});

test('critical data policy and global bypass switch always bypass caching and deduplication', async () => {
  let payCalls = 0;
  let catCalls = 0;
  const pilot = new ReadPilot({
    project: 'CriticalTest',
    mode: 'optimize',
    queries: {
      payment: {
        read: async () => { payCalls++; return snap([{ id: `pay-${payCalls}` }]); },
        policy: DATA_POLICIES.CRITICAL,
        cache: true,
        dedupe: true
      },
      catalog: {
        read: async () => { catCalls++; return snap([{ id: 'c1' }]); },
        policy: DATA_POLICIES.PUBLIC,
        cache: true
      }
    }
  });

  await Promise.all([pilot.get('payment'), pilot.get('payment')]);
  await pilot.get('payment');
  assert.equal(payCalls, 3);

  await pilot.get('catalog');
  await pilot.get('catalog');
  assert.equal(catCalls, 1);

  // Global bypass switch immediately forces direct reads
  pilot.setBypass(true);
  await pilot.get('catalog');
  assert.equal(catCalls, 2);
  pilot.close();
});

test('SSR isolation: separate ReadPilot instances per request share zero private state', async () => {
  const req1 = new ReadPilot({
    project: 'SSR',
    mode: 'optimize',
    session: { userId: 'alice' },
    queries: { me: { read: async () => snap([{ id: 'alice' }]), cache: true } }
  });
  const req2 = new ReadPilot({
    project: 'SSR',
    mode: 'optimize',
    session: { userId: 'bob' },
    queries: { me: { read: async () => snap([{ id: 'bob' }]), cache: true } }
  });
  const a = await req1.get('me');
  const b = await req2.get('me');
  assert.equal(a.docs[0].id, 'alice');
  assert.equal(b.docs[0].id, 'bob');
  req1.close();
  req2.close();
});

test('PII and authentication tokens are redacted from labels and diagnostic objects', () => {
  const raw = 'user alice@example.com phone +1-415-555-0199 Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123456789';
  const clean = redactString(raw);
  assert.equal(clean.includes('alice@example.com'), false);
  assert.equal(clean.includes('555-0199'), false);
  assert.equal(clean.includes('eyJhbGci'), false);

  const obj = redactObject({ email: 'secret@corp.com', idToken: 'tok_123', feature: 'Home' });
  assert.equal(obj.email, '[REDACTED]');
  assert.equal(obj.idToken, '[REDACTED]');
  assert.equal(obj.feature, 'Home');
});

test('independent AbortSignal cancellation and timeout recovery work cleanly', async () => {
  let resolveSlow;
  let attempts = 0;
  const pilot = new ReadPilot({
    project: 'AbortTimeout',
    mode: 'optimize',
    queries: {
      slow: {
        read: () => {
          attempts++;
          if (attempts === 1) return new Promise(r => { resolveSlow = r; });
          return Promise.resolve(snap([{ id: 'ok' }]));
        },
        dedupe: true
      },
      hanging: {
        read: () => new Promise(() => {}),
        dedupe: true
      }
    }
  });

  const ac = new AbortController();
  const pAborted = pilot.get('slow', { signal: ac.signal });
  const pKept = pilot.get('slow');
  ac.abort(new Error('component unmounted'));

  await assert.rejects(pAborted, /component unmounted/);
  resolveSlow(snap([{ id: 'shared-ok' }]));
  const res = await pKept;
  assert.equal(res.docs[0].id, 'shared-ok');

  // Timeout recovery
  await assert.rejects(pilot.get('hanging', { timeoutMs: 25 }), /timed out/);
  pilot.close();
});

test('permission-denied errors are not cached and propagate cleanly', async () => {
  let calls = 0;
  const permErr = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  const pilot = new ReadPilot({
    project: 'PermDenied',
    mode: 'optimize',
    queries: {
      admin: {
        read: async () => {
          calls++;
          if (calls === 1) throw permErr;
          return snap([{ id: 'ok' }]);
        },
        cache: true
      }
    }
  });
  await assert.rejects(pilot.get('admin'), /permissions/);
  const ok = await pilot.get('admin');
  assert.equal(ok.size, 1);
  assert.equal(calls, 2);
  pilot.close();
});
