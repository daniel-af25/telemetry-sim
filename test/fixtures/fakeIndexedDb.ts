/**
 * Just enough of IndexedDB for `src/state/sessionStorage.ts`: one database that is versioned,
 * transactions that run their requests in order, and a rollback when one fails or aborts.
 */
type Table = { keyPath: string | null; rows: Map<string, unknown> };
type Callback = ((event: { oldVersion: number }) => void) | null;

export interface FakeIndexedDb {
  factory: IDBFactory;
  tables: Map<string, Table>;
  /** The table where the next writes find no space. */
  fullTable: string | null;
}

export function createFakeIndexedDb(existingVersion = 0): FakeIndexedDb {
  let version = existingVersion;
  const fake: FakeIndexedDb = {
    tables: new Map(),
    fullTable: null,
    factory: { open } as unknown as IDBFactory,
  };

  function transaction(names: string[], mode: string) {
    const before = names.map((name) => new Map(fake.tables.get(name)!.rows));
    const queue: Array<() => void> = [];
    let isOver = false;
    const tx = {
      error: null as unknown,
      oncomplete: null as Callback,
      onabort: null as Callback,
      objectStore(name: string) {
        if (!names.includes(name)) throw new DOMException('not in scope', 'NotFoundError');
        const { rows, keyPath } = fake.tables.get(name)!;
        const write = (change: () => void) => () => {
          if (mode !== 'readwrite') throw new DOMException('read only', 'ReadOnlyError');
          if (fake.fullTable === name) throw new DOMException('full', 'QuotaExceededError');
          change();
        };
        return {
          get: (key: string) => request(() => structuredClone(rows.get(key))),
          getAll: () => request(() => [...rows.values()].map((row) => structuredClone(row))),
          delete: (key: string) => request(write(() => rows.delete(key))),
          put(value: Record<string, unknown>, key?: string) {
            const copy = structuredClone(value);
            return request(write(() => rows.set(keyPath ? String(value[keyPath]) : key!, copy)));
          },
        };
      },
      abort: () => abort(null),
    };

    function abort(error: unknown): void {
      if (isOver) throw new DOMException('finished', 'InvalidStateError');
      isOver = true;
      tx.error = error;
      names.forEach((name, i) => {
        const { rows } = fake.tables.get(name)!;
        rows.clear();
        before[i]!.forEach((row, key) => rows.set(key, row));
      });
      queueMicrotask(() => tx.onabort?.({ oldVersion: 0 }));
    }

    function request(run: () => unknown) {
      if (isOver) throw new DOMException('finished', 'TransactionInactiveError');
      const result = { result: undefined as unknown, onsuccess: null as Callback };
      queue.push(() => {
        try {
          result.result = run();
        } catch (error) {
          abort(error);
          return;
        }
        result.onsuccess?.({ oldVersion: 0 });
      });
      return result;
    }

    function next(): void {
      if (isOver) return;
      const run = queue.shift();
      if (run) {
        run();
        setTimeout(next);
      } else {
        isOver = true;
        tx.oncomplete?.({ oldVersion: 0 });
      }
    }
    setTimeout(next);
    return tx;
  }

  function open(_name: string, wanted: number) {
    const database = {
      transaction,
      close: () => {},
      createObjectStore: (name: string, options?: { keyPath: string }) =>
        fake.tables.set(name, { keyPath: options?.keyPath ?? null, rows: new Map() }),
    };
    const request = {
      result: database,
      error: null as unknown,
      onupgradeneeded: null as Callback,
      onsuccess: null as Callback,
      onerror: null as Callback,
    };
    setTimeout(() => {
      if (wanted < version) {
        request.error = new DOMException('newer', 'VersionError');
        request.onerror?.({ oldVersion: version });
        return;
      }
      const oldVersion = version;
      version = wanted;
      if (oldVersion < wanted) request.onupgradeneeded?.({ oldVersion });
      request.onsuccess?.({ oldVersion });
    });
    return request;
  }

  return fake;
}
