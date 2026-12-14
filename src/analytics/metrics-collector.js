import { sanitizeLabel } from '../utilities/redaction.js';

const MAX_LATENCY_SAMPLES = 256;
const MAX_TIMESTAMPS = 64;
const MAX_TRACKED_KEYS = 500;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeLatency(samples) {
  if (!samples.length) return { avgMs: null, p50Ms: null, p95Ms: null, p99Ms: null, samples: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    avgMs: Number((sum / sorted.length).toFixed(2)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    samples: sorted.length,
  };
}

function pushBounded(arr, value, max) {
  if (arr.length >= max) arr.shift();
  arr.push(value);
}

/**
 * Calculates net reduction percentage honestly, handling zero baselines
 * and negative savings (overhead) without distortion.
 */
export function calculateNetReduction(baselineReads, optimizedReads) {
  if (!Number.isFinite(baselineReads) || !Number.isFinite(optimizedReads)) return 0;
  if (baselineReads <= 0) return optimizedReads > 0 ? -100 : 0;
  return Number((((baselineReads - optimizedReads) / baselineReads) * 100).toFixed(2));
}

/**
 * Bounded-memory analytics collector tracking feature-level and query-level
 * SDK activity separately from estimated avoided retrievals and verified usage.
 */
export class MetricsCollector {
  get documents() {
    return this.#totals.documentsReturned;
  }
  recordWrite(n) {
    this.#totals.committedMutations += n;
  }
  recordFallback(feature, query) {
    this.#totals.loaderExecutions++;
    this.#totals.staleFallbacks++;
    this.ensureFeature(feature, this.#budgets?.getFeatureBudget(feature)).calls++;
    this.ensureQuery(query).calls++;
  }
  #features = new Map();
  #queries = new Map();
  #allLatencies = [];
  #totals = {
    committedMutations: 0,
    applicationRequests: 0,
    serverConfirmed: 0,
    documentMisses: 0,
    aborted: 0,
    timeouts: 0,
    backgroundRefreshes: 0,
    staleFallbacks: 0,
    requests: 0,
    loaderExecutions: 0,
    l1Hits: 0,
    l2Hits: 0,
    l3Hits: 0,
    sdkCacheResponses: 0,
    sharedPending: 0,
    documentsReturned: 0,
    documentsReused: 0,
    emptyQueries: 0,
    unmeasured: 0,
    failures: 0,
    invalidations: 0,
    targetedPatches: 0,
    bypasses: 0,
  };
  #now;

  #budgets;
  constructor({ now = Date.now, budgets } = {}) {
    this.#now = now;
    this.#budgets = budgets;
  }

  ensureFeature(featureName, budget = null) {
    const safe = sanitizeLabel(featureName);
    if (!this.#features.has(safe)) {
      if (this.#features.size >= MAX_TRACKED_KEYS) {
        const oldest = [...this.#features].find(([, v]) => v.budget === null)?.[0];
        this.#features.delete(oldest);
      }
      this.#features.set(safe, {
        feature: safe,
        requests: 0,
        calls: 0,
        documents: 0,
        reused: 0,
        overlaps: 0,
        potential: 0,
        failures: 0,
        unmeasured: 0,
        sdkCached: 0,
        l1Hits: 0,
        l2Hits: 0,
        l3Hits: 0,
        sharedPending: 0,
        emptyQueries: 0,
        budget: budget ?? null,
        latencies: [],
      });
    }
    return this.#features.get(safe);
  }

  ensureQuery(queryLabel, meta = {}) {
    const safe = sanitizeLabel(queryLabel);
    if (!this.#queries.has(safe)) {
      if (this.#queries.size >= MAX_TRACKED_KEYS) {
        const oldest = [...this.#queries.keys()].find((k) => this.#budgets?.getQueryBudget(k) == null);
        this.#queries.delete(oldest);
      }
      this.#queries.set(safe, {
        query: safe,
        features: new Set(),
        policy: meta.policy ?? 'private',
        hasWhere: Boolean(meta.descriptor?.where?.length),
        hasLimit: Boolean(meta.descriptor?.limit || meta.descriptor?.limitToLast),

        requests: 0,
        calls: 0,
        documents: 0,
        maxDocSize: 0,
        reused: 0,
        overlaps: 0,
        potential: 0,
        l1Hits: 0,
        l2Hits: 0,
        l3Hits: 0,
        sdkCached: 0,
        sharedPending: 0,
        emptyQueries: 0,
        invalidations: 0,
        targetedPatches: 0,
        failures: 0,
        unmeasured: 0,
        bypasses: 0,
        latencies: [],
        callTimestamps: [],
      });
    }
    return this.#queries.get(safe);
  }

  recordInvalidation(queryLabel) {
    this.#totals.invalidations++;
    const q = this.#queries.get(sanitizeLabel(queryLabel));
    if (q) q.invalidations++;
  }

  recordTargetedPatch(queryLabel) {
    this.#totals.targetedPatches++;
    const q = this.#queries.get(sanitizeLabel(queryLabel));
    if (q) q.targetedPatches++;
  }

  recordOutcome({
    feature,
    query,
    featureBudget = null,
    meta = {},
    source, // 'loader' | 'l1' | 'l2' | 'l3' | 'shared'
    overlap = false,
    mode = 'analyze',
    docCount = null,
    fromSdkCache = false,
    durationMs = 0,
    confirmed = false,
    background = false,
    errorName = null,
    failed = false,
    bypassed = false,
  }) {
    const fRow = this.ensureFeature(feature, featureBudget);
    const qRow = this.ensureQuery(query, meta);
    if (background) this.#totals.backgroundRefreshes++;
    else this.#totals.applicationRequests++;
    if (errorName === 'AbortError') this.#totals.aborted++;
    if (errorName === 'TimeoutError') this.#totals.timeouts++;
    if (confirmed && source === 'loader') this.#totals.serverConfirmed++;
    if (qRow.features.size < 64) qRow.features.add(fRow.feature);

    if (qRow.firstIdentity === undefined) qRow.firstIdentity = meta.identity;
    else if (qRow.firstIdentity !== meta.identity) qRow.multipleIdentities = true;
    this.#totals.requests++;
    fRow.requests++;
    qRow.requests++;
    if (bypassed) {
      this.#totals.bypasses++;
      qRow.bypasses++;
    }
    if (overlap) {
      fRow.overlaps++;
      qRow.overlaps++;
    }

    pushBounded(this.#allLatencies, durationMs, MAX_LATENCY_SAMPLES);
    pushBounded(fRow.latencies, durationMs, MAX_LATENCY_SAMPLES);
    pushBounded(qRow.latencies, durationMs, MAX_LATENCY_SAMPLES);
    pushBounded(qRow.callTimestamps, this.#now(), MAX_TIMESTAMPS);

    if (failed) {
      if (source === 'shared') {
        this.#totals.sharedPending++;
        qRow.sharedPending++;
        fRow.sharedPending++;
      }
      this.#totals.failures++;
      fRow.failures++;
      qRow.failures++;
      if (source === 'loader') {
        this.#totals.loaderExecutions++;
        fRow.calls++;
        qRow.calls++;
      }
      return { fRow, qRow, previousFeatureDocs: fRow.documents };
    }

    const previousFeatureDocs = fRow.documents;
    const measured = Number.isSafeInteger(docCount) && docCount >= 0;

    if (source === 'loader') {
      this.#totals.loaderExecutions++;
      fRow.calls++;
      qRow.calls++;
      if (!measured) {
        this.#totals.unmeasured++;
        fRow.unmeasured++;
        qRow.unmeasured++;
      } else {
        this.#totals.documentsReturned += docCount;
        fRow.documents += docCount;
        qRow.documents += docCount;
        if (docCount > qRow.maxDocSize) qRow.maxDocSize = docCount;
        if (docCount === 0 && meta.kind === 'document') this.#totals.documentMisses++;
        else if (docCount === 0) {
          this.#totals.emptyQueries++;
          fRow.emptyQueries++;
          qRow.emptyQueries++;
        }
        if (fromSdkCache) {
          this.#totals.sdkCacheResponses++;
          fRow.sdkCached++;
          qRow.sdkCached++;
        } else if (overlap && mode === 'recommend') {
          fRow.potential += docCount;
          qRow.potential += docCount;
        }
      }
    } else {
      // Cache hit or shared pending request
      if (source === 'l1') {
        this.#totals.l1Hits++;
        fRow.l1Hits++;
        qRow.l1Hits++;
      } else if (source === 'l2') {
        this.#totals.l2Hits++;
        fRow.l2Hits++;
        qRow.l2Hits++;
      } else if (source === 'l3') {
        this.#totals.l3Hits++;
        fRow.l3Hits++;
        qRow.l3Hits++;
      } else if (source === 'shared') {
        this.#totals.sharedPending++;
        fRow.sharedPending++;
        qRow.sharedPending++;
      }

      if (!measured) {
        this.#totals.unmeasured++;
        fRow.unmeasured++;
        qRow.unmeasured++;
      } else {
        this.#totals.documentsReused += docCount;
        fRow.reused += docCount;
        qRow.reused += docCount;
      }
    }

    return { fRow, qRow, previousFeatureDocs };
  }

  snapshot() {
    const totalCacheHits = this.#totals.l1Hits + this.#totals.l2Hits + this.#totals.l3Hits;
    const totalAvoidedOps = totalCacheHits + this.#totals.sharedPending;
    const estimatedBaselineDocs = this.#totals.documentsReturned + this.#totals.documentsReused;
    const estimatedDocReductionPct = calculateNetReduction(
      estimatedBaselineDocs,
      this.#totals.documentsReturned,
    );

    const features = [...this.#features.values()].map((f) => ({
      feature: f.feature,
      requests: f.requests,
      calls: f.calls,
      documents: f.documents,
      reused: f.reused,
      overlaps: f.overlaps,
      potential: f.potential,
      failures: f.failures,
      unmeasured: f.unmeasured,
      sdkCached: f.sdkCached,
      l1Hits: f.l1Hits,
      l2Hits: f.l2Hits,
      l3Hits: f.l3Hits,
      sharedPending: f.sharedPending,
      emptyQueries: f.emptyQueries,
      budget: f.budget,
      latency: summarizeLatency(f.latencies),
      recommendation: f.potential
        ? 'Review concurrent calls for identical permissions and freshness before sharing.'
        : '',
    }));

    const queries = [...this.#queries.values()].map((q) => ({
      query: q.query,
      features: [...q.features],
      dataScope: q.policy === 'private' ? 'user-scoped' : q.policy,
      multipleIdentities: !!q.multipleIdentities,
      hasWhere: q.hasWhere,
      hasLimit: q.hasLimit,
      collectionPath: null,
      requests: q.requests,
      calls: q.calls,
      documents: q.documents,
      maxDocSize: q.maxDocSize,
      reused: q.reused,
      overlaps: q.overlaps,
      potential: q.potential,
      l1Hits: q.l1Hits,
      l2Hits: q.l2Hits,
      l3Hits: q.l3Hits,
      sdkCached: q.sdkCached,
      sharedPending: q.sharedPending,
      emptyQueries: q.emptyQueries,
      invalidations: q.invalidations,
      targetedPatches: q.targetedPatches,
      failures: q.failures,
      unmeasured: q.unmeasured,
      bypasses: q.bypasses,
      latency: summarizeLatency(q.latencies),
      callTimestamps: [...q.callTimestamps],
    }));

    return {
      totals: {
        ...this.#totals,
        cacheHits: totalCacheHits,
        avoidedLoaderOps: totalAvoidedOps,
        cacheHitRatio:
          this.#totals.requests > 0
            ? Number(((totalCacheHits / this.#totals.requests) * 100).toFixed(2))
            : 0,
        latency: summarizeLatency(this.#allLatencies),
      },
      savings: {
        source: 'measured-sdk-estimate',
        estimatedBaselineDocuments: estimatedBaselineDocs,
        measuredReturnedDocuments: this.#totals.documentsReturned,
        estimatedAvoidedDocuments: this.#totals.documentsReused,
        estimatedReductionPercent: estimatedBaselineDocs ? estimatedDocReductionPct : null,
        verifiedCloudUsage: null,
        billingDisclaimer:
          'Document counts reflect SDK loader outputs and estimated avoided retrievals. ' +
          'They do not represent verified Firebase billing (empty queries still bill at least 1 read, ' +
          'and Security Rules, index entries, listeners, and retries affect cloud billing).',
      },
      features,
      queries,
    };
  }
}
