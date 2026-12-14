// Keep a journal per invocation. Only the value returned by Firestore after
// commit can select the winning attempt, even if attempts overlap.
export function createWriteAdapters(pilot) {
  function mutation(type, ref, data, opts = {}, override = {}) {
    const parts = ref?.path?.split('/') ?? [];
    const id = override.id ?? parts.pop();
    const collection = override.collection ?? parts.join('/');
    return {
      epoch: pilot.session?.epoch,
      type,
      collection,
      id,
      data,
      unsafe: !!(opts?.merge || opts?.mergeFields || ref?.firestore),
    };
  }
  async function publish(journal, options = {}) {
    try {
      if (journal.length)
        await pilot.applyMutation(
          journal.map((m) => ({
            ...m,
            committed: true,
            unsafe: m.unsafe || m.epoch !== pilot.session?.epoch,
          })),
        );
      for (const tag of options.invalidateTags ?? []) await pilot.invalidateByTag(tag);
    } catch {
      try {
        pilot.clearCache?.();
      } catch {}
      try {
        options.onMaintenanceError?.(new Error('Cache maintenance failed after commit'));
      } catch {}
    }
  }
  async function write(fn, args, m, opts) {
    // Optimistic reads are left to Firebase latency compensation. Never guess
    // transforms or restore a stale backup over another completed mutation.
    const value = await fn(...args);
    await publish([m], opts);
    return value;
  }
  function wrap(source, journal) {
    const proxy = { get: (...args) => source.get(...args) };
    for (const name of ['set', 'update', 'delete']) {
      proxy[name] = (ref, ...args) => {
        source[name](ref, ...args);
        const m = mutation(name, ref, args[0], args[1]);
        if (name === 'update' && args.length > 1) m.unsafe = true;
        journal.push(m);
        return proxy;
      };
    }
    return proxy;
  }
  return {
    async addDoc(fn, ref, data, opts = {}) {
      const epoch = pilot.session?.epoch;
      const result = await fn(ref, data);
      await publish(
        [
          {
            type: 'create',
            epoch,
            collection: opts.collection ?? ref.path,
            id: result?.id ?? opts.id,
            data,
            unsafe: !!ref.firestore,
          },
        ],
        opts,
      );
      return result;
    },
    setDoc(fn, ref, data, options, opts = {}) {
      return write(
        fn,
        options === undefined ? [ref, data] : [ref, data, options],
        mutation('set', ref, data, options, opts),
        opts,
      );
    },
    updateDoc(fn, ref, data, opts = {}, ...rest) {
      if (typeof data === 'string' || typeof data?.isEqual === 'function')
        return write(fn, [ref, data, opts, ...rest], { ...mutation('update', ref), unsafe: true }, {});
      return write(fn, [ref, data], mutation('update', ref, data, {}, opts), opts);
    },
    deleteDoc(fn, ref, opts = {}) {
      return write(fn, [ref], mutation('delete', ref, null, {}, opts), opts);
    },
    wrapWriteBatch(batch) {
      const journal = [];
      const proxy = wrap(batch, journal);
      delete proxy.get;
      proxy.commit = async () => {
        const result = await batch.commit();
        await publish(journal.splice(0));
        return result;
      };
      return proxy;
    },
    async runTransaction(run, db, update, options = {}) {
      const { invalidateTags, onMaintenanceError, ...native } = options;
      const callback = async (tx) => {
        const journal = [];
        const result = await update(wrap(tx, journal));
        return { result, journal };
      };
      const committed = await run(db, callback, ...(Object.keys(native).length ? [native] : []));
      await publish(committed.journal, { invalidateTags, onMaintenanceError });
      return committed.result;
    },
  };
}
