/**
 * L2 Optional Persistent Cache (Browser localStorage / sessionStorage / custom Storage).
 *
 * Safety rules:
 * - Disabled by default for private data (enforced by policies.js).
 * - Never blindly serializes raw Firestore QuerySnapshot objects; callers supply
 *   explicit `serialize` / `deserialize` converters or plain DTOs.
 * - Automatic corruption recovery: invalid JSON, version mismatch, or malformed
 *   envelopes are removed cleanly without throwing.
 */
export class PersistentCache {
  #storage;
  #prefix;
  #version;
  #maxEntries;
  #maxBytes;
  #now;
  #stats = { hits: 0, misses: 0, sets: 0, corruptions: 0, invalidations: 0 };

  constructor({
    storage = null,
    prefix = 'readpilot:v1:',
    version = '1',
    maxEntries = 50,
    maxBytes = 4 * 1024 * 1024,
    now = Date.now,
  } = {}) {
    try {
      this.#storage = storage ?? globalThis.localStorage ?? null;
    } catch {
      this.#storage = null;
    }
    this.#prefix = String(prefix);
    this.#version = String(version);
    if (
      !this.#prefix ||
      !Number.isSafeInteger(maxEntries) ||
      maxEntries < 1 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1
    )
      throw RangeError('Invalid persistent cache limits');
    this.#maxBytes = maxBytes;
    this.#maxEntries = maxEntries;
    this.#now = now;
  }

  get available() {
    return Boolean(
      this.#storage &&
      typeof this.#storage.getItem === 'function' &&
      typeof this.#storage.setItem === 'function' &&
      typeof this.#storage.removeItem === 'function',
    );
  }

  get(key, { deserialize = null, expectedScopeKey = null } = {}) {
    if (!this.available) {
      this.#stats.misses++;
      return null;
    }
    const storageKey = this.#prefix + key;
    try {
      const raw = this.#storage.getItem(storageKey);
      if (!raw) {
        this.#stats.misses++;
        return null;
      }
      const envelope = JSON.parse(raw);
      if (
        !envelope ||
        typeof envelope !== 'object' ||
        envelope.version !== this.#version ||
        !Number.isSafeInteger(envelope.expiresAt) ||
        !Number.isSafeInteger(envelope.storedAt) ||
        envelope.storedAt > this.#now() ||
        envelope.policy !== 'public' ||
        !Array.isArray(envelope.tags) ||
        !envelope.tags.every((tag) => typeof tag === 'string') ||
        raw.length * 2 > this.#maxBytes ||
        !('payload' in envelope)
      ) {
        this.#recoverCorrupt(storageKey);
        return null;
      }
      if (expectedScopeKey && envelope.scopeKey !== expectedScopeKey) {
        this.#stats.misses++;
        return null;
      }
      if (envelope.expiresAt <= this.#now()) {
        this.#storage.removeItem(storageKey);
        this.#stats.misses++;
        return null;
      }
      const value = typeof deserialize === 'function' ? deserialize(envelope.payload) : envelope.payload;
      this.#stats.hits++;
      return { value, envelope };
    } catch {
      this.#recoverCorrupt(storageKey);
      return null;
    }
  }

  set(
    key,
    value,
    { ttlMs = 30000, serialize = null, scopeKey = null, policy = 'public', tags = [] } = {},
  ) {
    if (!this.available || !Number.isSafeInteger(ttlMs) || ttlMs <= 0) return false;
    // Refuse to serialize raw Firestore QuerySnapshot without an explicit serializer
    if (policy !== 'public' || typeof value?.exists === 'function' || isRawFirestoreSnapshot(value)) {
      return false;
    }

    const storageKey = this.#prefix + key;
    try {
      const payload = typeof serialize === 'function' ? serialize(value) : value;
      const envelope = {
        version: this.#version,
        storedAt: this.#now(),
        expiresAt: this.#now() + ttlMs,
        scopeKey,
        policy,
        tags: Array.isArray(tags) ? tags : [],
        payload,
      };
      const encoded = JSON.stringify(envelope);
      if ((encoded.length + storageKey.length) * 2 > this.#maxBytes) return false;
      this.#enforceLimit(storageKey, encoded);
      this.#storage.setItem(storageKey, encoded);
      this.#stats.sets++;
      return true;
    } catch {
      // Storage quota exceeded or non-serializable value — fail safely without breaking reads
      return false;
    }
  }

  invalidate(key) {
    if (!this.available) return;
    try {
      this.#advance();
      this.#storage.removeItem(this.#prefix + key);
      this.#stats.invalidations++;
    } catch {
      this.#storage = null;
    }
  }

  get revision() {
    try {
      return this.#storage?.getItem(this.#prefix + '!revision') ?? '';
    } catch {
      return null;
    }
  }
  #advance() {
    this.#storage.setItem(this.#prefix + '!revision', crypto.randomUUID());
  }
  invalidateByTag(tag) {
    if (!this.available) return;
    try {
      this.#advance();
      for (const key of this.#listOwnKeys()) {
        try {
          if (JSON.parse(this.#storage.getItem(key)).tags.includes(tag)) this.#storage.removeItem(key);
        } catch {
          this.#recoverCorrupt(key);
        }
      }
    } catch {
      this.#storage = null;
    }
  }
  clear() {
    if (!this.available) return;
    try {
      this.#advance();
      const keys = this.#listOwnKeys();
      for (const k of keys) this.#storage.removeItem(k);
    } catch {
      this.#storage = null;
    }
  }

  stats() {
    return { ...this.#stats, available: this.available };
  }

  #recoverCorrupt(storageKey) {
    this.#stats.corruptions++;
    this.#stats.misses++;
    try {
      this.#storage.removeItem(storageKey);
    } catch {
      /* ignore */
    }
  }

  #listOwnKeys() {
    const out = [];
    if (typeof this.#storage.length === 'number' && typeof this.#storage.key === 'function') {
      for (let i = 0; i < this.#storage.length; i++) {
        const k = this.#storage.key(i);
        if (k && k !== this.#prefix + '!revision' && k.startsWith(this.#prefix)) out.push(k);
      }
    }
    return out;
  }

  #enforceLimit(incomingKey, encoded) {
    let bytes = 2 * (incomingKey.length + encoded.length);
    const entries = [];
    for (const k of this.#listOwnKeys()) {
      if (k === incomingKey) continue;
      const raw = this.#storage.getItem(k);
      try {
        const size = 2 * (k.length + raw.length);
        entries.push({ k, size, t: JSON.parse(raw).storedAt });
        bytes += size;
      } catch {
        this.#recoverCorrupt(k);
      }
    }
    entries.sort((a, b) => b.t - a.t);
    while (entries.length && (entries.length >= this.#maxEntries || bytes > this.#maxBytes)) {
      const { k, size } = entries.pop();
      bytes -= size;
      this.#storage.removeItem(k);
    }
  }
}

function isRawFirestoreSnapshot(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    typeof value.docChanges === 'function' &&
    typeof value.forEach === 'function' &&
    Array.isArray(value.docs),
  );
}
