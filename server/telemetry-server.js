import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { runAllBenchmarks } from '../benchmarks/run-benchmarks.js';

const STATIC_FILES = new Map([
  ['/report.js', 'src/analytics/report.js'],
  ['/', 'public/index.html'],
  ['/index.html', 'public/index.html'],
  ['/style.css', 'public/style.css'],
  ['/app.js', 'public/app.js'],
  ['/src/index.js', 'src/index.js'],
  ['/src/scenario.js', 'src/scenario.js'],
]);

const MIME = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
};

const MAX_BODY_BYTES = 256 * 1024;
const MAX_STORED_REPORTS = 25;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 120;

import { validateReportPayload, wireReport } from '../src/analytics/report.js';
export { validateReportPayload };

export function createDashboardServer({
  port = Number(process.env.PORT || 4173),
  host = '127.0.0.1',
  telemetryToken = process.env.READPILOT_TELEMETRY_TOKEN || randomBytes(16).toString('hex'),
  requireToken = Boolean(process.env.READPILOT_TELEMETRY_TOKEN),
  rootUrl = new URL('../', import.meta.url),
} = {}) {
  if (host !== '127.0.0.1') throw Error('Loopback only');
  const reports = [];
  const sseClients = new Set();
  const rateBuckets = new Map();

  function checkRateLimit(ip) {
    const now = Date.now();
    const bucket = rateBuckets.get(ip) ?? [];
    const recent = bucket.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
      rateBuckets.set(ip, recent);
      return false;
    }
    recent.push(now);
    rateBuckets.set(ip, recent);
    return true;
  }

  function broadcastSse(event, data) {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of [...sseClients]) {
      try {
        if (!res.write(chunk)) {
          sseClients.delete(res);
          res.end();
        }
      } catch {
        sseClients.delete(res);
      }
    }
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url || '/', `http://${host}:${port}`);
    const origin = req.headers.origin;

    const authority = host + ':' + (server.address()?.port ?? port);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    if (
      (req.headers.host && req.headers.host !== authority) ||
      (origin && origin !== 'http://' + authority)
    ) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Origin not allowed (localhost only)' }));
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-ReadPilot-Token');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    // API: Health / metadata
    if (req.method === 'GET' && url.pathname === '/api/config') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(
        JSON.stringify({
          version: '1.0.0',
          host,
          port,
          telemetryEndpoint: `http://${host}:${port}/api/telemetry`,
          requireToken,
          connectedClients: sseClients.size,
          storedReports: reports.length,
        }),
      );
    }

    // API: Run reproducible benchmarks (Scenarios A-J)
    if (req.method === 'GET' && url.pathname === '/api/benchmarks') {
      try {
        const result = await runAllBenchmarks();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    if (['/api/reports', '/api/events', '/api/reports/clear', '/api/telemetry'].includes(url.pathname)) {
      if (!requireToken) {
        res.writeHead(403);
        return res.end();
      }
      if (!telemetryToken || req.headers['x-readpilot-token'] !== telemetryToken) {
        res.writeHead(401);
        return res.end();
      }
    }
    // API: List received live telemetry reports
    if (req.method === 'GET' && url.pathname === '/api/reports') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ reports }));
    }

    // API: Clear stored telemetry reports
    if (req.method === 'POST' && url.pathname === '/api/reports/clear') {
      reports.length = 0;
      broadcastSse('cleared', { count: 0 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }

    // API: SSE stream for live dashboard updates
    if (req.method === 'GET' && url.pathname === '/api/events') {
      if (sseClients.size >= 8) {
        res.writeHead(429);
        return res.end();
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ storedReports: reports.length })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // API: Ingest aggregate telemetry report
    if (req.method === 'POST' && url.pathname === '/api/telemetry') {
      const ip = req.socket.remoteAddress || '127.0.0.1';
      if (!checkRateLimit(ip)) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
      }

      try {
        const raw = await readBody(req, MAX_BODY_BYTES);
        const parsed = JSON.parse(raw);
        if (!validateReportPayload(parsed)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Invalid ReadPilot report schema' }));
        }
        if (reports.length >= MAX_STORED_REPORTS) reports.shift();
        const clean = wireReport(parsed);
        reports.push(clean);
        broadcastSse('report', clean);
        res.writeHead(202, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ accepted: true, stored: reports.length }));
      } catch (err) {
        const status = err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
      }
    }

    // Static dashboard assets
    const filePath = STATIC_FILES.get(url.pathname);
    if (!filePath) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not Found');
    }

    try {
      const data = await readFile(new URL(filePath, rootUrl));
      const ext = filePath.split('.').pop();
      res.writeHead(200, {
        'Content-Type': `${MIME[ext] || 'application/octet-stream'}; charset=utf-8`,
        'Cache-Control': 'no-store',
      });
      return res.end(data);
    } catch {
      res.writeHead(500);
      return res.end();
    }
  }

  const server = createServer((req, res) =>
    handleRequest(req, res).catch(() => {
      res.writeHead(400);
      res.end();
    }),
  );

  return {
    server,
    handleRequest,
    telemetryToken,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ host, port: typeof addr === 'object' ? addr.port : port });
        });
      });
    },
    close() {
      for (const client of sseClients) client.end();
      sseClients.clear();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error('Payload too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
