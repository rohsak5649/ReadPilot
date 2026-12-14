/**
 * Smart Real-Time Listener Manager.
 *
 * Features:
 * - Reference-counted shared onSnapshot subscriptions (opt-in per query)
 * - Latest snapshot replay to late-joining subscribers
 * - Configurable unsubscribe grace period (React Strict Mode friendly)
 * - Full lifecycle metrics: physical registrations, logical subscribers,
 *   active listeners, lifetime, updates, docChanges (added/modified/removed),
 *   duplicate subscriptions avoided, reconnections
 * - Safe subscriber isolation (one throwing callback never breaks siblings)
 * - Auth/session change teardown & optional visibility pause/resume hooks
 */

import { sanitizeLabel } from '../utilities/redaction.js';
function safeInvoke(fn, arg) {
  try {
    fn?.(arg);
  } catch (error) {
    console.error('ReadPilot listener callback failed', error);
  }
}

export class ListenerManager {
  #streams = new Set();
  #stats = {
    physicalRegistrations: 0,
    logicalSubscriptions: 0,
    duplicatesAvoided: 0,
    updatesReceived: 0,
    reconnections: 0,
    docsAdded: 0,
    docsModified: 0,
    docsRemoved: 0,
    errors: 0,
  };
  #defaultGracePeriodMs;
  #now;
  #visible = true;

  constructor({ gracePeriodMs = 0, now = Date.now } = {}) {
    if (!Number.isSafeInteger(gracePeriodMs) || gracePeriodMs < 0) {
      throw new RangeError('Invalid listener gracePeriodMs');
    }
    this.#defaultGracePeriodMs = gracePeriodMs;
    this.#now = now;
  }

  has(identityKey) {
    return [...this.#streams].some((s) => s.identityKey === identityKey && s.clients.size);
  }
  get activeListeners() {
    return this.#streams.size;
  }

  get activeSubscribers() {
    let total = 0;
    for (const s of this.#streams) total += s.clients.size;
    return total;
  }

  /**
   * Subscribes to a query listener.
   */
  watch({
    identityKey,
    label,
    listen,
    next,
    error,
    share = false,
    policy = 'private',
    gracePeriodMs = this.#defaultGracePeriodMs,
    pauseWhenHidden = false,
    onSnapshotEmit = null,
  }) {
    if (typeof listen !== 'function' || typeof next !== 'function') {
      throw new TypeError('Expected a listener adapter and callback');
    }

    this.#stats.logicalSubscriptions++;
    const client = { next, error, subscribedAt: this.#now() };

    let stream = share
      ? [...this.#streams].find(
          (s) =>
            s.identityKey === identityKey &&
            s.share &&
            s.pauseWhenHidden === Boolean(pauseWhenHidden) &&
            s.gracePeriodMs === gracePeriodMs,
        )
      : null;

    if (stream) {
      // Cancel any pending grace-period teardown (e.g., React Strict Mode remount)
      if (stream.graceTimer) {
        clearTimeout(stream.graceTimer);
        stream.graceTimer = null;
      }
      stream.clients.add(client);
      if (stream.paused && this.#visible) {
        stream.paused = false;
        this.#attachSource(stream, true);
        return () => {
          if (stream.clients.delete(client) && !stream.clients.size) this.#stopStream(stream);
        };
      }
      this.#stats.duplicatesAvoided++;
      if (stream.ready) {
        safeInvoke(next, stream.latest);
      }
    } else {
      stream = {
        identityKey,
        label,
        share,
        policy,
        listen,
        pauseWhenHidden: Boolean(pauseWhenHidden),
        gracePeriodMs: Number.isSafeInteger(gracePeriodMs) ? gracePeriodMs : this.#defaultGracePeriodMs,
        graceTimer: null,
        clients: new Set([client]),
        startedAt: this.#now(),
        updates: 0,
        lastUpdateAt: null,
        ready: false,
        latest: undefined,
        paused: false,
        stop: null,
        onSnapshotEmit,
      };
      this.#streams.add(stream);
      if (!this.#visible && pauseWhenHidden) stream.paused = true;
      else this.#attachSource(stream, false);
    }

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      if (!stream.clients.delete(client)) return;
      if (stream.clients.size > 0) return;

      if (stream.gracePeriodMs > 0 && this.#streams.has(stream)) {
        stream.graceTimer = setTimeout(() => {
          stream.graceTimer = null;
          if (stream.clients.size === 0) {
            this.#stopStream(stream);
          }
        }, stream.gracePeriodMs);
        stream.graceTimer.unref?.();
      } else {
        this.#stopStream(stream);
      }
    };
  }

  /**
   * Optional visibility/background lifecycle hook (e.g. wired to document.visibilitychange).
   * Pauses only listeners explicitly configured with `pauseWhenHidden: true`.
   */
  setVisibility(visible) {
    const nextVisible = Boolean(visible);
    if (this.#visible === nextVisible) return;
    this.#visible = nextVisible;

    for (const stream of [...this.#streams]) {
      if (!stream.pauseWhenHidden) continue;
      if (!nextVisible && !stream.paused) {
        stream.source = null;
        stream.ready = false;
        stream.latest = undefined;
        stream.paused = true;
        const stopFn = stream.stop;
        stream.stop = null;
        safeInvoke(stopFn);
      } else if (nextVisible && stream.paused && stream.clients.size > 0) {
        stream.paused = false;
        this.#attachSource(stream, true);
      }
    }
  }

  /**
   * Tears down private/realtime listeners on auth logout or user switch.
   */
  handleSessionChange({ keepPublic = false } = {}) {
    for (const stream of [...this.#streams]) {
      if (keepPublic && stream.policy === 'public') continue;
      this.#stopStream(stream);
    }
  }

  /**
   * Records an external network reconnection event when observed by the host app.
   */
  recordReconnection() {
    this.#stats.reconnections++;
  }

  removeLabel(label) {
    for (const s of this.#streams) if (s.label === label) this.#stopStream(s);
  }
  closeAll() {
    for (const stream of [...this.#streams]) {
      this.#stopStream(stream);
    }
  }

  inspect() {
    const t = this.#now();
    const active = [...this.#streams].map((s) => ({
      label: sanitizeLabel(s.label),
      dataScope: s.policy === 'private' ? 'user-scoped' : s.policy,
      shared: s.share,
      subscribers: s.clients.size,
      updates: s.updates,
      lifetimeMs: Math.max(0, t - s.startedAt),
      paused: s.paused,
      gracePending: Boolean(s.graceTimer),
      lastUpdateAt: s.lastUpdateAt,
    }));
    return {
      activeListeners: this.#streams.size,
      activeSubscribers: this.activeSubscribers,
      stats: { ...this.#stats },
      streams: active,
    };
  }

  #attachSource(stream, isReconnect) {
    if (isReconnect) this.#stats.reconnections++;
    this.#stats.physicalRegistrations++;

    const source = (stream.source = Symbol());
    const emit = (snapshot) => {
      if (!this.#streams.has(stream) || stream.source !== source) return;
      this.#stats.updatesReceived++;
      stream.updates++;
      stream.lastUpdateAt = this.#now();
      stream.ready = true;
      stream.latest = snapshot;

      // Track docChanges if standard Firestore QuerySnapshot
      if (typeof snapshot?.docChanges === 'function') {
        try {
          for (const change of snapshot.docChanges()) {
            if (change.type === 'added') this.#stats.docsAdded++;
            else if (change.type === 'modified') this.#stats.docsModified++;
            else if (change.type === 'removed') this.#stats.docsRemoved++;
          }
        } catch {
          // ignore custom snapshots without standard docChanges
        }
      }

      stream.onSnapshotEmit?.(snapshot);

      for (const c of [...stream.clients]) {
        if (stream.clients.has(c)) safeInvoke(c.next, snapshot);
      }
    };

    const fail = (reason) => {
      if (!this.#streams.has(stream) || stream.source !== source) return;
      this.#stats.errors++;
      const clients = [...stream.clients];
      this.#stopStream(stream);
      for (const c of clients) safeInvoke(c.error ?? console.error, reason);
    };

    try {
      const stop = stream.listen(emit, fail);
      if (typeof stop !== 'function') {
        throw new TypeError('Listener must return an unsubscribe function');
      }
      if (this.#streams.has(stream) && stream.source === source) {
        stream.stop = stop;
      } else {
        stop();
      }
    } catch (reason) {
      this.#stopStream(stream);
      throw reason;
    }
  }

  #stopStream(stream) {
    if (!this.#streams.delete(stream)) return;
    if (stream.graceTimer) {
      clearTimeout(stream.graceTimer);
      stream.graceTimer = null;
    }
    stream.clients.clear();
    stream.latest = undefined;
    const stopFn = stream.stop;
    stream.stop = null;
    safeInvoke(stopFn);
  }
}
