/**
 * In-memory stand-in for `idb` that drops connections like a browser: a cut aborts what is running and
 * refuses every new transaction. Stored rows are shared by all connections. A transaction commits on `done`.
 */
type Options = {
  upgrade?: (database: unknown, oldVersion: number, newVersion: number, tx: unknown) => void;
  terminated?: () => void;
};
type Op = [store: string, key: unknown, value: unknown];

export function createFakeIdb() {
  const tables = new Map<string, Map<unknown, unknown>>();
  const keyPaths = new Map<string, string>();
  const upgraded = new Set<string>();
  const connections: { cut(notify: boolean): void }[] = [];
  const fake = {
    /** Called before every write. A test cuts the connection here, or throws to fail that write. */
    onWrite: (value: unknown): void => { void value; },
    rows: (db: string, store: string) => [...(tables.get(`${db}/${store}`)?.values() ?? [])],
    seed: (db: string, store: string, key: unknown, value: unknown) => { table(`${db}/${store}`).set(key, structuredClone(value)); },
    cut: (notify: boolean) => connections.at(-1)!.cut(notify),
    openDB: async (name: string, version: number, options: Options = {}) => connect(name, version, options)
  };
  function table(id: string) {
    let rows = tables.get(id);
    if (!rows) tables.set(id, rows = new Map());
    return rows;
  }
  function connect(name: string, version: number, { upgrade, terminated }: Options) {
    if (!upgraded.has(name)) {
      upgraded.add(name);
      const store = { createIndex: () => undefined, clear: async () => undefined, delete: async () => undefined };
      upgrade?.({ createObjectStore: (storeName: string, params?: { keyPath?: string }) => {
        if (params?.keyPath) keyPaths.set(`${name}/${storeName}`, params.keyPath);
        return store;
      } }, 0, version, { objectStore: () => store });
    }
    let open = true;
    const aborts = new Set<() => void>();
    connections.push({ cut(notify) {
      open = false;
      aborts.forEach((abort) => abort());
      if (notify) terminated?.();
    } });

    function transaction(stores: string | string[]) {
      if (!open) throw new DOMException('The database connection is closing.', 'InvalidStateError');
      const ops: Op[] = [];
      let aborted = false;
      const abort = () => { aborted = true; };
      aborts.add(abort);
      const check = () => { if (aborted) throw new DOMException('The transaction was aborted.', 'AbortError'); };
      const view = (storeName: string) => {
        const rows = new Map(table(`${name}/${storeName}`));
        for (const [target, key, value] of ops) {
          if (target !== storeName) continue;
          if (value === undefined) rows.delete(key); else rows.set(key, value);
        }
        return rows;
      };
      const objectStore = (storeName: string) => {
        const keyOf = (value: unknown, key?: unknown) =>
          key ?? (value as Record<string, unknown>)[keyPaths.get(`${name}/${storeName}`)!];
        const write = async (key: unknown, value: unknown) => {
          fake.onWrite(value);
          check();
          ops.push([storeName, key, structuredClone(value)]);
        };
        return {
          get: async (key: unknown) => { check(); return structuredClone(view(storeName).get(key)); },
          getAll: async () => { check(); return structuredClone([...view(storeName).values()]); },
          getAllKeys: async () => { check(); return [...view(storeName).keys()]; },
          put: async (value: unknown, key?: unknown) => write(keyOf(value, key), value),
          add: async (value: unknown, key?: unknown) => write(keyOf(value, key), value),
          delete: async (key: unknown) => write(key, undefined)
        };
      };
      return {
        abort,
        store: objectStore([stores].flat()[0]),
        objectStore,
        get done() {
          return Promise.resolve().then(() => {
            check();
            aborts.delete(abort);
            for (const [storeName, key, value] of ops.splice(0)) {
              if (value === undefined) table(`${name}/${storeName}`).delete(key);
              else table(`${name}/${storeName}`).set(key, value);
            }
          });
        }
      };
    }
    async function once<T>(storeName: string, run: (store: ReturnType<typeof transaction>['store']) => Promise<T>) {
      const tx = transaction(storeName);
      const result = await run(tx.store);
      await tx.done;
      return result;
    }
    return {
      transaction,
      close: () => { open = false; },
      get: (store: string, key: unknown) => once(store, (rows) => rows.get(key)),
      getAll: (store: string) => once(store, (rows) => rows.getAll()),
      getAllKeys: (store: string) => once(store, (rows) => rows.getAllKeys()),
      put: (store: string, value: unknown, key?: unknown) => once(store, (rows) => rows.put(value, key)),
      add: (store: string, value: unknown, key?: unknown) => once(store, (rows) => rows.add(value, key)),
      delete: (store: string, key: unknown) => once(store, (rows) => rows.delete(key))
    };
  }
  return fake;
}
