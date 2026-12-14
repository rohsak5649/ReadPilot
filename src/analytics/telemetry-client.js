/**
 * Optional, privacy-preserving local telemetry client.
 *
 * Security & safety guarantees:
 * - Disabled by default; requires explicit developer opt-in.
 * - Transmits ONLY aggregate ReadPilot report metrics (never raw customer docs or auth tokens).
 * - Targets localhost by default; rejects non-localhost unless explicitly allowed.
 * - Bounded offline buffer & rate limiting (backpressure protection).
 * - Never throws into the host application if the dashboard is offline.
 * - Generates zero Firestore reads or writes.
 */
import { wireReport } from './report.js';
export class TelemetryClient {
  #controller = null;
  #retries = 0;

  #endpoint;
  #token;
  #flushIntervalMs;
  #maxBufferSize;
  #enabled;
  #buffer = [];
  #timer = null;
  #inFlight = false;
  #stats = { sent: 0, dropped: 0, failures: 0 };

  constructor({
    enabled = false,
    endpoint = 'http://127.0.0.1:4173/api/telemetry',
    token = null,
    flushIntervalMs = 2000,
    maxBufferSize = 20,
    allowRemote = false,
  } = {}) {
    if (enabled && allowRemote && new URL(endpoint).protocol !== 'https:' && !isLocalhostUrl(endpoint))
      throw Error('Remote telemetry requires HTTPS');
    if (enabled && !allowRemote && !isLocalhostUrl(endpoint)) {
      throw new Error(`TelemetryClient only allows localhost endpoints by default (got ${endpoint})`);
    }
    if (enabled && !token) throw Error('Provide a local telemetry token');
    this.#enabled = Boolean(enabled);
    this.#endpoint = endpoint;
    this.#token = token;
    this.#flushIntervalMs = Math.max(500, flushIntervalMs);
    this.#maxBufferSize = Math.max(1, Math.min(100, maxBufferSize));
  }

  get enabled() {
    return this.#enabled;
  }

  enqueue(aggregateReport) {
    if (!this.#enabled || !aggregateReport) return;
    if (this.#buffer.length >= this.#maxBufferSize) {
      this.#buffer.shift();
      this.#stats.dropped++;
    }
    this.#retries = 0;
    this.#buffer.length = 0;
    this.#buffer.push(aggregateReport);
    this.#scheduleFlush();
  }

  async flush() {
    if (!this.#enabled || this.#inFlight || !this.#buffer.length) return;
    if (typeof globalThis.fetch !== 'function') return;

    this.#inFlight = true;
    const latest = this.#buffer[this.#buffer.length - 1];
    const batchSize = this.#buffer.length;
    this.#buffer.length = 0;

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (this.#token) headers['X-ReadPilot-Token'] = this.#token;
      const body = JSON.stringify(wireReport(typeof latest === 'function' ? latest() : latest));
      if (new TextEncoder().encode(body).length > 262144) {
        this.#stats.dropped++;
        return;
      }
      this.#controller = new AbortController();
      const res = await fetch(this.#endpoint, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.any([this.#controller.signal, AbortSignal.timeout(5000)]),
      });
      if (res.ok) {
        this.#stats.sent += batchSize;
      } else {
        this.#stats.failures++;
      }
    } catch {
      this.#stats.failures++;
      // Re-buffer latest snapshot if space allows, without breaking host app
      if (this.#enabled && !this.#buffer.length && this.#retries++ < 2) {
        this.#buffer.unshift(latest);
      }
    } finally {
      this.#inFlight = false;
      this.#controller = null;
      if (this.#enabled && this.#buffer.length) this.#scheduleFlush();
    }
  }

  stop() {
    this.#enabled = false;
    this.#controller?.abort();
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#buffer.length = 0;
  }

  stats() {
    return { ...this.#stats, buffered: this.#buffer.length, enabled: this.#enabled };
  }

  #scheduleFlush() {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.flush();
    }, this.#flushIntervalMs);
    this.#timer.unref?.();
  }
}

function isLocalhostUrl(url) {
  try {
    const parsed = new URL(url);
    return (
      !parsed.username &&
      !parsed.password &&
      ['http:', 'https:'].includes(parsed.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}
