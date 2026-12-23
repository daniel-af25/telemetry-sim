/**
 * Privacy check of the built folder, before it is published. Only the files that the app is known to
 * need may be in it, so a recorded trip, a private car model or anything else that got in by mistake
 * stops the publication. It holds no private name or place, because this repository is public.
 *
 * Run after a build:
 *   node scripts/checkPublicBundle.ts [dist]
 *
 * Tests:
 *   npx vitest run test/publicBundle.test.ts
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEMO_TRIPS, makeDemoTrip } from './buildDemoTrip.ts';

/** SHA-256 of the public car models, so that no other model gets out under one of their names. */
export const MODEL_HASHES: Readonly<Record<string, string>> = {
  'models/vehicles/convertible.glb': '38b8486eab93066676a98997258ab9be445d5cc20ccbe89056e9d2d9a7144d26',
  'models/vehicles/coupe.glb': '20d91fd26ecca6c18a75ceb61c4e188f5bc0d4aac8fdba4dd4cad06591676205',
  'models/vehicles/hatchback.glb': '5c9033d3093e6a646586b791a3efe4f7397640fb50e7fb7db3601f1558adafc2',
  'models/vehicles/pickup.glb': '3e44c1aafe09ae92c6f5fb39fad699ba7ad5912ef4478c3714d45a1121b95544',
  'models/vehicles/sedan.glb': '254166717490c9d247517687d16df10ab013ebda3601f86cf67fb2d32c23ae86',
  'models/vehicles/suv.glb': 'c525aa681781a985349384ce8fc4d2addaf0d7f99de5b2994ce91242851f3a38',
  'models/vehicles/van.glb': 'af44335e455ba2e5cd484fcdf1eaf18e8d7823931e5dc4db71deccc676d3f98a',
  'models/vehicles/wagon.glb': '00beacc07ae9a2f4ad3ca7c9415d9dc759da8f03110f68de8d15ab88c2b3b0ed',
};

/** Besides the example trips and the car models. */
const EXPECTED = [
  /^index\.html$/,
  /^favicon\.svg$/,
  /^assets\/[\w-]+(\.[\w-]+)*\.(js|mjs|css|woff2)$/,
  /^data\/vehicles\.index\.json$/,
  /^fonts\/LICENSE-(Inter|Orbitron)\.txt$/,
  /^models\/(CREDITS\.md|manifest\.json)$/,
];
const PRIVATE_FOLDER = /(^|\/)(local-models|tmp)(\/|$)/i;
const MODEL = /\.(glb|gltf|obj|fbx|stl|blend|usdz?)$/i;
const WOFF2_SIGNATURE = 'wOF2';
/** What a trip looks like as text. The quotes may be escaped, as in JSON inside a script. */
const TRIP_DATA = [
  // The start of every LABSIS export
  /\btimestamp_ms[\\"'`]*\s*[,;\t]\s*[\\"'`]*elapsed_s\b/,
  // One of its columns with a number, or a list of numbers
  /\b(timestamp_ms|elapsed_s|speed_kmh|heading_deg|accel_[a-z_]+_g|gyro_[xyz]_dps|kamm_index)[\\"'`]*\s*:\s*\[?\s*[\\"'`]*-?\d/,
  // A coordinate that is precise enough for a place
  /\b(lat|lon|lng|latitude|longitude)[\\"'`]*\s*:\s*\[?\s*[\\"'`]*-?\d+\.\d{4,}/i,
];
/** MapLibre names a map that is not there, which gives nothing away. */
const EMBEDDED_MAP = /sourceMappingURL=data:/;

/** One line per problem. Empty when the folder may be published. */
export function findProblems(directory: string): string[] {
  if (!existsSync(join(directory, 'index.html'))) return [`${directory} is not a build: it has no index.html`];

  const problems: string[] = [];
  const examples = new Map(DEMO_TRIPS.map((trip) => [`demo/${trip.fileName}`, trip]));

  for (const name of readdirSync(directory, { recursive: true, encoding: 'utf-8' }).sort()) {
    const path = name.replaceAll('\\', '/');
    const entry = lstatSync(join(directory, name));
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) {
      problems.push(`${path}: a link, whose target is not checked`);
      continue;
    }
    const example = examples.get(path);
    if (PRIVATE_FOLDER.test(path)) problems.push(`${path}: from a private folder`);
    else if (/\.map$/i.test(path)) problems.push(`${path}: a source map`);
    else if (/\.csv$/i.test(path) && !example) problems.push(`${path}: a CSV file that is not a known example`);
    else if (MODEL.test(path) && !MODEL_HASHES[path]) {
      problems.push(`${path}: a car model that is not one of the public ones`);
    } else if (!example && !MODEL_HASHES[path] && !EXPECTED.some((known) => known.test(path))) {
      problems.push(`${path}: not a file that the app needs`);
    }

    const content = readFileSync(join(directory, name));
    if (example) {
      examples.delete(path);
      if (!content.equals(Buffer.from(makeDemoTrip(example).csv))) {
        problems.push(`${path}: differs from what scripts/buildDemoTrip.ts makes`);
      }
    } else if (MODEL_HASHES[path]) {
      if (createHash('sha256').update(content).digest('hex') !== MODEL_HASHES[path]) {
        problems.push(`${path}: not the public car model of this name`);
      }
    } else {
      // Also of a font, which may be something else under that name
      const text = content.toString('latin1');
      if (/\.woff2$/i.test(path) && !text.startsWith(WOFF2_SIGNATURE)) problems.push(`${path}: not a font`);
      if (TRIP_DATA.some((pattern) => pattern.test(text))) problems.push(`${path}: contains a recorded trip`);
      if (EMBEDDED_MAP.test(text)) problems.push(`${path}: contains a source map`);
      if (text.includes('local-models')) problems.push(`${path}: mentions the private car models`);
    }
  }
  for (const path of examples.keys()) problems.push(`${path}: is missing`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = resolve(process.argv[2] ?? 'dist');
  const problems = findProblems(directory);
  if (problems.length > 0) {
    console.error(`This folder must not be published:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(`Privacy check passed: ${directory}`);
  }
}
