// A small key-value wrapper around IndexedDB. What goes in is already encrypted by the caller.
export function openStore<S extends string>(name: string, version: number, stores: readonly S[]) {
  let conn: Promise<IDBDatabase> | null = null;
  const connect = () =>
    (conn ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, version);
      req.onupgradeneeded = () => {
        // A new version means a new format: old copies can't be read, and come back with the next sync.
        for (const s of Array.from(req.result.objectStoreNames)) req.result.deleteObjectStore(s);
        for (const s of stores) req.result.createObjectStore(s);
      };
      req.onsuccess = () => {
        // iOS can drop the connection while the app sleeps; open a new one next time.
        req.result.onclose = () => (conn = null);
        req.result.onversionchange = () => {
          req.result.close();
          conn = null;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    }).catch((err) => {
      conn = null;
      throw err;
    }));

  async function run<T>(store: S, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const attempt = async () => {
      const t = (await connect()).transaction(store, mode);
      return new Promise<T>((resolve, reject) => {
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req.result);
        t.onabort = t.onerror = () => reject(t.error ?? req.error);
      });
    };
    try {
      return await attempt();
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "InvalidStateError")) throw err;
      conn = null;
      return attempt();
    }
  }

  return {
    get: <T>(store: S, key: string) => run<T | undefined>(store, "readonly", (s) => s.get(key)),
    keys: async (store: S) => (await run(store, "readonly", (s) => s.getAllKeys())) as string[],
    put: (store: S, key: string, value: unknown) => run(store, "readwrite", (s) => s.put(value, key)),
    del: (store: S, key: string) => run(store, "readwrite", (s) => s.delete(key)),
    clear: (store: S) => run(store, "readwrite", (s) => s.clear()),
  };
}
