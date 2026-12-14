export type OperatingMode = 'analyze' | 'recommend' | 'shadow' | 'optimize';
export type DataPolicy = 'public' | 'private' | 'realtime' | 'critical';

export const DATA_POLICIES: Readonly<{
  PUBLIC: 'public';
  PRIVATE: 'private';
  REALTIME: 'realtime';
  CRITICAL: 'critical';
}>;

export interface WhereClause {
  field: string;
  op: '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'not-in' | 'array-contains' | 'array-contains-any';
  value: unknown;
}

export interface OrderByClause {
  field: string;
  direction?: 'asc' | 'desc';
}

export interface QueryDescriptor {
  projectId?: string;
  databaseId?: string;
  collectionPath?: string;
  documentPath?: string;
  collectionGroup?: string;
  where?: WhereClause[];
  and?: unknown[];
  or?: unknown[];
  orderBy?: Array<string | OrderByClause>;
  limit?: number;
  limitToLast?: number;
  startAt?: unknown;
  startAfter?: unknown;
  endAt?: unknown;
  endBefore?: unknown;
  readSource?: 'default' | 'server' | 'cache';
  includeMetadataChanges?: boolean;
  converter?: unknown;
  converterId?: string;
  version?: string | number;
}

export interface QueryRegistration<TResult = any, TParams = any> {
  read: (params?: TParams) => Promise<TResult> | TResult;
  listen?: (
    next: (snapshot: TResult) => void,
    error?: (err: unknown) => void,
    params?: TParams,
  ) => () => void;
  kind?: 'query' | 'document' | 'aggregate';
  policy?: DataPolicy;
  descriptor?: QueryDescriptor;
  queryObject?: unknown;
  queryEqual?: (a: any, b: any) => boolean;
  cache?: boolean;
  dedupe?: boolean;
  shareListener?: boolean;
  ttlMs?: number;
  tags?: string[];
  persist?: boolean;
  allowPrivatePersist?: boolean;
  sharedServerCache?: boolean;
  staleWhileRevalidateMs?: number;
  staleIfError?: boolean;
  staleIfErrorMs?: number;
  jitter?: number;
  gracePeriodMs?: number;
  pauseWhenHidden?: boolean;
  serialize?: (value: TResult) => unknown;
  deserialize?: (payload: unknown) => TResult;
}

export interface SessionConfig {
  projectId?: string;
  databaseId?: string;
  tenantId?: string;
  userId?: string | null;
  role?: string | null;
  permissions?: string[] | null;
  strict?: boolean;
}

export interface TelemetryOptions {
  enabled?: boolean;
  endpoint?: string;
  token?: string | null;
  flushIntervalMs?: number;
  maxBufferSize?: number;
  allowRemote?: boolean;
}

export interface ReadPilotOptions {
  project?: string;
  mode?: OperatingMode;
  bypass?: boolean;
  queries?: Record<string, QueryRegistration>;
  ttlMs?: number;
  maxEntries?: number;
  maxBytes?: number;
  cacheVersion?: string;
  persistentCache?: PersistentCache | Record<string, unknown> | null;
  serverCache?: ServerSharedCache | null;
  timeoutMs?: number;
  listenerGracePeriodMs?: number;
  budgets?: Record<string, number>;
  queryBudgets?: Record<string, number>;
  sessionBudget?: number | null;
  warnThresholdRatio?: number | null;
  onAlert?: (alert: Record<string, unknown>) => void;
  session?: SessionScope | SessionConfig;
  telemetry?: TelemetryClient | TelemetryOptions | null;
  now?: () => number;
}

export interface GetOptions<TParams = any> {
  feature?: string;
  params?: TParams;
  forceRefresh?: boolean;
  signal?: AbortSignal | null;
  timeoutMs?: number;
}

export interface MutationDescriptor {
  type: 'create' | 'set' | 'update' | 'delete';
  collection: string;
  id: string;
  data?: Record<string, unknown>;
}

