# ReadPilot

**Find which screens repeat Firestore reads, test whether they can share results, and catch regressions in CI.**

ReadPilot is a JavaScript SDK with TypeScript declarations and a developer dashboard. Register a query once, label each caller, and follow the request from the screen that asked for data to the loader that fetched it. Start in `analyze` mode. Enable reuse per query when you know who can see the result and how long it can stay fresh.

[Try the demo](#try-the-demo) · [System design](#system-design) · [Firebase integration](#firebase-integration) · [Dashboard guide](#dashboard-guide) · [Verification](#verification)

> **Status** — Ready for emulator testing. The examples use simulated workloads. Production usage and billing savings remain unverified.

## Five screens, one catalog

A salon app displays the same 100 active services on five screens. Services and Offers open together. Billing, Membership and Spin open a few seconds later. All five need the same result, and the catalog can tolerate 30 seconds of staleness.

```mermaid
sequenceDiagram
    participant A as Services
    participant B as Offers
    participant P as ReadPilot
    participant F as Catalog loader
    participant C as Later screens
    A->>P: Request activeServices
    P->>F: Start one load
    B->>P: Request activeServices while pending
    Note over P: Offers joins the existing request
    F-->>P: 100 services
    P-->>A: 100 services
    P-->>B: 100 services
    loop Billing, Membership, Spin
        C->>P: Request before expiry
        P-->>C: Reuse 100 services from memory
    end
```

The [demo script](verification/salon-demo.mjs) checks that every caller receives the same 100 records. It also registers three subscribers to test listener sharing separately.

| Measured by the SDK | [Analyze](verification/salon-analyze.json) | [Optimize](verification/salon-optimize.json) |
| --- | ---: | ---: |
| Requests from screens | 5 | 5 |
| Loader executions | 5 | 1 |
| Documents returned by loaders | 500 | 100 |
| Requests joining an unfinished load | 0 | 1 |
| Memory cache hits | 0 | 3 |
| Source listeners for three subscribers | 3 | 1 |
| Query budget of 120 documents | Fail | Pass |

**Why 80% fewer documents but a 60% cache hit rate?** Three of five requests hit the cache. A fourth avoided a loader call by joining work already in progress. Together they avoided fetching 400 of 500 documents in this simulation.

A loader can return a snapshot from Firebase’s own cache. Firebase may also share underlying subscriptions. Use these counts to investigate application behavior and verify billing separately.

## Try the demo

Use Node.js 20.19.6 or newer, npm and a modern browser. The demo runs without a Firebase account or cloud credentials.

```sh
git clone https://github.com/rohsak5649/ReadPilot.git
cd ReadPilot
npm ci
npm run dashboard
```

1. Open the address printed by the terminal. Choose **Explore sample data** for a quick tour.
2. For the salon example, open **Reports → Choose File** and import `verification/salon-analyze.json` followed by `verification/salon-optimize.json`.
3. Switch between reports in **Projects**. Search for `activeServices` in **Query Inspector**, then check **Read Budgets** to see why the same five screens now pass.

Run `node verification/salon-demo.mjs` to regenerate both reports. Use `npm start` for a separate command-line demo.

## System design

The SDK runs inside your application. The dashboard reads reports independently, so closing it leaves application reads and listeners running.

```mermaid
flowchart TD
    UI["Application screens or API handlers"] --> SDK["ReadPilot SDK"]
    subgraph App["Application process"]
        SDK --> ID["Registered query, parameters and session"]
        ID --> Policy{"Can this request reuse data?"}
        Policy -->|No| Load["Registered loader"]
        Policy -->|Yes| Reuse{"Eligible result or pending work?"}
        Reuse -->|Fresh result| Return["Deliver result to caller"]
        Reuse -->|Matching pending call| Join["Await shared result"]
        Join --> Return
        Reuse -->|Miss| Load
        Load -->|Success| Publish["Check session and invalidation state"]
        Publish -->|Eligible| Cache["Store in selected cache"]
        Publish --> Return
        SDK --> Metrics["Feature and query metrics"]
        Metrics --> Report["Budgets, findings and report"]
    end
    Load <-->|Read and snapshot| Firebase["Firebase SDK"]
    Firebase <--> DB[("Cloud Firestore or emulator")]
    Report -->|JSON export| Dashboard["ReadPilot dashboard"]
    Report -.->|Optional aggregate telemetry| Dashboard
```

### How a read works

1. **Identify the caller.** `pilot.get('activeServices', { feature: 'Offers' })` records which screen asked. The registered key identifies the operation. Calls made directly through Firebase stay outside ReadPilot.
2. **Check equivalence.** The SDK accounts for the registration, project, database, tenant, policy, session scope, descriptor, typed parameters and cache settings. A different filter, cursor or authorization context can change the result. Unverifiable identities bypass reuse.
3. **Apply policy.** Only `optimize` activates eligible reuse. Critical operations and global bypass go straight to the configured loader. Firebase still controls how that loader obtains data.
4. **Resolve the request.** A valid cached result can satisfy the caller immediately. With deduplication enabled, identical concurrent calls can share one pending load. Otherwise the SDK runs the loader.
5. **Check freshness before storing.** Invalidation retires older work so a late result cannot repopulate a retired entry. A caller already waiting may still receive its original result. A session change cancels old waits.
6. **Record the outcome.** The SDK tracks loader executions, reuse, latency and failures by feature and query. `report()` returns a snapshot and `exportReport()` serializes it for the dashboard.

### Cache and authorization boundaries

Each registration selects one cache location. A miss goes to the configured loader. ReadPilot does not automatically cascade through all three layers.

| Location | Best fit | Boundary |
| --- | --- | --- |
| L1 · Memory | Native snapshots reused during one session | Default capacity of 100 entries and roughly 16 MiB when enabled |
| L2 · Browser storage | Public, serializable records that survive a reload | Explicit persistence, non-sensitive keys and a schema version |
| L3 · Server store | Public records identical for every client in a namespace | Explicit sharing and revision checks for writes. The default store is process-local |

The L1 freshness timer starts when a load resolves. Expiry alone does not poll Firestore. The next request checks freshness. For writes made outside ReadPilot, invalidate affected queries after a successful commit or use a listener to observe changes.

Use the default `private` policy for session-specific data. Reserve `public` for results everyone in the namespace may see. For checkout, booking confirmation or balances, choose `critical` and supply an authoritative loader such as `getDocsFromServer`. Keep Firestore Security Rules in force.

[Architecture internals](docs/ARCHITECTURE.md) · [Query identity](docs/QUERY_IDENTITY.md) · [Consistency and failures](docs/CACHE_CONSISTENCY.md) · [Security and privacy](docs/SECURITY_AND_PRIVACY.md)

## Firebase integration

ReadPilot ships as a private ESM package. Build the archive from this checkout with `npm pack`. Copy the generated archive into your Firebase application and run the following command there.

```sh
npm install ./readpilot-1.0.0.tgz
```

The application supplies the modular Firebase SDK. The core has no required runtime dependencies.

### 1. Register the query once

Save this as `catalog.js`. The example assumes a public services catalog and an initialized Firestore instance supplied by your app.

```js
import { ReadPilot, firestoreQuery } from 'readpilot'
import { collection, getDocs, onSnapshot, query, queryEqual, where } from 'firebase/firestore'

export function createCatalogPilot(db, mode = 'analyze') {
  const services = query(collection(db, 'services'), where('active', '==', true))

  return new ReadPilot({
    project: 'Salon',
    mode,
    queryBudgets: { activeServices: 120 },
    queries: {
      activeServices: {
        ...firestoreQuery(services, {
          getDocs,
          onSnapshot,
          queryEqual,
          descriptor: {
            collectionPath: 'services',
            where: [{ field: 'active', op: '==', value: true }]
          }
        }),
        policy: 'public',
        cache: true,
        ttlMs: 30_000,
        dedupe: true,
        shareListener: true
      }
    }
  })
}
```

The Firebase query fetches the data. The descriptor describes that same query for identity and invalidation. Keep both in sync. The optimization flags remain inactive in `analyze` mode.

### 2. Share the instance across screens

Create one instance per application session or server request. Replace direct `getDocs(services)` calls with the registered operation. The caller still receives a Firebase query snapshot.

```js
import { db } from './firebase.js'
import { createCatalogPilot } from './catalog.js'

const pilot = createCatalogPilot(db)
const load = feature => pilot.get('activeServices', { feature })

const [services, offers] = await Promise.all([load('Services'), load('Offers')])
console.log(services.size, offers.size)

const billing = await load('Billing')
console.log(billing.docs.map(doc => doc.id))
console.log(pilot.exportReport())
```

Import the JSON through **Reports**. Use static, non-sensitive labels because exported reports include project, feature and query names. Review files before sharing. Optional telemetry is disabled by default and sends a reduced aggregate view.

### 3. Choose a rollout mode

| Mode | What happens on a read | When to use it |
| --- | --- | --- |
| `analyze` | Executes the loader and measures activity | Establish a baseline |
| `recommend` | Keeps source execution and surfaces findings in reports | Review repeated queries and listener patterns |
| `shadow` | Models potential reuse at 5, 15, 30, 60 and 300 seconds while still executing reads | Evaluate a freshness window |
| `optimize` | Applies explicitly enabled reuse within the selected policy | Validate the chosen configuration |

Replay the same workload with a fresh `createCatalogPilot(db, 'optimize')` instance in a test environment. Compare document IDs, values and ordering before comparing call counts. Shadow estimates can miss changes the application never observed.

### 4. Handle updates and cleanup

```js
// Subscribe when the screen mounts.
const stop = pilot.watch('activeServices', snapshot => {
  console.log('Visible services', snapshot.size)
}, console.error)

// After a successful external write that changes the catalog:
pilot.invalidate('activeServices')

// When the screen unmounts:
stop()

// At the end of the application session:
pilot.close()
```

Eligible listeners can share a source subscription while retaining independent unsubscribe functions. Recreate the instance and user-specific references when the account, permissions or tenant change. For batches and transactions, see the [write adapters](docs/FIREBASE_INTEGRATION.md).

### 5. Catch regressions in CI

After exercising a representative flow and before closing the instance, call `pilot.assertBudgets()`. It throws if a configured limit is exceeded. The example sets a 120-document limit across calls to `activeServices`. Use `budgets` for individual features and `sessionBudget` for the whole session. For relative changes, `pilot.compareBaseline(previousReport)` returns a diff against an earlier report.

[Quick start](docs/QUICK_START.md) · [API reference](docs/API_REFERENCE.md) · [Migration guide](docs/MIGRATION_GUIDE.md) · [React](examples/react.ts) · [Next.js](examples/next-route.mjs)

## Dashboard guide

Start with **Overview**, find the busiest screen in **Read Analytics**, then follow its query into **Query Inspector**. The selected report is a snapshot of the captured session.

| Panel | What to look for |
| --- | --- |
| 01 · Overview | Check total requests, loader calls, reuse and errors. |
| 02 · Projects | Select a captured run with **Inspect** to update the report views. |
| 03 · Read Analytics | Find features returning many documents or producing empty results. |
| 04 · Query Inspector | Search a query label, identify its callers and inspect average and p95 latency. |
| 05 · Cache Management | Inspect L1 entry age, lifetime, hits and estimated size at capture time. |
| 06 · Listener Monitor | Compare active source subscriptions with the number of subscribers. |
| 07 · Recommendations | Review evidence before changing a query or its caching policy. |
| 08 · Before vs After | Run the built-in 100-document simulation. Use Projects to switch between imported runs. |
| 09 · Read Budgets | Identify which configured limits passed or failed. |
| 10 · Cost Estimator | Model monthly savings using your rates, extra writes and storage estimates. |
| 11 · Benchmarks | Run scenarios A–O and inspect result equivalence alongside operation counts. |
| 12 · SDK Integration | Copy a starter snippet and adapt it to your application. |
| 13 · Reports | Import a JSON file, paste an export or download the selected report. |
| 14 · Settings | Change the theme, connect optional telemetry or clear buffered server reports. |

## Verification

Run `npm run verify` for the offline checks. The Firestore emulator and browser suites run separately. See the [CI workflow](.github/workflows/verify.yml) for the full sequence.

| Command | Gate |
| --- | --- |
| npm test | All offline Node tests |
| npm run test:unit | SDK and regression cases |
| npm run test:integration | HTTP handler, adapter contract and benchmark assertions |
| npm run test:emulator | Loopback Firestore, project demo-readpilot, Java 17 |
| npm run test:e2e | Real browser tests with local Chrome or CI Chromium |
| npm run typecheck | Strict declarations, Firebase and React consumer fixtures |
| npm run build | Typecheck, export checks, ESM browser bundles and size comparison |
| npm run test:package | Pack and install into a new local consumer, compile and run imports |
| npm run test:stress | Three 100k request cycles under a 192 MiB old-space limit |
| npm run benchmark | Simulated workloads A–O, JSON in .local/benchmarks.json |
| npm run benchmark:compare | Execute workloads and compare with benchmarks/baseline.json |
| npm run verify | Offline suite, build, packed consumer, regression benchmark and stress |
| npm run dev | Watch the CLI demo |

[Benchmark methodology](docs/BENCHMARK_METHODOLOGY.md) · [Production readiness](docs/PRODUCTION_READINESS.md) · [Troubleshooting](docs/TROUBLESHOOTING.md)
