/**
 * Lossless vertex indexing for the vehicle models: merges vertices whose attributes are bit for bit
 * identical and writes an indexed `.glb`. Triangles, normals and colors stay exactly the same, and
 * the script refuses to write anything when they would not.
 *
 * Run:
 *   node scripts/indexModel.ts <input.glb> <output.glb>
 *
 * Tests:
 *   npx vitest run test/models.test.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface GltfAccessor {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
  sparse?: unknown;
}

export interface GltfPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
  targets?: unknown;
}

export interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
}

export interface GltfJson {
  meshes: { name?: string; primitives: GltfPrimitive[] }[];
  accessors: GltfAccessor[];
  bufferViews: GltfBufferView[];
  buffers: { byteLength: number; uri?: string }[];
  [key: string]: unknown;
}

export interface Glb {
  json: GltfJson;
  bin: Uint8Array;
}

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const UNSIGNED_BYTE = 5121;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const TRIANGLES = 4;

const COMPONENT_BYTES: Record<number, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};
const TYPE_COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

const align4 = (n: number): number => Math.ceil(n / 4) * 4;

export function readGlb(file: Uint8Array): Glb {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(4, true) !== 2) {
    throw new Error('Not a glTF 2.0 binary file');
  }
  let json: GltfJson | undefined;
  let bin: Uint8Array = new Uint8Array(0);
  for (let offset = 12; offset < file.byteLength; ) {
    const length = view.getUint32(offset, true);
    const kind = view.getUint32(offset + 4, true);
    const chunk = file.subarray(offset + 8, offset + 8 + length);
    if (kind === JSON_CHUNK) json = JSON.parse(new TextDecoder().decode(chunk)) as GltfJson;
    else if (kind === BIN_CHUNK) bin = chunk;
    offset += 8 + length;
  }
  if (!json) throw new Error('The file has no JSON chunk');
  return { json, bin };
}

export function writeGlb({ json, bin }: Glb): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = align4(text.byteLength);
  const binLength = align4(bin.byteLength);
  const file = new Uint8Array(12 + 8 + jsonLength + 8 + binLength);
  const view = new DataView(file.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, file.byteLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, JSON_CHUNK, true);
  file.fill(0x20, 20, 20 + jsonLength);
  file.set(text, 20);
  view.setUint32(20 + jsonLength, binLength, true);
  view.setUint32(24 + jsonLength, BIN_CHUNK, true);
  file.set(bin, 28 + jsonLength);
  return file;
}

/** The raw bytes of every element of an accessor, in order. */
export function readElements({ json, bin }: Glb, index: number): Uint8Array[] {
  const accessor = json.accessors[index];
  const view = accessor && json.bufferViews[accessor.bufferView];
  if (!accessor || !view || accessor.sparse !== undefined) {
    throw new Error(`Unsupported accessor ${index}`);
  }
  const size = elementBytes(accessor);
  const stride = view.byteStride ?? size;
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  return Array.from({ length: accessor.count }, (_, i) =>
    bin.subarray(start + i * stride, start + i * stride + size),
  );
}

/** The vertex number of every triangle corner, whether the primitive is indexed or not. */
export function readCorners(glb: Glb, primitive: GltfPrimitive): number[] {
  if (primitive.indices === undefined) {
    const position = glb.json.accessors[primitive.attributes['POSITION'] ?? -1];
    return Array.from({ length: position?.count ?? 0 }, (_, i) => i);
  }
  const type = glb.json.accessors[primitive.indices]?.componentType;
  return readElements(glb, primitive.indices).map((bytes) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (type === UNSIGNED_BYTE) return view.getUint8(0);
    return type === UNSIGNED_SHORT ? view.getUint16(0, true) : view.getUint32(0, true);
  });
}

function elementBytes(accessor: GltfAccessor): number {
  const size = (COMPONENT_BYTES[accessor.componentType] ?? 0) * (TYPE_COMPONENTS[accessor.type] ?? 0);
  if (size === 0) throw new Error(`Unsupported accessor type ${accessor.type}`);
  return size;
}

