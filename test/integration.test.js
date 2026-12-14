import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createDashboardServer, validateReportPayload } from '../server/telemetry-server.js';
import { ReadPilot, firestoreQuery, firestoreDoc, DATA_POLICIES } from '../src/sdk.js';
import { runAllBenchmarks } from '../benchmarks/run-benchmarks.js';

/**
 * In-process HTTP invoker for testing the exact telemetry server handler
 * deterministically in any CI or sandboxed environment without requiring open sockets.
 */
async function invokeServer(handleRequest, { method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  req.socket = { remoteAddress: '127.0.0.1' };
  req.destroy = () => {};

  const resHeaders = {};
  let statusCode = 200;
  let chunks = '';
  let resolveDone;
  const done = new Promise(r => { resolveDone = r; });

  const res = {
    setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
    writeHead(code, hdrs = {}) {
      statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) resHeaders[k.toLowerCase()] = v;
      return this;
    },
    write(chunk) { chunks += String(chunk); },
    end(chunk = '') {
      if (chunk) chunks += String(chunk);
      resolveDone();
    }
  };

  const pending = handleRequest(req, res);
  if (body !== null) {
    const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    req.emit('data', buf);
  }
  req.emit('end');
  await Promise.all([pending, done]);

  return {
    status: statusCode,
    headers: resHeaders,
    text: chunks,
    json: () => JSON.parse(chunks)
  };
}

test('live localhost telemetry server enforces origin, token auth, schema validation, and privacy', async () => {
  const srv = createDashboardServer({ port: 4173, telemetryToken: 'test-secret-token', requireToken: true });

  // 1. Rejects non-localhost Origin
  const badOrigin = await invokeServer(srv.handleRequest, {
    method: 'GET',
    url: '/api/config',
    headers: { Origin: 'https://evil.example.com' }
  });
  assert.equal(badOrigin.status, 403);

  // 2. Rejects missing/invalid token on POST /api/telemetry
  const unauth = await invokeServer(srv.handleRequest, {
    method: 'POST',
    url: '/api/telemetry',
    headers: { 'Content-Type': 'application/json' },
    body: {}
  });
  assert.equal(unauth.status, 401);

  // 3. Rejects invalid report schema
  const badSchema = await invokeServer(srv.handleRequest, {
    method: 'POST',
    url: '/api/telemetry',
    headers: { 'Content-Type': 'application/json', 'X-ReadPilot-Token': 'test-secret-token' },
    body: { schema: 'wrong' }
  });
  assert.equal(badSchema.status, 400);

  // 4. Accepts valid aggregate report and guarantees zero raw document contents
  const pilot = new ReadPilot({
    project: 'TelemetryIntegration',
    mode: 'optimize',
    queries: {
      products: {
        read: async () => ({ size: 12, docs: [{ id: 'p1', data: () => ({ secret: 'never-sent' }) }] }),
        policy: DATA_POLICIES.PUBLIC,
        cache: true
      }
    }
  });
  await pilot.get('products', { feature: 'Home' });
  await pilot.get('products', { feature: 'Home' });
  const report = pilot.report();

  const accepted = await invokeServer(srv.handleRequest, {
    method: 'POST',
    url: '/api/telemetry',
    headers: { 'Content-Type': 'application/json', 'X-ReadPilot-Token': 'test-secret-token' },
    body: report
  });
  assert.equal(accepted.status, 202);

  for(const url of ['/api/reports','/api/events','/api/reports/clear'])assert.equal((await invokeServer(srv.handleRequest,{url})).status,401)
  const stored = await invokeServer(srv.handleRequest, { method: 'GET', url: '/api/reports',headers:{'X-ReadPilot-Token':'test-secret-token'} });
  const data = stored.json();
  assert.equal(data.reports.length, 1);
  assert.equal(data.reports[0].project, 'Local SDK');
  assert.equal(validateReportPayload(data.reports[0]), true);
  assert.equal(JSON.stringify(data.reports[0]).includes('never-sent'), false);

  // 5. /api/benchmarks endpoint executes all 15 scenarios
  const benchRes = await invokeServer(srv.handleRequest, { method: 'GET', url: '/api/benchmarks' });
  assert.equal(benchRes.status, 200);
  const bench = benchRes.json();
  assert.equal(bench.scenarios.length, 15);
  assert.ok(bench.scenarios.every(s => s.verifiedEquivalent === true));

  pilot.close();
});

test('Firestore Web SDK contract adapters (firestoreQuery + firestoreDoc) preserve snapshots and semantics', async () => {
  const mockQuery = { type: 'collection', path: 'products', firestore: { app: { options: { projectId: 'demo-readpilot' } } } };
  const mockDocRef = { type: 'document', path: 'products/p1', firestore: { app: { options: { projectId: 'demo-readpilot' } } } };

  let queryCalls = 0;
  let docCalls = 0;
  const pilot = new ReadPilot({
    project: 'FirestoreContract',
    mode: 'optimize',
    queries: {
      allProducts: {
        ...firestoreQuery(mockQuery, {
          getDocs: async () => {
            queryCalls++;
            return { size: 3, docs: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }], metadata: { fromCache: false } };
          }
        }),
        policy: DATA_POLICIES.PUBLIC,
        cache: true
      },
      oneProduct: {
        ...firestoreDoc(mockDocRef, {
          getDoc: async () => {
            docCalls++;
            return { id: 'p1', exists: () => true, data: () => ({ name: 'Serum' }), metadata: { fromCache: false } };
          }
        }),
        policy: DATA_POLICIES.PUBLIC,
        cache: true
      }
    }
  });

  const [q1, q2] = await Promise.all([pilot.get('allProducts'), pilot.get('allProducts')]);
  assert.equal(q1, q2);
  assert.equal(queryCalls, 1);

  const d1 = await pilot.get('oneProduct');
  const d2 = await pilot.get('oneProduct');
  assert.equal(d1, d2);
  assert.equal(d1.data().name, 'Serum');
  assert.equal(docCalls, 1);
  assert.equal(pilot.report().totals.documentsReturned, 4);
  pilot.close();
});

test('Benchmark suite Scenarios A-O all pass equivalence verification', async () => {
  const results = await runAllBenchmarks();
  assert.equal(results.scenarios.length, 15);
  for (const s of results.scenarios) {
    assert.equal(s.verifiedEquivalent, true, `Scenario ${s.id} failed equivalence`);
  }
});