export class ReadPilot {
  constructor(options?: ReadPilotOptions);
  readonly mode: OperatingMode;
  readonly bypass: boolean;
  readonly session: Record<string, unknown>;
  readonly writes: {
    addDoc: (
      addDocFn: Function,
      collectionRef: unknown,
      data: Record<string, unknown>,
      options?: Record<string, unknown>,
    ) => Promise<any>;
    setDoc: (
      setDocFn: Function,
      docRef: unknown,
      data: Record<string, unknown>,
      setOptions?: unknown,
      rpOptions?: Record<string, unknown>,
    ) => Promise<any>;
    updateDoc: (
      updateDocFn: Function,
      docRef: unknown,
      data: Record<string, unknown>,
      rpOptions?: Record<string, unknown>,
    ) => Promise<any>;
    deleteDoc: (
      deleteDocFn: Function,
      docRef: unknown,
      rpOptions?: Record<string, unknown>,
    ) => Promise<any>;
    wrapWriteBatch: (batch: any) => any;
    runTransaction: (
      runTransactionFn: Function,
      db: unknown,
      updateFn: Function,
      options?: Record<string, unknown>,
    ) => Promise<any>;
  };

  registerQuery<TResult = any, TParams = any>(
    key: string,
    config: QueryRegistration<TResult, TParams>,
  ): this;
  setMode(mode: OperatingMode): void;
  setBypass(enabled: boolean): void;
  setSession(updates: SessionConfig): boolean;
  logout(): void;
  setVisibility(visible: boolean): void;
  get<TResult = any, TParams = any>(key: string, options?: GetOptions<TParams>): Promise<TResult>;
  refresh<TResult = any, TParams = any>(key: string, options?: GetOptions<TParams>): Promise<TResult>;
  invalidate(key: string): void;
  invalidateByTag(tag: string): number;
  invalidateCollection(collectionPath: string): number;
  applyMutation(mutation: MutationDescriptor | MutationDescriptor[]): {
    patchedKeys: string[];
    invalidatedKeys: Array<{ key: string; reason: string }>;
    rollback: () => void;
  };
  clearCache(options?: { keepPublic?: boolean }): void;
  watch<TResult = any>(
    key: string,
    next: (snapshot: TResult) => void,
    error?: (reason: unknown) => void,
    options?: { params?: unknown; gracePeriodMs?: number; pauseWhenHidden?: boolean },
  ): () => void;
  subscribe(listener: (report: Record<string, unknown>) => void): () => void;
  report(): ReadPilotReport;
  exportReport(): string;
  compareBaseline(
    baselineReport: Record<string, unknown>,
    options?: {
      maxIncreasePercent?: number;
      minDeltaDocs?: number;
      features?: Record<string, number>;
      queries?: Record<string, number>;
    },
  ): Record<string, unknown>;
  assertBudgets(): { passed: boolean; violations: unknown[]; warnings: unknown[] };
  close(): void;
}

export function firestoreQuery<TResult = any>(
  query: unknown,
  options: {
    getDocs: (q: any) => Promise<TResult>;
    onSnapshot?: Function;
    descriptor?: QueryDescriptor | null;
    queryEqual?: ((a: any, b: any) => boolean) | null;
    snapshotOptions?: Record<string, unknown> | null;
  },
): QueryRegistration<TResult>;

export function firestoreDoc<TResult = any>(
  docRef: unknown,
  options: {
    getDoc: (ref: any) => Promise<TResult>;
    onSnapshot?: Function;
    descriptor?: QueryDescriptor | null;
    refEqual?: ((a: any, b: any) => boolean) | null;
  },
): QueryRegistration<TResult>;

export function firestoreAggregate<TResult = any>(
  query: unknown,
  options: {
    getCountFromServer?: Function;
    getAggregateFromServer?: Function;
    spec?: Record<string, unknown> | null;
    descriptor?: QueryDescriptor | null;
  },
): QueryRegistration<TResult>;

export function createAnalyzer(): {
  track: <T>(label: string, read: () => Promise<T> | T) => Promise<T>;
  report: () => Array<Record<string, unknown>>;
};

export function createSmartCache(options?: {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}): {
  get: <T>(key: string, read: () => Promise<T> | T, retain?: boolean) => Promise<T>;
  report: () => Record<string, unknown>;
  invalidate: (key: string) => void;
  clear: () => void;
  subscribe: (listener: (report: Record<string, unknown>) => void) => () => void;
};

export function createDeltaList<TDoc = any, TOut = any>(
  mapDocument?: (doc: TDoc) => TOut,
): (snapshot: {
  docs: TDoc[];
  docChanges: () => Array<{ type: string; oldIndex: number; newIndex: number; doc: TDoc }>;
}) => TOut[];

export function buildQueryIdentity(options?: Record<string, unknown>): {
  cacheable: boolean;
  key: string | null;
  hash?: string;
  safeLabel: string;
  reason: string | null;
};

