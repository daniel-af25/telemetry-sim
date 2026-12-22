/**
 * Trips saved in the browser: the original CSV text, compressed, and what the user set for the trip.
 * Results are not stored, except for a small preview that the list shows as such: a trip that is
 * opened again is graded again.
 *
 * `TripStorage` is what the app uses. It works on `TripRecords`, which is IndexedDB in the browser
 * and a map in the tests.
 *
 * Tests:
 *   npx vitest run test/sessionStorage.test.ts
 */
import type { CalibrationMode } from '../core/calibration.ts';
import type { TripMode } from '../core/types.ts';
import type { TripChoices } from './tripRequests.ts';

/**
 * Format of one saved trip. A change that older code cannot read raises it, and `readRecord` then
 * has to accept the older formats too.
 */
const RECORD_FORMAT = 1;
export const MAX_NAME_LENGTH = 80;

/** What the list shows without opening the trip, as it was when the trip was saved. */
export interface TripPreview {
  /** `null` when the CSV has no absolute time. */
  recordedAtMs: number | null;
  durationSec: number;
  distanceKm: number;
  carName: string;
  /** `null` without a grade. */
  grade: { score: number; letter: string; scoringVersion: string } | null;
  /** The settings behind the grade. They belong to the app, so opening the trip keeps the current ones. */
  tripMode: TripMode;
  surfaceGrip: number;
  calibrationMode: CalibrationMode;
}

export interface TripToSave extends TripChoices {
  csvText: string;
  name: string;
  preview: TripPreview;
}

export interface SavedTripInfo extends TripChoices {
  id: string;
  name: string;
  savedAtMs: number;
  /** Size of the compressed CSV. */
  storedBytes: number;
  preview: TripPreview;
}

/** A trip that cannot be read is listed too, so that it can be deleted. */
export type SavedTripEntry =
  | { id: string; info: SavedTripInfo; problem: null }
  | { id: string; info: null; problem: 'damaged' | 'newer' };

export interface TripStorage {
  /** The latest saved first. */
  list(): Promise<SavedTripEntry[]>;
  load(id: string): Promise<SavedTripInfo & { csvText: string }>;
  /** A trip that is already there keeps its name and gets the new choices and preview. */
  save(trip: TripToSave): Promise<{ id: string; isNew: boolean }>;
  rename(id: string, name: string): Promise<void>;
  /** Removes everything about the trip. */
  remove(id: string): Promise<void>;
  /** Another tab changed the saved trips. */
  onOtherTabChange(listener: () => void): void;
}

/** An error whose message is meant for the user. */
export class TripStorageError extends Error {}

const DAMAGED =
  'Esta viagem está danificada e não pode ser aberta. Podes voltar a guardá-la a partir do CSV.';
const NEWER =
  'Esta viagem foi guardada por uma versão mais recente da aplicação. Recarrega a página.';
const GONE = 'Esta viagem já não está guardada. Pode ter sido apagada noutro separador.';

export function describeStorageError(error: unknown): string {
  if (error instanceof TripStorageError) return error.message;
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  switch (name) {
    case 'QuotaExceededError':
      return 'Não há espaço para guardar a viagem. Apaga viagens guardadas ou liberta espaço no disco.';
    case 'VersionError':
      return 'As viagens guardadas são de uma versão mais recente da aplicação. Recarrega a página.';
    case 'SecurityError':
    case 'InvalidStateError':
      return 'O browser não permite guardar dados neste site, por exemplo numa janela privada.';
    default:
      return 'O browser não conseguiu aceder às viagens guardadas. Tenta de novo.';
  }
}

/** The name as it is stored, or `null` when nothing is left of it. */
export function cleanTripName(text: string): string | null {
  const name = text.replace(/\s+/g, ' ').trim();
  // Counted in characters, so that an emoji is never cut in half
  return name === '' ? null : [...name].slice(0, MAX_NAME_LENGTH).join('').trim();
}

/** The same text always gives the same id, also in another tab, so a trip is never saved twice. */
export async function tripId(csvText: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(csvText));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function transform(
  data: BlobPart,
  through: CompressionStream | DecompressionStream,
): Promise<ArrayBuffer> {
  return new Response(new Blob([data]).stream().pipeThrough(through)).arrayBuffer();
}

export function compressText(text: string): Promise<ArrayBuffer> {
  return transform(text, new CompressionStream('gzip'));
}

