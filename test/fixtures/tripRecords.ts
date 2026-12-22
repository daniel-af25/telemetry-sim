/** The two tables of the saved trips in memory, with the all-or-nothing writes of IndexedDB. */
import type { TripRecords } from '../../src/state/sessionStorage.ts';

export interface MemoryRecords extends TripRecords {
  readonly records: Map<string, unknown>;
  readonly files: Map<string, unknown>;
  /** Thrown by the next writes, like a full disk. */
  writeError: Error | null;
  otherTabChanged(): void;
}

export function createMemoryRecords(): MemoryRecords {
  const records = new Map<string, unknown>();
  const files = new Map<string, unknown>();
  const listeners: Array<() => void> = [];
  return {
    records,
    files,
    writeError: null,
    otherTabChanged: () => listeners.forEach((listener) => listener()),

    readAll: async () => [...records.values()].map((record) => structuredClone(record)),
    read: async (id) => ({ record: structuredClone(records.get(id)), file: files.get(id) }),
    async update(id, change) {
      const { record, file } = change(structuredClone(records.get(id)));
      if (this.writeError) throw this.writeError;
      records.set(id, structuredClone(record));
      if (file) files.set(id, file);
    },
    async remove(id) {
      if (this.writeError) throw this.writeError;
      records.delete(id);
      files.delete(id);
    },
    onOtherTabChange: (listener) => listeners.push(listener),
  };
}
