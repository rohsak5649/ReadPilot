/**
 * Query Optimization & Recommendation Engine.
 *
 * Analyzes observed metrics (never raw customer document contents) and generates
 * actionable, evidence-backed recommendations with trade-offs, freshness risks,
 * implementation examples, and confidence levels.
 *
 * Never mutates query limits, filters, permissions, or application behavior automatically.
 */

export function generateRecommendations(metricsSnapshot, listenerSnapshot = null) {
  const recommendations = [];
  const queries = metricsSnapshot?.queries ?? [];

  for (const q of queries) {
    if (q.dataScope === 'critical') continue;
    const primaryFeature = q.features[0] ?? q.query;

    // 1. Repeated identical concurrent queries (overlap)
    if (q.overlaps > 0 && q.sharedPending === 0) {
      const estDocs =
        q.potential > 0 ? q.potential : Math.round((q.documents / Math.max(1, q.calls)) * q.overlaps);
      recommendations.push({
        id: `overlap:${q.query}`,
        category: 'duplicate-concurrent-queries',
        feature: primaryFeature,
        queryId: q.query,
        observedBehavior: `${q.overlaps} overlapping requests executed concurrently for "${q.query}".`,
        evidence: {
          requests: q.requests,
          loaderCalls: q.calls,
          overlaps: q.overlaps,
          documentsReturned: q.documents,
        },
        estimatedImpact: `Up to ~${estDocs} avoidable document retrievals per session (estimate).`,
        recommendedSolution:
          'Enable single-flight request deduplication (`dedupe: true`) after verifying identical auth/permission scope.',
        implementationExample: `queries: { ${JSON.stringify(q.query)}: { ...adapter, dedupe: true } }`,
        tradeOffs:
          'All concurrent callers share the same snapshot reference; treat returned snapshots as immutable.',
        freshnessRisk: 'Low — deduplication only shares in-flight reads executing simultaneously.',
        confidence: q.overlaps >= 3 ? 'high' : 'medium',
      });
    }

    // 2. Repeated sequential queries without caching
    if (q.calls >= 3 && !q.l1Hits && !q.l2Hits && !q.l3Hits && !q.sdkCached && !q.multipleIdentities) {
      const avgSize = Math.round(q.documents / Math.max(1, q.calls));
      const estAvoidable = Math.max(0, q.documents - avgSize);
      recommendations.push({
        id: `repeated:${q.query}`,
        category: 'repeated-identical-queries',
        feature: primaryFeature,
        queryId: q.query,
        observedBehavior: `"${q.query}" executed ${q.calls} times returning ${q.documents} total documents with 0 cache hits.`,
        evidence: {
          calls: q.calls,
          documents: q.documents,
          avgDocsPerCall: avgSize,
          policy: q.dataScope,
        },
        estimatedImpact: `Up to ~${estAvoidable} documents potentially reusable within an approved TTL.`,
        recommendedSolution:
          q.dataScope === 'public'
            ? 'Enable TTL caching (`cache: true, ttlMs: 60000`) and consider L3/CDN shared caching for this public dataset.'
            : 'Enable short-lived session-scoped TTL caching (`cache: true, ttlMs: 15000`) with explicit write invalidation.',
        implementationExample: `queries: { ${JSON.stringify(q.query)}: { ...adapter, cache: true, ttlMs: ${q.dataScope === 'public' ? 60000 : 15000} } }`,
        tradeOffs:
          'Cached reads may serve data up to TTL ms old unless paired with targeted write invalidation.',
        freshnessRisk:
          q.dataScope === 'public'
            ? 'Low'
            : 'Medium — ensure invalidation after mutations and clear on logout.',
        confidence: q.calls >= 5 ? 'high' : 'medium',
      });
    }

    // 3. Full collection scan / missing pagination / excessive result size
    if (q.maxDocSize >= 100 && (!q.hasLimit || !q.hasWhere)) {
      recommendations.push({
        id: `scan:${q.query}`,
        category: !q.hasLimit ? 'missing-pagination-or-limit' : 'excessive-result-size',
        feature: primaryFeature,
        queryId: q.query,
        observedBehavior: `"${q.query}" returned ${q.maxDocSize} documents in a single read without ${!q.hasLimit ? 'a limit' : 'filters'}.`,
        evidence: {
          maxDocSize: q.maxDocSize,
          hasWhere: q.hasWhere,
          hasLimit: q.hasLimit,
          totalDocs: q.documents,
        },
        estimatedImpact:
          'High — unbounded scans grow linearly with collection size and increase latency and Firestore read costs.',
        recommendedSolution:
          'Add pagination (`limit(25)` + `startAfter` cursor), targeted indexed filters, or a materialized summary document.',
        implementationExample: `query(collection(db, '${q.collectionPath ?? 'items'}'), orderBy('updatedAt', 'desc'), limit(25))`,
        tradeOffs:
          'Requires cursor state management and composite indexes for filtered + ordered queries.',
        freshnessRisk: 'None — pagination preserves live data freshness.',
        confidence: q.maxDocSize >= 250 ? 'high' : 'medium',
      });
    }

    // 4. Dashboard / aggregation summary opportunity
    if (q.maxDocSize >= 200) {
      recommendations.push({
        id: `summary:${q.query}`,
        category: 'summary-document-opportunity',
        feature: primaryFeature,
        queryId: q.query,
        observedBehavior: `Large dataset (${q.maxDocSize} docs/read) fetched by "${q.query}".`,
        evidence: { maxDocSize: q.maxDocSize, calls: q.calls, totalDocs: q.documents },
        estimatedImpact:
          'If used for counts, totals, or KPIs, native aggregation or a summary document can reduce reads dramatically.',
        recommendedSolution:
          'Use Firestore native `getCountFromServer` / `getAggregateFromServer` or ReadPilot `SummaryEngine` for dashboard KPIs.',
        implementationExample: `const snap = await getCountFromServer(queryRef); // 1 read per 1,000 index entries`,
        tradeOffs:
          'Maintained summary documents add write overhead on mutations; native aggregations charge 1 read per 1,000 index entries.',
        freshnessRisk:
          'Low with native aggregations; eventual consistency if using async background summaries.',
        confidence: 'medium',
      });
    }

    // 5. Repeated empty queries (Firestore still bills 1 read minimum per empty query)
    if (q.emptyQueries >= 3) {
      recommendations.push({
        id: `empty:${q.query}`,
        category: 'repeated-empty-queries',
        feature: primaryFeature,
        queryId: q.query,
        observedBehavior: `"${q.query}" returned 0 documents ${q.emptyQueries} times.`,
        evidence: { emptyQueries: q.emptyQueries, calls: q.calls },
        estimatedImpact: `${q.emptyQueries} empty responses. Cloud charges are unknown.`,
        recommendedSolution:
          'Cache verified empty results briefly or guard the query with a lightweight existence check.',
        implementationExample: `queries: { ${JSON.stringify(q.query)}: { ...adapter, cache: true, ttlMs: 10000 } }`,
        tradeOffs: 'New items created externally will appear after TTL expiry or explicit invalidation.',
        freshnessRisk: 'Low-to-Medium depending on TTL.',
        confidence: 'high',
      });
    }

    // 6. Excessive cache invalidation
    if (q.invalidations >= 5 && q.invalidations >= q.l1Hits) {
      recommendations.push({
        id: `invalidation:${q.query}`,
        category: 'excessive-cache-invalidation',
        feature: primaryFeature,
        queryId: q.query,
        observedBehavior: `"${q.query}" was invalidated ${q.invalidations} times compared to ${q.l1Hits} cache hits.`,
        evidence: {
          invalidations: q.invalidations,
          l1Hits: q.l1Hits,
          targetedPatches: q.targetedPatches,
        },
        estimatedImpact: 'Frequent full invalidations negate caching benefits.',
        recommendedSolution:
          'Attach a query `descriptor` and use `pilot.applyMutation()` / write adapters so single-document edits patch cache in place instead of invalidating.',
        implementationExample: `pilot.applyMutation({ type: 'update', collection: '${q.collectionPath ?? 'items'}', id, data })`,
        tradeOffs:
          'Targeted patching requires accurate query descriptors and falls back to invalidation on complex cursor/limit boundaries.',
        freshnessRisk: 'Low — falls back safely whenever local reconstruction is uncertain.',
        confidence: 'high',
      });
    }

    // 7. Rapid polling / rerender storm detection
    if (q.callTimestamps.length >= 5) {
      const spanMs = q.callTimestamps[q.callTimestamps.length - 1] - q.callTimestamps[0];
      if (spanMs > 0 && spanMs < 5000 && q.calls >= 5) {
        recommendations.push({
          id: `polling:${q.query}`,
          category: 'excessive-query-frequency',
          feature: primaryFeature,
          queryId: q.query,
          observedBehavior: `"${q.query}" fired ${q.calls} times within ${Math.round(spanMs)}ms (possible rerender loop or aggressive polling).`,
          evidence: { callsInWindow: q.calls, windowMs: Math.round(spanMs) },
          estimatedImpact:
            'High — eliminating unintended rerender queries directly reduces database load.',
          recommendedSolution:
            'Stabilize React `useEffect` dependencies, enable `dedupe: true`, or switch to a shared `onSnapshot` listener.',
          implementationExample: `useEffect(() => { pilot.get('${q.query}'); }, [stableKey]);`,
          tradeOffs: 'Requires reviewing component mount/render lifecycle.',
          freshnessRisk: 'None.',
          confidence: 'high',
        });
      }
    }
  }

  // 8. Listener recommendations (duplicate listeners / frequent reconnects)
  if (listenerSnapshot) {
    const unsharedByLabel = new Map();
    for (const s of listenerSnapshot.streams ?? []) {
      if (!s.shared) {
        unsharedByLabel.set(s.label, (unsharedByLabel.get(s.label) ?? 0) + 1);
      }
    }
    for (const [label, count] of unsharedByLabel) {
      if (count >= 2) {
        recommendations.push({
          id: `dup-listener:${label}`,
          category: 'duplicate-listeners',
          feature: label,
          queryId: label,
          observedBehavior: `${count} separate unshared listeners are active for "${label}".`,
          evidence: { activeListeners: count },
          estimatedImpact:
            'Sharing one ReadPilot listener avoids duplicate local snapshot processing and ensures consistent state across components.',
          recommendedSolution:
            'Enable `shareListener: true` on the registered query after confirming identical permission scope.',
          implementationExample: `queries: { ${JSON.stringify(label)}: { ...adapter, shareListener: true } }`,
          tradeOffs:
            'Firebase SDK already multiplexes some identical queries; fewer SDK registrations do not automatically equal proportional billing reductions.',
          freshnessRisk: 'None — live updates remain real-time.',
          confidence: 'high',
        });
      }
    }

    if ((listenerSnapshot.stats?.reconnections ?? 0) >= 3) {
      recommendations.push({
        id: 'listener-reconnects',
        category: 'frequent-listener-reconnects',
        feature: 'Listeners',
        queryId: 'global',
        observedBehavior: `${listenerSnapshot.stats.reconnections} listener reconnections observed in this session.`,
        evidence: { reconnections: listenerSnapshot.stats.reconnections },
        estimatedImpact:
          'Frequent reconnects can trigger re-reads of modified documents after offline gaps.',
        recommendedSolution:
          'Configure a `gracePeriodMs` (e.g. 500–2000ms) to absorb React Strict Mode remounts and rapid route transitions.',
        implementationExample: `new ReadPilot({ listenerGracePeriodMs: 1000, ... })`,
        tradeOffs: 'Keeps the underlying listener open briefly after the last component unmounts.',
        freshnessRisk: 'None.',
        confidence: 'medium',
      });
    }
  }

  return recommendations;
}