export async function decompressText(data: ArrayBuffer): Promise<string> {
  const bytes = await transform(data, new DecompressionStream('gzip'));
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/** What is stored next to the compressed CSV. */
type TripRecord = SavedTripInfo & { format: number };

/** Two tables, both keyed by trip id. Every method is one transaction over both. */
export interface TripRecords {
  readAll(): Promise<unknown[]>;
  read(id: string): Promise<{ record: unknown; file: unknown }>;
  /**
   * Writes what `change` returns for the current record, which is `undefined` for a new trip. The
   * file stays as it is without a new one. Nothing is written when `change` throws.
   */
  update(
    id: string,
    change: (record: unknown) => { record: object; file?: ArrayBuffer },
  ): Promise<void>;
  remove(id: string): Promise<void>;
  onOtherTabChange(listener: () => void): void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPreview(value: unknown): value is TripPreview {
  if (!isObject(value)) return false;
  const { recordedAtMs, grade } = value;
  return (
    (recordedAtMs === null || Number.isFinite(recordedAtMs)) &&
    Number.isFinite(value['durationSec']) &&
    Number.isFinite(value['distanceKm']) &&
    typeof value['carName'] === 'string' &&
    (grade === null ||
      (isObject(grade) &&
        Number.isFinite(grade['score']) &&
        typeof grade['letter'] === 'string' &&
        typeof grade['scoringVersion'] === 'string')) &&
    typeof value['tripMode'] === 'string' &&
    Number.isFinite(value['surfaceGrip']) &&
    typeof value['calibrationMode'] === 'string'
  );
}

function isRecord(value: Record<string, unknown>): value is TripRecord & Record<string, unknown> {
  const { vehicle, payloadKg } = value;
  return (
    typeof value['name'] === 'string' &&
    Number.isFinite(value['savedAtMs']) &&
    Number.isFinite(value['storedBytes']) &&
    (vehicle === null ||
      (isObject(vehicle) &&
        Number.isFinite(vehicle['id']) &&
        typeof vehicle['name'] === 'string')) &&
    (payloadKg === null || (Number.isFinite(payloadKg) && Number(payloadKg) >= 0)) &&
    isPreview(value['preview'])
  );
}

function readRecord(id: string, value: unknown): SavedTripEntry {
  if (isObject(value)) {
    const { format } = value;
    if (typeof format === 'number' && format > RECORD_FORMAT) {
      return { id, info: null, problem: 'newer' };
    }
    if (format === RECORD_FORMAT && isRecord(value)) {
      const { name, savedAtMs, storedBytes, vehicle, payloadKg, preview } = value;
      const info = { id, name, savedAtMs, storedBytes, vehicle, payloadKg, preview };
      return { id, info, problem: null };
    }
  }
  return { id, info: null, problem: 'damaged' };
}

/** Throws the reason when the trip is missing or cannot be read. */
function readInfo(id: string, record: unknown): SavedTripInfo {
  if (record === undefined) throw new TripStorageError(GONE);
  const { info, problem } = readRecord(id, record);
  if (info) return info;
  throw new TripStorageError(problem === 'newer' ? NEWER : DAMAGED);
}

export function createTripStorage(
  records: TripRecords,
  now: () => number = Date.now,
): TripStorage {
  return {
    async list() {
      const entries = (await records.readAll()).flatMap((record) =>
        isObject(record) && typeof record['id'] === 'string'
          ? [readRecord(record['id'], record)]
          : [],
      );
      return entries.sort((a, b) => (b.info?.savedAtMs ?? 0) - (a.info?.savedAtMs ?? 0));
    },

    async load(id) {
      const { record, file } = await records.read(id);
      const info = readInfo(id, record);
      let csvText: string | null = null;
      try {
        if (file instanceof ArrayBuffer) csvText = await decompressText(file);
      } catch {
        // Reported below, like a text that has changed
      }
      if (csvText === null || (await tripId(csvText)) !== id) throw new TripStorageError(DAMAGED);
      return { ...info, csvText };
    },

    async save({ csvText, name, vehicle, payloadKg, preview }) {
      const [id, file] = await Promise.all([tripId(csvText), compressText(csvText)]);
      let isNew = true;
      await records.update(id, (current) => {
        const existing = current === undefined ? null : readRecord(id, current);
        // Older code must not replace what it cannot read. A damaged trip is repaired.
        if (existing?.problem === 'newer') throw new TripStorageError(NEWER);
        isNew = current === undefined;
        const record: TripRecord = {
          format: RECORD_FORMAT,
          id,
          name: existing?.info?.name ?? cleanTripName(name) ?? 'Viagem',
          savedAtMs: existing?.info?.savedAtMs ?? now(),
          storedBytes: file.byteLength,
          vehicle,
          payloadKg,
          preview,
        };
        return { record, file };
      });
      return { id, isNew };
    },

    async rename(id, text) {
      const name = cleanTripName(text);
      if (name === null) throw new TripStorageError('O nome não pode ficar vazio.');
      await records.update(id, (current) => {
        const record: TripRecord = { ...readInfo(id, current), format: RECORD_FORMAT, name };
        return { record };
      });
    },

    remove: (id) => records.remove(id),
    onOtherTabChange: (listener) => records.onOtherTabChange(listener),
  };
}

// ---------------------------------------------------------------------------
// IndexedDB
// ---------------------------------------------------------------------------

const DATABASE = 'telemetry-sim-trips';
/** Raised when the tables change, with the upgrade in `onupgradeneeded`. */
const DATABASE_VERSION = 1;
/** Apart from the files, so that listing the trips never reads a CSV. */
const RECORD_TABLE = 'trips';
const FILE_TABLE = 'files';

function createIndexedDbRecords(factory: IDBFactory): TripRecords {
  let connection: Promise<IDBDatabase> | null = null;
  const channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(DATABASE);

  function connect(): Promise<IDBDatabase> {
    if (connection) return connection;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE, DATABASE_VERSION);
      request.onupgradeneeded = (event) => {
        if (event.oldVersion < 1) {
          request.result.createObjectStore(RECORD_TABLE, { keyPath: 'id' });
          request.result.createObjectStore(FILE_TABLE);
        }
      };
      request.onblocked = () =>
        reject(new TripStorageError('Fecha os outros separadores da aplicação e tenta de novo.'));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        // A tab with a newer version must not wait for this one. The next access opens it again.
        database.onversionchange = () => {
          database.close();
          connection = null;
        };
        database.onclose = () => {
          connection = null;
        };
        resolve(database);
      };
    });
    connection = opening;
    opening.catch(() => {
      if (connection === opening) connection = null;
    });
    return opening;
  }

  /** Resolves once everything is written. `work` returns how to read its result. */
  async function run<T>(
    mode: IDBTransactionMode,
    work: (records: IDBObjectStore, files: IDBObjectStore, fail: (error: unknown) => void) => () => T,
  ): Promise<T> {
    const database = await connect();
    const result = await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction([RECORD_TABLE, FILE_TABLE], mode);
      let failure: unknown;
      transaction.onabort = () => reject(failure ?? transaction.error);
      const getResult = work(
        transaction.objectStore(RECORD_TABLE),
        transaction.objectStore(FILE_TABLE),
        (error) => {
          failure = error;
          transaction.abort();
        },
      );
      transaction.oncomplete = () => resolve(getResult());
    });
    if (mode === 'readwrite') channel?.postMessage(null);
    return result;
  }

  return {
    readAll: () =>
      run<unknown[]>('readonly', (records) => {
        const request = records.getAll();
        return () => request.result;
      }),

    read: (id) =>
      run('readonly', (records, files) => {
        const record = records.get(id);
        const file = files.get(id);
        return () => ({ record: record.result as unknown, file: file.result as unknown });
      }),

    update: (id, change) =>
      run('readwrite', (records, files, fail) => {
        const current = records.get(id);
        current.onsuccess = () => {
          try {
            const { record, file } = change(current.result);
            records.put(record);
            if (file) files.put(file, id);
          } catch (error) {
            fail(error);
          }
        };
        return () => undefined;
      }),

    remove: (id) =>
      run('readwrite', (records, files) => {
        records.delete(id);
        files.delete(id);
        return () => undefined;
      }),

    onOtherTabChange(listener) {
      channel?.addEventListener('message', listener);
    },
  };
}

/** `null` when the browser lacks something that saving needs. */
export function createBrowserTripStorage(): TripStorage | null {
  try {
    // Reading `indexedDB` can throw when the browser blocks the data of the site, and `crypto.subtle`
    // only exists on https and localhost
    const factory = globalThis.indexedDB as IDBFactory | undefined;
    const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined;
    if (!factory || !subtle || typeof CompressionStream === 'undefined') return null;
    return createTripStorage(createIndexedDbRecords(factory));
  } catch {
    return null;
  }
}
