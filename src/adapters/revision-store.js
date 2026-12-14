// Use on a trusted backend or with dedicated access rules. All writes to
// this document must participate in the same monotonic revision protocol.
export function firestoreRevisionStore(ref, { getDocFromServer, runTransaction }) {
  if (!ref?.firestore || typeof getDocFromServer !== 'function' || typeof runTransaction !== 'function')
    throw TypeError('Expected a document and server-read/transaction functions');
  const counters = { loads: 0, transactionReads: 0, committedWrites: 0, conflicts: 0 };
  return {
    async loadSnapshot() {
      counters.loads++;
      const snap = await getDocFromServer(ref);
      return snap.exists() ? snap.data() : null;
    },
    async compareAndSet(next, expected) {
      if (!Number.isSafeInteger(expected) || expected < 0 || next.revision !== expected + 1)
        throw RangeError('Invalid revision');
      const accepted = await runTransaction(ref.firestore, async (tx) => {
        counters.transactionReads++;
        const snap = await tx.get(ref);
        if ((snap.exists() ? snap.get('revision') : 0) !== expected) return false;
        tx.set(ref, next);
        return true;
      });
      if (accepted) counters.committedWrites++;
      else counters.conflicts++;
      return accepted;
    },
    stats: () => ({ ...counters }),
  };
}
