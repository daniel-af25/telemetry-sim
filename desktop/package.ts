/**
 * The one block of data with all files of the app that is put into the Windows program.
 * `desktop/BuiltInFiles.cs` reads it: 8 bytes `TSIMPAK1`, the number of files, the start of the data,
 * then for each file its name, content type, offset, packed length and length, then the packed files.
 *
 * Tests:
 *   npx vitest run test/desktop
 */
import { gunzipSync, gzipSync } from 'node:zlib';

export type Files = ReadonlyMap<string, Uint8Array>;

export const PACKAGE_MARK = 'TSIMPAK1';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  css: 'text/css; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  glb: 'model/gltf-binary',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  woff2: 'font/woff2',
};

/** Browsers refuse modules, workers and styles of another type, so an unknown one stops the build. */
export function contentTypeOf(path: string): string {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  const type = Object.hasOwn(CONTENT_TYPES, extension) ? CONTENT_TYPES[extension] : undefined;
  if (!type) throw new Error(`${path}: add the content type of this file to desktop/package.ts`);
  return type;
}

/** Names are looked up as they are, so only plain ones are accepted: `folder/file.ext`. */
function checkName(path: string): void {
  if (path.split('/').some((part) => !/^[\w-][\w.-]*$/.test(part))) {
    throw new Error(`${path}: not a plain file name`);
  }
}

export function packFiles(files: Files): Buffer {
  const index: Buffer[] = [];
  const data: Buffer[] = [];
  let offset = 0;
  const text = (value: string): Buffer => {
    const bytes = Buffer.from(value, 'utf-8');
    const length = Buffer.alloc(2);
    length.writeUInt16LE(bytes.length);
    return Buffer.concat([length, bytes]);
  };

  for (const [path, content] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    checkName(path);
    const packed = gzipSync(content, { level: 9 });
    const numbers = Buffer.alloc(12);
    numbers.writeInt32LE(offset, 0);
    numbers.writeInt32LE(packed.length, 4);
    numbers.writeInt32LE(content.length, 8);
    index.push(text(path), text(contentTypeOf(path)), numbers);
    data.push(packed);
    offset += packed.length;
  }

  const head = Buffer.alloc(16);
  head.write(PACKAGE_MARK, 'latin1');
  head.writeInt32LE(files.size, 8);
  head.writeInt32LE(16 + Buffer.concat(index).length, 12);
  return Buffer.concat([head, ...index, ...data]);
}

/** Reads the package back, also out of the middle of a finished program. */
export function unpackFiles(bytes: Buffer): Map<string, Buffer> {
  if (bytes.toString('latin1', 0, 8) !== PACKAGE_MARK) throw new Error('This is not a package');
  const count = bytes.readInt32LE(8);
  const dataStart = bytes.readInt32LE(12);
  let position = 16;
  const text = (): string => {
    const start = position + 2;
    position = start + bytes.readUInt16LE(position);
    return bytes.toString('utf-8', start, position);
  };

  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const path = text();
    text(); // The content type
    const start = dataStart + bytes.readInt32LE(position);
    const content = gunzipSync(bytes.subarray(start, start + bytes.readInt32LE(position + 4)));
    if (content.length !== bytes.readInt32LE(position + 8)) throw new Error(`${path}: is damaged`);
    position += 12;
    files.set(path, content);
  }
  return files;
}
