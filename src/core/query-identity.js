import { stableHash, sanitizeLabel } from '../utilities/redaction.js';

/**
 * Serializes Firestore-compatible values deterministically without
 * inspecting Firebase private implementation fields.
 *
 * Returns { ok: true, encoded } or { ok: false, reason } when safe
 * equivalence cannot be established.
 */
const refs = new WeakMap();
export function canonicalizeValue(value, depth = 0) {
  if (depth > 12) return { ok: false, reason: 'max-depth-exceeded' };
  if (value === null) return { ok: true, encoded: 'null' };
  if (value === undefined) return { ok: true, encoded: 'undefined' };

  const type = typeof value;
  if (type === 'boolean') return { ok: true, encoded: `b:${value}` };
  if (type === 'string') return { ok: true, encoded: `s:${JSON.stringify(value)}` };
  if (type === 'number') {
    if (Number.isNaN(value)) return { ok: true, encoded: 'n:NaN' };
    if (Object.is(value, -0)) return { ok: true, encoded: 'n:-0' };
    if (!Number.isFinite(value)) return { ok: true, encoded: `n:${value > 0 ? 'Inf' : '-Inf'}` };
    return { ok: true, encoded: `n:${value}` };
  }
  if (type === 'bigint') return { ok: true, encoded: `bi:${value.toString()}` };
  if (type === 'function' || type === 'symbol') {
    return { ok: false, reason: `unsupported-type:${type}` };
  }

  // Date
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) return { ok: false, reason: 'invalid-date' };
    return { ok: true, encoded: 'date:' + ms };
  }

  // Firestore Timestamp (public API: seconds, nanoseconds, toMillis)
  if (
    typeof value.seconds === 'number' &&
    typeof value.nanoseconds === 'number' &&
    typeof value.toMillis === 'function'
  ) {
    return { ok: true, encoded: `ts:${value.seconds}.${value.nanoseconds}` };
  }

  // Firestore GeoPoint (public API: latitude, longitude)
  if (
    typeof value.latitude === 'number' &&
    typeof value.longitude === 'number' &&
    typeof value.isEqual === 'function'
  ) {
    return { ok: true, encoded: `geo:${value.latitude},${value.longitude}` };
  }

  // Firestore DocumentReference (public API: path, type === 'document')
  if (value.type === 'document' && typeof value.path === 'string') {
    const proj = value.firestore?.app?.options?.projectId ?? '';
    if (!refs.has(value)) refs.set(value, crypto.randomUUID());
    return { ok: true, encoded: JSON.stringify(['ref', proj, value.path, refs.get(value)]) };
  }

  // Firestore Bytes (public API: toBase64)
  if (typeof value.toBase64 === 'function') {
    return { ok: true, encoded: 'bytes:' + JSON.stringify(value.toBase64()) };
  }

  // Uint8Array / Buffer
  if (value instanceof Uint8Array) {
    return { ok: true, encoded: `u8:${Array.from(value).join(',')}` };
  }

  // Arrays
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (!array && proto !== Object.prototype && proto !== null)
    return { ok: false, reason: 'unsupported-object' };
  const keys = Object.keys(value);
  if (
    keys.length > 1024 ||
    Reflect.ownKeys(value).length !== keys.length + Number(array) ||
    (array && keys.length !== value.length)
  )
    return { ok: false, reason: 'unsupported-keys' };
  if (!array) keys.sort();
  const entries = [];
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!('value' in d)) return { ok: false, reason: 'accessor' };
    const part = canonicalizeValue(d.value, depth + 1);
    if (!part.ok) return part;
    entries.push(JSON.stringify(key) + ':' + part.encoded);
  }
  return {
    ok: true,
    encoded: (array ? 'array' : proto ? 'map' : 'dict') + '{' + entries.join(',') + '}',
  };
}
export function buildQueryIdentity({
  label,
  descriptor = null,
  params,
  scope = null,
  policy = 'private',
  queryObject = null,
  queryEqualFn = null,
} = {}) {
  const safeLabel = sanitizeLabel(label);
  const bypass = (reason) => ({ cacheable: false, key: null, safeLabel, reason });
  if (descriptor?.converter && !descriptor.converterId) return bypass('unidentified-converter');
  if (scope?.strict && policy !== 'public' && !scope.scopeKey) return bypass('missing-auth-scope');
  try {
    const desc = descriptor ? { ...descriptor } : null;
    if (desc?.converterId) delete desc.converter;
    const result = canonicalizeValue([
      label,
      policy,
      scope?.projectId,
      scope?.databaseId,
      scope?.tenantId,
      policy === 'public' ? null : scope?.scopeKey,
      desc,
      params,
    ]);
    if (!result.ok || result.encoded.length > 16384) return bypass(result.reason ?? 'too-large');
    // Only exact canonical equality authorizes reuse. Never put key in reports.
    return {
      cacheable: true,
      key: result.encoded,
      hash: stableHash(result.encoded),
      safeLabel,
      queryObject,
      queryEqualFn,
      reason: null,
    };
  } catch {
    return bypass('unsupported-value');
  }
}

/**
 * Verifies query equality using Firebase's official public `queryEqual` or
 * `refEqual` function when both queries provide it.
 */
export function verifyQueryEquality(a, b, queryEqualFn) {
  if (!a || !b) return false;
  if (typeof queryEqualFn === 'function') {
    try {
      return Boolean(queryEqualFn(a, b));
    } catch {
      return false;
    }
  }
  return a === b;
}
