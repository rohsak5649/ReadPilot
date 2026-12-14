import {
  ReadPilot,
  createAnalyzer,
  createSmartCache,
  MaterializedCatalogAdapter,
  SingleFlight,
  InvalidationEngine,
} from 'readpilot';
import { createAnalyzer as analyzer } from 'readpilot/analyzer';
import { runDemo } from 'readpilot/scenario';
const p = new ReadPilot({ mode: 'optimize' });
p.registerQuery<{ size: number }, { id: string }>('list', {
  read: (params) => ({ size: params?.id.length ?? 0 }),
});
const value: number = (await p.get<{ size: number }>('list', { params: { id: '1' } })).size;
const n: number = p.report().totals.documentsReturned;
const x: typeof createAnalyzer = analyzer;
const count: number = (await runDemo()).after.documents;
const revision: number = new InvalidationEngine().getRevision('items');
new MaterializedCatalogAdapter({
  loadSnapshot: async () => null,
  compareAndSet: async (next, previous) => next.revision > previous,
});
new SingleFlight();
createSmartCache();
// @ts-expect-error unknown policy must not typecheck
p.registerQuery('invalid', { read: () => 1, policy: 'unknown' });
// @ts-expect-error unknown operating mode must not typecheck
p.setMode('auto');
