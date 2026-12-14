const count = (n) => Number.isSafeInteger(n) && n >= 0;
const label = (s) => typeof s === 'string' && s.length > 0 && s.length <= 180;
const rows = (v, check) =>
  Array.isArray(v) && v.length <= 500 && v.every((row) => row && typeof row === 'object' && check(row));
const counts = (r, keys) => keys.split(' ').every((k) => count(r[k]));
const metric = (row) =>
  counts(row, 'requests calls documents reused overlaps') &&
  [
    'l1Hits',
    'l2Hits',
    'l3Hits',
    'sdkCached',
    'failures',
    'emptyQueries',
    'budget',
    'invalidations',
  ].every((k) => row[k] == null || count(row[k]));
const numeric = (o) =>
  !o ||
  (typeof o === 'object' && Object.values(o).every((n) => n === null || (Number.isFinite(n) && n >= 0)));
export function validateReportPayload(r) {
  try {
    return !!(
      r?.schema === 'readpilot/1' &&
      label(r.project) &&
      r.project.trim() &&
      ['analyze', 'shadow', 'recommend', 'optimize'].includes(r.mode) &&
      Number.isFinite(Date.parse(r.generatedAt)) &&
      counts(r, 'listeners subscribers') &&
      rows(r.features, (f) => label(f.feature) && metric(f) && numeric(f.latency)) &&
      rows(
        r.queries ?? [],
        (q) =>
          label(q.query) &&
          metric(q) &&
          numeric(q.latency) &&
          Array.isArray(q.features) &&
          q.features.every(label),
      ) &&
      rows(r.recommendations ?? [], () => true) &&
      rows(
        r.budgets?.limits ?? [],
        (v) =>
          label(v.name) &&
          ['session', 'query', 'feature'].includes(v.scope) &&
          counts(v, 'documents budget'),
      ) &&
      rows(
        r.shadow?.policies ?? [],
        (v) =>
          (count(v.windowMs) || v.windowMs === 'session') &&
          counts(v, 'estimatedReuse estimatedDocuments estimatedRefreshes'),
      ) &&
      (!r.totals ||
        Object.entries(r.totals).every(([key, v]) =>
          key === 'latency' ? numeric(v) : Number.isFinite(v) && v >= 0,
        )) &&
      (!r.cache ||
        (counts(r.cache, 'entries maxEntries bytes maxBytes') &&
          numeric(r.cache.stats) &&
          rows(
            r.cache.items,
            (i) =>
              label(i.label) &&
              counts(i, 'hits bytes ageMs ttlMs') &&
              (i.docCount == null || count(i.docCount)) &&
              Array.isArray(i.tags ?? []),
          ))) &&
      (!r.listenerDetails ||
        (numeric(r.listenerDetails.stats) &&
          rows(
            r.listenerDetails.streams,
            (s) => label(s.label) && counts(s, 'subscribers updates lifetimeMs'),
          )))
    );
  } catch {
    return false;
  }
}

// Wire allowlist. No query parameters, document paths, free text, session
// information, application labels or arbitrary nested properties.
const fields =
  'committedMutations applicationRequests requests calls documents reused overlaps potential failures unmeasured sdkCached l1Hits l2Hits l3Hits sharedPending emptyQueries invalidations targetedPatches loaderExecutions sdkCacheResponses documentsReturned documentsReused cacheHits cacheHitRatio aborted timeouts serverConfirmed documentMisses backgroundRefreshes'.split(
    ' ',
  );
function numbers(row) {
  const copy = {};
  for (const key of fields) if (Number.isFinite(row?.[key])) copy[key] = row[key];
  if (row?.latency)
    copy.latency = Object.fromEntries(
      ['avgMs', 'p50Ms', 'p95Ms', 'p99Ms', 'samples']
        .filter((k) => Number.isFinite(row.latency[k]))
        .map((k) => [k, row.latency[k]]),
    );
  return copy;
}
export function wireReport(r) {
  if (!validateReportPayload(r)) throw TypeError('Invalid report');
  return {
    schema: r.schema,
    mode: r.mode,
    project: 'Local SDK',
    generatedAt: new Date(r.generatedAt).toISOString(),
    features: r.features.map((f, i) => ({
      ...numbers(f),
      feature: 'Feature ' + (i + 1),
      budget: f.budget ?? null,
    })),
    queries: (r.queries ?? []).map((q, i) => ({
      ...numbers(q),
      query: 'Query ' + (i + 1),
      features: [],
    })),
    listeners: r.listeners,
    subscribers: r.subscribers,
    totals: numbers(r.totals),
  };
}
