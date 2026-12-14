# Firebase integration

Use [the quick start](QUICK_START.md) with an existing initialized database. Pass modular functions explicitly. A parameterized adapter can build a query inside both operations.

```js
import { ReadPilot } from 'readpilot'
import { collection, query, where, onSnapshot, getDocsFromServer, updateDoc } from 'firebase/firestore'
const byStatus = ({ status }) => query(collection(db, 'items'), where('status', '==', status))
const pilot = new ReadPilot({
  mode: 'optimize',
  queries: { items: {
    descriptor: { collectionPath: 'items' },
    read: params => getDocsFromServer(byStatus(params)),
    listen: (next, error, params) => onSnapshot(byStatus(params), next, error),
    dedupe: true, shareListener: true
  } }
})
const params = { status: 'active' }
const stop = pilot.watch('items', render, handleError, { params })
const result = await pilot.get('items', { params })
if (result.size) await pilot.writes.updateDoc(updateDoc, result.docs[0].ref, { status: 'archived' })
stop()
pilot.close()
```

Use a fresh createDeltaList per source. It applies ordered docChanges and remaps initial snapshots. Use a new mapper on source replacement. Listener sharing counts source registrations at the adapter boundary. The Firebase client may multiplex internally.

For a catalog backend, pass `{...firestoreRevisionStore(ref,{getDocFromServer,runTransaction}),loadSourceCollection}` to MaterializedCatalogAdapter. Store one versioned public DTO per snapshot. compareAndSet verifies the revision inside a transaction. Count the adapter's transaction reads and commits separately. Limit write access to trusted maintenance code. Use sharding for large or hot documents. The synthetic benchmark's in-memory CAS has different overhead.

Run `npm run test:emulator` on a machine with Java 17. The wrapper runs project-local Firebase CLI with a clean environment, pinned loopback endpoint, test rules and demo-readpilot. The test refuses other project IDs and endpoints. It compares real queries with direct Web SDK controls, forces a transaction retry and races catalog writers. The emulator can require an initial download. Never deploy test/firestore.rules. No production configuration is needed.
