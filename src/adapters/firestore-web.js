/**
 * Firebase Modular Web SDK Adapters.
 *
 * Uses ONLY supported public Firebase APIs passed in by the host application.
 * Never monkey-patches Firebase internals or inspects private properties.
 */

/**
 * Adapts a Firestore Query or CollectionReference for ReadPilot.
 * Backwards-compatible with v0.3 `firestoreQuery(query, { getDocs, onSnapshot })`.
 */
export function firestoreQuery(
  query,
  { getDocs, onSnapshot, descriptor = null, queryEqual = null, snapshotOptions = null } = {},
) {
  if (!query || typeof getDocs !== 'function') {
    throw new TypeError('Expected a query and getDocs');
  }

  // Safely extract public path if this is a CollectionReference (public API: `.path`)
  const inferredDescriptor = descriptor ? { ...descriptor } : {};
  if (
    !inferredDescriptor.collectionPath &&
    typeof query.path === 'string' &&
    query.type === 'collection'
  ) {
    inferredDescriptor.collectionPath = query.path;
  }
  if (!inferredDescriptor.projectId && query.firestore?.app?.options?.projectId) {
    inferredDescriptor.projectId = query.firestore.app.options.projectId;
  }

  const adapter = {
    read: () => getDocs(query),
    queryObject: query,
    ...(queryEqual && { queryEqual }),
    ...(Object.keys(inferredDescriptor).length ? { descriptor: inferredDescriptor } : {}),
  };

  if (typeof onSnapshot === 'function') {
    adapter.listen = (next, error) =>
      snapshotOptions ? onSnapshot(query, snapshotOptions, next, error) : onSnapshot(query, next, error);
  }

  return adapter;
}

/**
 * Adapts a Firestore DocumentReference for single-document reads and watches.
 * Preserves the original DocumentSnapshot while exposing a non-invasive size helper.
 */
export function firestoreDoc(docRef, { getDoc, onSnapshot, descriptor = null, refEqual = null } = {}) {
  if (!docRef || typeof getDoc !== 'function') {
    throw new TypeError('Expected a document reference and getDoc');
  }

  const inferredDescriptor = descriptor ? { ...descriptor } : {};
  if (!inferredDescriptor.documentPath && typeof docRef.path === 'string') {
    inferredDescriptor.documentPath = docRef.path;
  }
  if (!inferredDescriptor.projectId && docRef.firestore?.app?.options?.projectId) {
    inferredDescriptor.projectId = docRef.firestore.app.options.projectId;
  }

  const adapter = {
    kind: 'document',
    read: () => getDoc(docRef),
    queryObject: docRef,
    ...(refEqual && { queryEqual: refEqual }),
    ...(Object.keys(inferredDescriptor).length ? { descriptor: inferredDescriptor } : {}),
  };

  if (typeof onSnapshot === 'function') {
    adapter.listen = (next, error) => onSnapshot(docRef, next, error);
  }

  return adapter;
}

/**
 * Adapts Firestore native aggregation queries (getCountFromServer / getAggregateFromServer).
 */
export function firestoreAggregate(
  query,
  { getCountFromServer, getAggregateFromServer, spec = null, descriptor = null } = {},
) {
  if (
    !query ||
    (spec ? typeof getAggregateFromServer !== 'function' : typeof getCountFromServer !== 'function')
  ) {
    throw new TypeError('Expected a query and getCountFromServer or getAggregateFromServer');
  }

  return {
    kind: 'aggregate',
    ...(descriptor && { descriptor }),
    read: async () => {
      const snap =
        spec && typeof getAggregateFromServer === 'function'
          ? await getAggregateFromServer(query, spec)
          : await getCountFromServer(query);
      return snap;
    },
  };
}
