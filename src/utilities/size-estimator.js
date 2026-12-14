/**
 * Lightweight, bounded memory size estimator (in approximate bytes).
 * Avoids JSON.stringify on large snapshots to protect the main thread.
 */
export function estimateBytes(value, maxNodes = 256) {
  let bytes = 0;
  let visitedNodes = 0;
  const seen = new WeakSet();

  function walk(item, depth) {
    if (visitedNodes >= maxNodes || depth > 5) return;
    visitedNodes++;

    if (item === null || item === undefined) {
      bytes += 8;
      return;
    }
    const t = typeof item;
    if (t === 'boolean') {
      bytes += 4;
      return;
    }
    if (t === 'number') {
      bytes += 8;
      return;
    }
    if (t === 'string') {
      bytes += 40 + item.length * 2;
      return;
    }
    if (t === 'symbol' || t === 'bigint') {
      bytes += 16;
      return;
    }
    if (t !== 'object') {
      bytes += 16;
      return;
    }

    if (seen.has(item)) return;
    seen.add(item);

    // Fast path for Firestore-like QuerySnapshot objects
    if (Array.isArray(item.docs) && Number.isSafeInteger(item.size)) {
      const sampleCount = Math.min(item.docs.length, 5);
      if (sampleCount === 0) {
        bytes += 128;
        return;
      }
      const before = bytes;
      for (let i = 0; i < sampleCount; i++) {
        const doc = item.docs[i];
        const data = typeof doc?.data === 'function' ? doc.data() : doc;
        walk(data, depth + 1);
      }
      const avgDocBytes = Math.max(64, Math.ceil((bytes - before) / sampleCount));
      bytes = before + avgDocBytes * item.size + 128;
      return;
    }

    // Fast path for DocumentSnapshot-like objects
    if (typeof item.data === 'function' && typeof item.exists === 'function') {
      bytes += 128;
      if (item.exists()) walk(item.data(), depth + 1);
      return;
    }

    if (item instanceof Date) {
      bytes += 48;
      return;
    }
    if (ArrayBuffer.isView(item)) {
      bytes += item.byteLength + 32;
      return;
    }

    if (Array.isArray(item)) {
      bytes += 64;
      const limit = Math.min(item.length, 20);
      for (let i = 0; i < limit; i++) walk(item[i], depth + 1);
      if (item.length > limit) {
        bytes += (item.length - limit) * 32;
      }
      return;
    }

    bytes += 64;
    const keys = Object.keys(item);
    const limit = Math.min(keys.length, 32);
    for (let i = 0; i < limit; i++) {
      const k = keys[i];
      bytes += 40 + k.length * 2;
      walk(item[k], depth + 1);
    }
    if (keys.length > limit) {
      bytes += (keys.length - limit) * 48;
    }
  }

  walk(value, 0);
  return Math.max(64, bytes);
}
