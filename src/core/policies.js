/**
 * Data freshness and security classifications.
 *
 * - public:   Catalogs, services, categories, public website content.
 *             Allows L1/L2/L3/CDN caching when explicitly enabled.
 * - private:  Customer profiles, order history, personal notifications, coupons.
 *             Session-scoped L1 only.
 * - realtime: Chat, live appointments, notifications, order status.
 *             Prefers live subscriptions; short/explicit TTL if cached.
 * - critical: Payments, balances, inventory reservation, slot booking, coupon redemption,
 *             auth/permissions, checkout confirmation.
 *             ALWAYS bypasses caching and request deduplication within ReadPilot. The host must select an authoritative source.
 */
export const DATA_POLICIES = Object.freeze({
  PUBLIC: 'public',
  PRIVATE: 'private',
  REALTIME: 'realtime',
  CRITICAL: 'critical',
});

const VALID_POLICIES = new Set(Object.values(DATA_POLICIES));

export function normalizePolicy(policy = DATA_POLICIES.PRIVATE) {
  if (!VALID_POLICIES.has(policy)) {
    throw new RangeError(
      `Unknown data policy "${policy}". Expected one of: ${[...VALID_POLICIES].join(', ')}`,
    );
  }
  return policy;
}

/**
 * Resolves effective optimization flags for a query under the current mode,
 * global bypass flag, and data policy.
 */
export function resolveExecutionPolicy({
  mode = 'analyze',
  bypass = false,
  queryConfig = {},
  identityCacheable = true,
} = {}) {
  const policy = normalizePolicy(queryConfig.policy ?? DATA_POLICIES.PRIVATE);

  // Critical operations and global bypass ALWAYS execute directly against the source.
  if (bypass || policy === DATA_POLICIES.CRITICAL) {
    return {
      policy,
      allowCache: false,
      allowDedupe: false,
      allowPersistentCache: false,
      allowSharedServerCache: false,
      allowStaleWhileRevalidate: false,
      allowStaleIfError: false,
      allowListenerSharing: false,
      bypassReason: bypass ? 'global-bypass' : 'critical-data-policy',
    };
  }

  if (mode !== 'optimize' || !identityCacheable) {
    return {
      policy,
      allowCache: false,
      allowDedupe: false,
      allowPersistentCache: false,
      allowSharedServerCache: false,
      allowStaleWhileRevalidate: false,
      allowStaleIfError: false,
      allowListenerSharing: false,
      bypassReason: mode !== 'optimize' ? `mode:${mode}` : 'unverifiable-query-identity',
    };
  }

  const allowCache = queryConfig.cache === true;
  const allowDedupe = allowCache || queryConfig.dedupe === true;
  const isPublic = policy === DATA_POLICIES.PUBLIC;

  // Persistent caching is disabled by default for private data.
  const allowPersistentCache = allowCache && queryConfig.persist === true && isPublic;

  // Server-side / CDN sharing is ONLY enabled for explicitly approved public datasets.
  const allowSharedServerCache = allowCache && isPublic && queryConfig.sharedServerCache === true;

  // Stale-if-error is ONLY allowed for approved public data.
  const allowStaleIfError = allowCache && isPublic && queryConfig.staleIfError === true;

  const allowStaleWhileRevalidate =
    allowCache &&
    isPublic &&
    Number.isSafeInteger(queryConfig.staleWhileRevalidateMs) &&
    queryConfig.staleWhileRevalidateMs > 0;

  const allowListenerSharing = queryConfig.shareListener === true;

  return {
    policy,
    allowCache,
    allowDedupe,
    allowPersistentCache,
    allowSharedServerCache,
    allowStaleWhileRevalidate,
    allowStaleIfError,
    allowListenerSharing,
    bypassReason: null,
  };
}
