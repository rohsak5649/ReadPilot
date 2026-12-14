/**
 * Targeted Delta Update & Dependency Invalidation Engine.
 *
 * When a single document changes in a collection (create, modify, delete,
 * status change, category change, batch), ReadPilot attempts a provably safe
 * targeted update on cached query representations.
 *
 * When accurate local reconstruction cannot be proven (e.g., `limit` boundary
 * eviction where the next document in Firestore is unknown, `limitToLast`,
 * pagination cursors, or complex/unknown query filters), ReadPilot safely
 * invalidates ONLY the affected query — never unrelated collections.
 */

const SUPPORTED_OPS = new Set([
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  'in',
  'not-in',
  'array-contains',
  'array-contains-any',
]);

export function getFieldValue(doc, fieldPath) {
  if (!doc || typeof doc !== 'object') return undefined;
  const parts = String(fieldPath).split('.');
  let cur = doc;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

export function matchesWhere(doc, whereClauses = []) {
  for (const clause of whereClauses) {
    if (!SUPPORTED_OPS.has(clause.op)) return null; // unknown operator -> unsafe
    const actual = getFieldValue(doc, clause.field);
    const expected = clause.value;
    switch (clause.op) {
      case '==':
        if (actual !== expected) return false;
        break;
      case '!=':
        if (actual === expected) return false;
        break;
      case '<':
        if (!(actual < expected)) return false;
        break;
      case '<=':
        if (!(actual <= expected)) return false;
        break;
      case '>':
        if (!(actual > expected)) return false;
        break;
      case '>=':
        if (!(actual >= expected)) return false;
        break;
      case 'in':
        if (!Array.isArray(expected) || !expected.includes(actual)) return false;
        break;
      case 'not-in':
        if (!Array.isArray(expected) || expected.includes(actual)) return false;
        break;
      case 'array-contains':
        if (!Array.isArray(actual) || !actual.includes(expected)) return false;
        break;
      case 'array-contains-any':
        if (
          !Array.isArray(actual) ||
          !Array.isArray(expected) ||
          !expected.some((v) => actual.includes(v))
        )
          return false;
        break;
      default:
        return null;
    }
  }
  return true;
}

function compareValues(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : 1;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  return String(a).localeCompare(String(b));
}

function sortDocs(docs, orderBy = []) {
  return [...docs].sort((a, b) => {
    for (const clause of orderBy) {
      const field = typeof clause === 'string' ? clause : clause.field;
      const dir = typeof clause === 'object' && clause.direction === 'desc' ? -1 : 1;
      const cmp = compareValues(getFieldValue(a.data, field), getFieldValue(b.data, field));
      if (cmp !== 0) return cmp * dir;
    }
    const direction = orderBy.at(-1)?.direction === 'desc' ? -1 : 1;
    return (a.id === b.id ? 0 : a.id < b.id ? -1 : 1) * direction;
  });
}

/**
 * Attempts to apply a document mutation to a cached query snapshot.
 *
 * Supported snapshot representation:
 *   snapshot.docs where each doc has { id, data() } (standard Firestore QuerySnapshot shape)
 *
 * Returns:
 *   { action: 'patched', snapshot, changed: boolean }
 *   or { action: 'invalidate', reason: string }
 */
export function tryPatchQuerySnapshot(snapshot, descriptor, mutation) {
  if (!snapshot || !Array.isArray(snapshot.docs)) {
    return { action: 'invalidate', reason: 'non-patchable-snapshot' };
  }
  if (!descriptor) {
    return { action: 'invalidate', reason: 'missing-descriptor' };
  }
  // Cursor-based or limitToLast queries cannot be safely reconstructed locally
  if (
    descriptor.limitToLast !== undefined ||
    descriptor.startAt !== undefined ||
    descriptor.startAfter !== undefined ||
    descriptor.endAt !== undefined ||
    descriptor.endBefore !== undefined
  ) {
    return { action: 'invalidate', reason: 'cursor-or-limitToLast-boundary' };
  }

  if (
    mutation.unsafe ||
    descriptor.limit !== undefined ||
    descriptor.collectionGroup ||
    descriptor.converter ||
    descriptor.or ||
    descriptor.and ||
    snapshot.query ||
    typeof snapshot.metadata?.isEqual === 'function' ||
    !['create', 'set', 'delete', 'update'].includes(mutation.type) ||
    (descriptor.where ?? []).some((x) => x.op !== '==' || typeof x.value === 'object') ||
    Object.entries(mutation.data ?? {}).some(
      ([k, v]) => k.includes('.') || typeof v === 'object' || typeof v === 'function',
    )
  ) {
    return { action: 'invalidate', reason: 'unproven-write' };
  }
  const where = descriptor.where ?? [];
  const orderBy = descriptor.orderBy ?? [];
  const limit = descriptor.limit;

  const existing = snapshot.docs.map((d) => ({
    id: d.id,
    data: typeof d.data === 'function' ? d.data() : d,
    raw: d,
  }));

  const idx = existing.findIndex((item) => item.id === mutation.id);
  const wasPresent = idx !== -1;
  if (
    existing.some((item) =>
      orderBy.some((c) => typeof getFieldValue(item.data, c.field ?? c) !== 'number'),
    ) ||
    where.some((c) => c.field.includes('.')) ||
    !orderBy.length ||
    orderBy.some((c) => (c.field ?? c).includes('.'))
  ) {
    return { action: 'invalidate', reason: 'unsupported-ordering' };
  }

  if (mutation.type === 'update' && !wasPresent)
    return { action: 'invalidate', reason: 'partial-nonmember' };
  if (mutation.type === 'delete') {
    if (!wasPresent) {
      return { action: 'patched', snapshot, changed: false };
    }
    // If query had a limit and was full, removing an item means another doc in Firestore
    // might now slide into the window — safely invalidate instead of showing N-1 items.
    if (Number.isSafeInteger(limit) && existing.length >= limit) {
      return { action: 'invalidate', reason: 'limit-underflow-after-delete' };
    }
    const nextList = existing.filter((item) => item.id !== mutation.id);
    return { action: 'patched', snapshot: rebuildSnapshot(snapshot, nextList), changed: true };
  }

  // Create or modify
  const nextData =
    mutation.type === 'update' && wasPresent
      ? { ...existing[idx].data, ...mutation.data }
      : (mutation.data ?? {});

  if (orderBy.some((c) => !Number.isFinite(getFieldValue(nextData, c.field ?? c))))
    return { action: 'invalidate', reason: 'missing-order-field' };
  const matches = matchesWhere(nextData, where);
  if (matches === null) {
    return { action: 'invalidate', reason: 'unsupported-filter-operator' };
  }

  if (!matches) {
    if (!wasPresent) {
      return { action: 'patched', snapshot, changed: false };
    }
    // Document left query membership (e.g. active -> inactive or category changed)
    if (Number.isSafeInteger(limit) && existing.length >= limit) {
      return { action: 'invalidate', reason: 'limit-underflow-after-membership-exit' };
    }
    const nextList = existing.filter((item) => item.id !== mutation.id);
    return { action: 'patched', snapshot: rebuildSnapshot(snapshot, nextList), changed: true };
  }

  // Document matches query
  const wrappedDoc = {
    id: mutation.id,
    data: nextData,
    raw: createPatchedDoc(mutation.id, nextData, wasPresent ? existing[idx].raw : null),
  };

  let nextList;
  if (wasPresent) {
    nextList = existing.slice();
    nextList[idx] = wrappedDoc;
  } else {
    nextList = [...existing, wrappedDoc];
  }

  nextList = sortDocs(nextList, orderBy);

  if (Number.isSafeInteger(limit) && nextList.length > limit) {
    // If a modified doc was pushed past the limit or a new doc entered a full limited list,
    // check if we can safely slice or if we need to invalidate.
    if (wasPresent && !nextList.slice(0, limit).some((item) => item.id === mutation.id)) {
      return { action: 'invalidate', reason: 'limit-boundary-eviction' };
    }
    nextList = nextList.slice(0, limit);
  }

  return { action: 'patched', snapshot: rebuildSnapshot(snapshot, nextList), changed: true };
}

function createPatchedDoc(id, data, previousDoc) {
  const frozenData = { ...data };
  return {
    id,
    exists: () => true,
    data: () => ({ ...frozenData }),
    get: (field) => getFieldValue(frozenData, field),
    ref: previousDoc?.ref ?? { id, path: id },
    metadata: previousDoc?.metadata ?? { fromCache: true, hasPendingWrites: false },
  };
}

function rebuildSnapshot(original, items) {
  const docs = items.map((item) => item.raw);
  return {
    ...original,
    docs,
    size: docs.length,
    empty: docs.length === 0,
    forEach: (cb) => docs.forEach(cb),
    docChanges: () => [],
    metadata: {
      ...(original.metadata ?? {}),
      fromCache: true,
      patchedByReadPilot: true,
    },
  };
}

/**
 * Coordinates dependency-based invalidation, targeted patching, and
 * optimistic updates with automatic rollback.
 */
export class InvalidationEngine {
  #revisions = new Map();

  getRevision(collectionPath) {
    return this.#revisions.get(collectionPath) ?? 0;
  }

  bumpRevision(collectionPath) {
    const next = (this.#revisions.get(collectionPath) ?? 0) + 1;
    if (this.#revisions.size >= 1024 && !this.#revisions.has(collectionPath))
      this.#revisions.delete(this.#revisions.keys().next().value);
    this.#revisions.set(collectionPath, next);
    return next;
  }

  /**
   * Applies one or more mutations across all cached entries in `memoryCache`
   * that depend on the mutated collection(s).
   *
   * Returns a summary: { patchedKeys, invalidatedKeys, rollback }
   */
  applyMutations(mutations, { memoryCache, singleFlight, queryRegistry, onInvalidated }) {
    const list = Array.isArray(mutations) ? mutations : [mutations];
    const patchedKeys = [];
    const invalidatedKeys = [];
    const backups = new Map();
    const published = new Map();

    for (const m of list) {
      if (!m || !m.collection) continue;
      this.bumpRevision(m.collection);

      for (const cacheKey of memoryCache.keys()) {
        const entry = memoryCache.peek(cacheKey);
        if (!entry) continue;

        const reg = queryRegistry.get(entry.label);
        const desc = reg?.descriptor;
        const matchesCollection =
          desc?.collectionPath === m.collection ||
          desc?.collectionGroup === m.collection ||
          (desc?.documentPath && m.id && desc.documentPath === `${m.collection}/${m.id}`) ||
          entry.tags.includes(m.collection) ||
          entry.tags.includes(`collection:${m.collection}`);

        if (!matchesCollection) continue;

        // Single-document cache entry
        if (desc?.documentPath || reg?.queryObject || m.unsafe) {
          singleFlight.invalidate(cacheKey);
          memoryCache.invalidate(cacheKey);
          invalidatedKeys.push({ key: cacheKey, reason: 'authoritative-refetch' });
          onInvalidated?.(cacheKey, entry.label, 'authoritative-refetch');
          continue;
        }
        const patchResult = tryPatchQuerySnapshot(entry.value, desc, m);
        if (patchResult.action === 'patched') {
          if (patchResult.changed) {
            if (!backups.has(cacheKey)) backups.set(cacheKey, entry.value);
            if (!memoryCache.patch(cacheKey, patchResult.snapshot, patchResult.snapshot.size)) continue;
            published.set(cacheKey, patchResult.snapshot);
            patchedKeys.push(cacheKey);
          }
        } else {
          singleFlight.invalidate(cacheKey);
          memoryCache.invalidate(cacheKey);
          invalidatedKeys.push({ key: cacheKey, reason: patchResult.reason });
          onInvalidated?.(cacheKey, entry.label, patchResult.reason);
        }
      }
    }

    const rollback = () => {
      for (const [cacheKey, previousValue] of backups) {
        if (memoryCache.peek(cacheKey)?.value === published.get(cacheKey))
          memoryCache.patch(cacheKey, previousValue);
      }
    };

    return { patchedKeys, invalidatedKeys, rollback };
  }
}
