import { ReadPilot, firestoreQuery, firestoreDoc, type ReadPilotReport } from 'readpilot';
import {
  collection,
  doc,
  getDocs,
  getDoc,
  onSnapshot,
  queryEqual,
  refEqual,
  type Firestore,
  type QuerySnapshot,
} from 'firebase/firestore';
export async function analyze(db: Firestore): Promise<ReadPilotReport> {
  const items = collection(db, 'items');
  const pilot = new ReadPilot({
    mode: 'shadow',
    queries: {
      list: firestoreQuery(items, { getDocs, onSnapshot, queryEqual }),
      single: firestoreDoc(doc(items, 'one'), { getDoc, refEqual }),
    },
  });
  try {
    const data = await pilot.get<QuerySnapshot>('list', { feature: 'Home' });
    if (data.size) await pilot.get('single');
    return pilot.report();
  } finally {
    pilot.close();
  }
}