export function indexGlb(source: Glb): Glb {
  if ((source.json['images'] as unknown[] | undefined)?.length) {
    throw new Error('Models with images are not supported');
  }
  const accessors: GltfAccessor[] = [];
  const bufferViews: GltfBufferView[] = [];
  const parts: Uint8Array[] = [];
  let binLength = 0;

  function addView(data: Uint8Array, target: number, byteStride?: number): number {
    bufferViews.push({
      buffer: 0,
      byteOffset: binLength,
      byteLength: data.byteLength,
      ...(byteStride !== undefined ? { byteStride } : {}),
      target,
    });
    const padded = new Uint8Array(align4(data.byteLength));
    padded.set(data);
    parts.push(padded);
    binLength += padded.byteLength;
    return bufferViews.length - 1;
  }

  const meshes = source.json.meshes.map((mesh) => ({
    ...mesh,
    primitives: mesh.primitives.map((primitive): GltfPrimitive => {
      if ((primitive.mode ?? TRIANGLES) !== TRIANGLES || primitive.targets !== undefined) {
        throw new Error('Only triangle lists without morph targets are supported');
      }
      const names = Object.keys(primitive.attributes);
      const columns = names.map((name) => readElements(source, primitive.attributes[name]!));

      const kept: number[] = [];
      const seen = new Map<string, number>();
      const indices = readCorners(source, primitive).map((vertex) => {
        const key = columns.map((column) => column[vertex]!.join(',')).join(';');
        let index = seen.get(key);
        if (index === undefined) {
          index = kept.length;
          seen.set(key, index);
          kept.push(vertex);
        }
        return index;
      });

      const attributes: Record<string, number> = {};
      names.forEach((name, column) => {
        const original = source.json.accessors[primitive.attributes[name]!]!;
        const size = elementBytes(original);
        const stride = align4(size);
        const data = new Uint8Array(stride * kept.length);
        kept.forEach((vertex, i) => data.set(columns[column]![vertex]!, i * stride));
        attributes[name] = accessors.length;
        accessors.push({
          bufferView: addView(data, ARRAY_BUFFER, stride === size ? undefined : stride),
          componentType: original.componentType,
          ...(original.normalized ? { normalized: true } : {}),
          count: kept.length,
          type: original.type,
          ...(original.min ? { min: original.min } : {}),
          ...(original.max ? { max: original.max } : {}),
        });
      });

      const short = kept.length <= 0xffff;
      const array = short ? Uint16Array.from(indices) : Uint32Array.from(indices);
      accessors.push({
        bufferView: addView(new Uint8Array(array.buffer), ELEMENT_ARRAY_BUFFER),
        componentType: short ? UNSIGNED_SHORT : UNSIGNED_INT,
        count: indices.length,
        type: 'SCALAR',
      });
      return { ...primitive, attributes, indices: accessors.length - 1 };
    }),
  }));

  const bin = new Uint8Array(binLength);
  let offset = 0;
  for (const part of parts) {
    bin.set(part, offset);
    offset += part.byteLength;
  }
  return {
    json: { ...source.json, meshes, accessors, bufferViews, buffers: [{ byteLength: binLength }] },
    bin,
  };
}

/** Throws unless both files draw the same triangles, with the same normals, colors and materials. */
export function assertSameGeometry(a: Glb, b: Glb): void {
  const fail = (what: string): never => {
    throw new Error(`The models differ: ${what}`);
  };
  for (const key of ['asset', 'scene', 'scenes', 'nodes', 'materials']) {
    if (JSON.stringify(a.json[key]) !== JSON.stringify(b.json[key])) fail(key);
  }
  if (a.json.meshes.length !== b.json.meshes.length) fail('number of meshes');

  a.json.meshes.forEach((mesh, m) => {
    const other = b.json.meshes[m]!;
    if (mesh.name !== other.name || mesh.primitives.length !== other.primitives.length) {
      fail(`mesh ${m}`);
    }
    mesh.primitives.forEach((primitive, p) => {
      const twin = other.primitives[p]!;
      const names = Object.keys(primitive.attributes);
      if (
        primitive.material !== twin.material ||
        names.join() !== Object.keys(twin.attributes).join()
      ) {
        fail(`primitive ${p} of mesh ${m}`);
      }
      const corners = readCorners(a, primitive);
      const twinCorners = readCorners(b, twin);
      if (corners.length !== twinCorners.length) fail(`triangle count in mesh ${m}`);
      for (const name of names) {
        const format = (glb: Glb, index: number): string => {
          const accessor = glb.json.accessors[index]!;
          return `${accessor.componentType} ${accessor.type} ${Boolean(accessor.normalized)}`;
        };
        if (format(a, primitive.attributes[name]!) !== format(b, twin.attributes[name]!)) {
          fail(`format of ${name} in mesh ${m}`);
        }
        const values = readElements(a, primitive.attributes[name]!);
        const twinValues = readElements(b, twin.attributes[name]!);
        corners.forEach((vertex, corner) => {
          const expected = values[vertex]!;
          const actual = twinValues[twinCorners[corner]!];
          if (!actual || expected.some((byte, i) => byte !== actual[i])) {
            fail(`${name} in mesh ${m}`);
          }
        });
      }
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error('Usage: node scripts/indexModel.ts <input.glb> <output.glb>');
    process.exit(1);
  }
  const source = readGlb(readFileSync(input));
  const file = writeGlb(indexGlb(source));
  assertSameGeometry(source, readGlb(file));
  writeFileSync(output, file);
  console.log(`${input}: ${readFileSync(input).byteLength} -> ${file.byteLength} bytes`);
}
