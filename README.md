# ReadPilot

Private ESM SDK and local dashboard for measuring registered Firestore operations. Start in analyze mode. Enable reuse only for workloads with an explicit freshness and authorization contract.

**Readiness — ready for emulator testing.** Cloud usage and production savings remain unverified. No production service, billing credentials or hosted account is needed.

## Run locally

Use Node 20.19.6 or newer with npm and a modern browser. The core has no required runtime packages. Firebase is an optional peer supplied by the application.

```sh
npm ci
npm start
npm run dashboard
```

Open http://127.0.0.1:4173/ and select Explore sample data or import the JSON returned by `pilot.exportReport()`. Use `PORT=4180 npm run dashboard` if another process occupies the default port. Telemetry ingestion is off by default.

## Use the SDK

```js
import { ReadPilot, firestoreQuery } from 'readpilot'
import { collection, getDocs, queryEqual } from 'firebase/firestore'

// db is the application's initialized Firestore instance.
const pilot = new ReadPilot({
  mode: 'analyze',
  queries: { catalog: firestoreQuery(collection(db, 'items'), { getDocs, queryEqual }) }
})
try {
  const snapshot = await pilot.get('catalog', { feature: 'Home' })
  console.log(snapshot.size, pilot.exportReport())
} finally {
  pilot.close()
}
```

See [Quick start](docs/QUICK_START.md), [API](docs/API_REFERENCE.md), [Firebase](docs/FIREBASE_INTEGRATION.md) and [migration](docs/MIGRATION_GUIDE.md).

## Verify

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

See [architecture](docs/ARCHITECTURE.md), [query identity](docs/QUERY_IDENTITY.md), [cache consistency](docs/CACHE_CONSISTENCY.md), [privacy](docs/SECURITY_AND_PRIVACY.md), [measurement methodology](docs/BENCHMARK_METHODOLOGY.md), [release gates](docs/PRODUCTION_READINESS.md) and [troubleshooting](docs/TROUBLESHOOTING.md).
