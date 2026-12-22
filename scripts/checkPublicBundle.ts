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
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEMO_TRIPS, makeDemoTrip } from './buildDemoTrip.ts';

const MANIFEST_URL = new URL('../public/models/manifest.json', import.meta.url);

/** Besides the example trips and the models of the public manifest. */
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
const BINARY = /\.(woff2|glb)$/i;
/** The columns at the start of every LABSIS export, wherever they are. */
const LABSIS_HEADER = /\btimestamp_ms[,;\t]elapsed_s\b/;
/** MapLibre names a map that is not there, which gives nothing away. */
const EMBEDDED_MAP = /sourceMappingURL=data:/;

/** One line per problem. Empty when the folder may be published. */
export function findProblems(directory: string): string[] {
  if (!existsSync(join(directory, 'index.html'))) return [`${directory} is not a build: it has no index.html`];

  const problems: string[] = [];
  const { models } = JSON.parse(readFileSync(MANIFEST_URL, 'utf-8')) as { models: { file: string }[] };
  const publicModels = new Set(models.map(({ file }) => `models/${file}`));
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
    else if (MODEL.test(path) && !publicModels.has(path)) {
      problems.push(`${path}: a car model that is not in the public manifest`);
    } else if (!example && !publicModels.has(path) && !EXPECTED.some((known) => known.test(path))) {
      problems.push(`${path}: not a file that the app needs`);
    }

    const content = readFileSync(join(directory, name));
    if (example) {
      examples.delete(path);
      if (!content.equals(Buffer.from(makeDemoTrip(example).csv))) {
        problems.push(`${path}: differs from what scripts/buildDemoTrip.ts makes`);
      }
    } else if (!BINARY.test(path)) {
      const text = content.toString('utf-8');
      if (LABSIS_HEADER.test(text)) problems.push(`${path}: contains a recorded trip`);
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