export class SessionScope {
  constructor(config?: SessionConfig);
  readonly projectId: string;
  readonly databaseId: string;
  readonly tenantId: string;
  readonly userId: string | null;
  readonly role: string | null;
  readonly strict: boolean;
  readonly epoch: number;
  readonly scopeKey: string | null;
  update(updates?: SessionConfig): boolean;
  logout(): void;
  onChange(listener: (event: { type: string; epoch: number }) => void): () => void;
  snapshot(): Record<string, unknown>;
}

export class MemoryCache {
  constructor(options?: {
    defaultTtlMs?: number;
    maxEntries?: number;
    maxBytes?: number;
    version?: string;
    now?: () => number;
  });
  readonly size: number;
  readonly currentBytes: number;
  get(
    key: string,
    options?: { allowStale?: boolean },
  ): { state: 'fresh' | 'stale' | 'miss'; value: any; entry: any };
  set(key: string, value: unknown, options?: Record<string, unknown>): boolean;
  patch(key: string, nextValue: unknown, nextDocCount?: number | null): boolean;
  invalidate(key: string): number;
  invalidateByTag(tag: string): number;
  clearPrivate(options?: { keepPublic?: boolean }): number;
  clear(): void;
  inspect(): Record<string, unknown>;
}

export class PersistentCache {
  constructor(options?: {
    storage?: Storage | null;
    prefix?: string;
    version?: string;
    maxEntries?: number;
    maxBytes?: number;
    now?: () => number;
  });
  invalidateByTag(tag: string): void;
  readonly available: boolean;
  get(key: string, options?: { deserialize?: Function | null; expectedScopeKey?: string | null }): any;
  set(key: string, value: unknown, options?: Record<string, unknown>): boolean;
  invalidate(key: string): void;
  clear(): void;
  stats(): Record<string, unknown>;
}

export class ServerSharedCache {
  constructor(options?: {
    store?: unknown;
    defaultTtlMs?: number;
    maxEntries?: number;
    maxBytes?: number;
  });
  getOrLoad<T = any>(
    key: string,
    loader: () => Promise<T> | T,
    options?: Record<string, unknown>,
  ): Promise<{ value: T; hit: boolean; layer: string; etag: string | null }>;
  invalidate(key: string): Promise<number>;
  invalidateByTag(tag: string): Promise<number>;
  clear(): Promise<void>;
  stats(): Record<string, unknown>;
}

export function buildCdnHeaders(options?: {
  policy?: DataPolicy;
  maxAgeSeconds?: number;
  sMaxAgeSeconds?: number;
  staleWhileRevalidateSeconds?: number;
  etag?: string | null;
}): Record<string, string>;

export class SingleFlight {
  readonly size: number;
  has(key: string): boolean;
  invalidate(key: string): void;
  clear(): void;
  execute<T = any>(
    key: string,
    loader: () => Promise<T> | T,
    options?: Record<string, unknown>,
  ): Promise<{ value: T; joined: boolean; stale: boolean; durationMs: number }>;
}

export class ListenerManager {
  constructor(options?: { gracePeriodMs?: number; now?: () => number });
  readonly activeListeners: number;
  readonly activeSubscribers: number;
  watch(options: Record<string, unknown>): () => void;
  setVisibility(visible: boolean): void;
  handleSessionChange(options?: { keepPublic?: boolean }): void;
  recordReconnection(): void;
  closeAll(): void;
  inspect(): Record<string, unknown>;
}

export class MaterializedCatalogAdapter {
  constructor(options: {
    loadSnapshot: Function;
    saveSnapshot?: Function;
    compareAndSet?: (next: CatalogSnapshot, expected: number) => Promise<boolean>;
    maxRetries?: number;
    loadSourceCollection?: Function;
    maxDocBytes?: number;
    reconcileIntervalMs?: number;
  });
  readCatalog(options?: { forceRefresh?: boolean }): Promise<Record<string, unknown>>;
  applyTargetedUpdate(options: {
    id: string;
    type?: 'upsert' | 'delete';
    data?: Record<string, unknown>;
    sequence?: number;
    expectedRevision?: number | null;
  }): Promise<Record<string, unknown>>;
  reconcile(revision?: number, sequence?: number): Promise<Record<string, unknown>>;
  needsReconciliation(now?: number): boolean;
  getOverhead(): Record<string, number>;
}

export class SummaryEngine {
  constructor(options?: {
    summaryStore?: unknown;
    ttlMs?: number;
    schemaVersion?: string;
    maxEventIds?: number;
  });
  readSummary(summaryId: string): Promise<Record<string, unknown> | null>;
  applyEvent(
    summaryId: string,
    event: { eventId?: string; deltas?: Record<string, number>; setFields?: Record<string, unknown> },
  ): Promise<Record<string, unknown>>;
  reconcileFromSource(
    summaryId: string,
    sourceRecords: unknown[],
    reducer: Function,
  ): Promise<Record<string, unknown>>;
  runNativeAggregation(
    aggregateFn: Function,
    options?: { estimatedIndexEntries?: number },
  ): Promise<Record<string, unknown>>;
  getOverhead(): Record<string, number>;
}

export class DistributedCounter {
  constructor(options?: { numShards?: number });
  increment(delta?: number, shardIndex?: number): number;
  getTotal(): number;
  getOverhead(): Record<string, number>;
}

export class TelemetryClient {
  constructor(options?: TelemetryOptions);
  readonly enabled: boolean;
  enqueue(aggregateReport: Record<string, unknown>): void;
  flush(): Promise<void>;
  stop(): void;
  stats(): Record<string, unknown>;
}

export class BudgetManager {
  constructor(options?: Record<string, unknown>);
  static compareAgainstBaseline(
    baselineReport: Record<string, unknown>,
    currentReport: Record<string, unknown>,
    options?: {
      maxIncreasePercent?: number;
      minDeltaDocs?: number;
      features?: Record<string, number>;
      queries?: Record<string, number>;
    },
  ): Record<string, unknown>;
}

export function calculateNetReduction(baselineReads: number, optimizedReads: number): number;
export function generateRecommendations(
  metricsSnapshot: Record<string, unknown>,
  listenerSnapshot?: Record<string, unknown> | null,
): Array<Record<string, unknown>>;
export function redactString(input: string): string;
export function redactObject(value: unknown): unknown;
export const PLATFORM_ADAPTERS: Record<string, Record<string, unknown>>;
export function createCustomAdapter(options: Record<string, unknown>): QueryRegistration;

export interface ReadPilotReport extends Record<string, unknown> {
  schema: 'readpilot/1';
  project: string;
  mode: OperatingMode;
  generatedAt: string;
  features: Array<{
    feature: string;
    documents: number;
    calls: number;
    requests: number;
    reused: number;
  }>;
  queries: Array<{
    query: string;
    documents: number;
    calls: number;
    requests: number;
    features: string[];
  }>;
  totals: {
    documentsReturned: number;
    documentsReused: number;
    loaderExecutions: number;
    requests: number;
    cacheHits: number;
    failures: number;
  };
  savings: { estimatedReductionPercent: number | null; verifiedCloudUsage: null };
  listeners: number;
  subscribers: number;
  shadow?: {
    observed: number;
    policies: Array<{ windowMs: number | string; estimatedReuse: number; estimatedDocuments: number }>;
  };
}
export interface CatalogSnapshot {
  schema: 'readpilot-catalog/1';
  revision: number;
  items: Record<string, unknown>;
  count: number;
}
export class InvalidationEngine {
  getRevision(collection: string): number;
  bumpRevision(collection: string): number;
  applyMutations(
    mutations: MutationDescriptor | MutationDescriptor[],
    context: Record<string, unknown>,
  ): ReturnType<ReadPilot['applyMutation']>;
}
export function tryPatchQuerySnapshot(
  snapshot: unknown,
  descriptor: QueryDescriptor,
  mutation: MutationDescriptor,
): { action: 'invalidate'; reason: string } | { action: 'patched'; snapshot: unknown; changed: boolean };
export function firestoreRevisionStore(
  ref: unknown,
  options: { getDocFromServer: Function; runTransaction: Function },
): {
  loadSnapshot(): Promise<unknown>;
  compareAndSet(next: CatalogSnapshot, expected: number): Promise<boolean>;
  stats(): Record<string, number>;
};
export class MetricsCollector {
  constructor(options?: { now?: () => number; budgets?: BudgetManager });
  readonly documents: number;
  recordOutcome(outcome: {
    feature: string;
    query: string;
    source: 'loader' | 'l1' | 'l2' | 'l3' | 'shared';
    docCount?: number | null;
    failed?: boolean;
    durationMs?: number;
  }): Record<string, unknown>;
  recordInvalidation(label: string): void;
  recordTargetedPatch(label: string): void;
  snapshot(): Pick<ReadPilotReport, 'features' | 'queries' | 'totals' | 'savings'>;
}
