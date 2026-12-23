/**
 * What may be in the Windows program that is shared. Every file has to be one that the repository
 * publishes anyway, or code that Vite made from it, so a private model, a recorded trip or anything
 * else that got in by mistake stops the build. The finished `.exe` is read back and checked as well.
 *
 * Tests:
 *   npx vitest run test/desktop
 */
import { type Files, PACKAGE_MARK, unpackFiles } from './package.ts';

/** What Vite makes. Everything else has to be a known file. */
const BUILT = [/^index\.html$/, /^assets\/[\w-]+(\.[\w-]+)*\.(js|mjs|css|woff2)$/];
const BINARY = /\.(glb|woff2|png)$/;
/** The columns at the start of every LABSIS export. */
const LABSIS_HEADER = /\btimestamp_ms[,;\t]elapsed_s\b/;
/** MapLibre names a map that is not there, which gives nothing away. */
const EMBEDDED_MAP = /sourceMappingURL=data:/;
const USER_FOLDER = /[a-z]:[\\/]+(users|utilizadores)[\\/]+[^\\/\s"']+/i;

export interface Secrets {
  /** Folders of this computer: the user's, and that of the repository. */
  folders: readonly string[];
  /** File names of the local models. */
  modelNames: readonly string[];
}

/** Every way in which code and tools write a folder. */
function spellings(folder: string): string[] {
  const parts = folder.split(/[\\/]+/).filter((part) => part !== '');
  return ['\\', '/', '\\\\'].map((separator) => parts.join(separator).toLowerCase());
}

function findSecrets(text: string, secrets: Secrets): string[] {
  const problems: string[] = [];
  const lower = text.toLowerCase();
  const folder = USER_FOLDER.exec(text)?.[0];
  if (folder) problems.push(`contains a folder of a user: ${folder}`);
  else if (secrets.folders.flatMap(spellings).some((spelling) => lower.includes(spelling))) {
    problems.push('contains a folder of this computer');
  }
  if (lower.includes('local-models')) problems.push('mentions the local models');
  for (const name of secrets.modelNames) {
    if (lower.includes(name.toLowerCase())) problems.push(`mentions the local model ${name}`);
  }
  return problems;
}

/**
 * One line per problem with the files of the shareable version. `published` has the files that must
 * be there without a change: those of `public/` that are in the repository, and Microsoft's license.
 */
export function findFileProblems(files: Files, published: Files, secrets: Secrets): string[] {
  const problems: string[] = [];
  for (const [path, content] of files) {
    const bytes = Buffer.from(content.buffer, content.byteOffset, content.byteLength);
    const original = published.get(path);
    if (original) {
      if (!bytes.equals(original)) problems.push(`${path}: differs from the file in the repository`);
    } else if (!BUILT.some((known) => known.test(path))) {
      problems.push(`${path}: is not a file of the repository`);
    }
    if (path.toLowerCase().endsWith('.map')) problems.push(`${path}: is a source map`);

    if (bytes.toString('latin1', 0, 4) === 'glTF' && !(original && path.endsWith('.glb'))) {
      problems.push(`${path}: is a car model`);
    }
    if (BINARY.test(path)) continue;
    const text = bytes.toString('utf-8');
    const isExample = path.endsWith('.csv') && text.startsWith('# synthetic=true');
    if (path.toLowerCase().endsWith('.csv') && !isExample) {
      problems.push(`${path}: is a CSV file, and not a made-up example`);
    } else if (!isExample && LABSIS_HEADER.test(text)) problems.push(`${path}: contains a trip`);
    if (EMBEDDED_MAP.test(text)) problems.push(`${path}: contains a source map`);
    problems.push(...findSecrets(text, secrets).map((problem) => `${path}: ${problem}`));
  }
  for (const path of published.keys()) if (!files.has(path)) problems.push(`${path}: is missing`);
  if (!files.has('index.html')) problems.push('index.html: is missing');
  return problems;
}

/** The files inside a finished program. */
export function readProgram(program: Buffer): Map<string, Buffer> {
  const start = program.indexOf(PACKAGE_MARK, 0, 'latin1');
  if (start < 0) throw new Error('The program contains no files of the app');
  if (program.includes(PACKAGE_MARK, start + 1, 'latin1')) {
    throw new Error('The program contains more than one package');
  }
  return unpackFiles(program.subarray(start));
}

/** One line per problem with a finished program: its files again, and what is around them. */
export function findProgramProblems(program: Buffer, published: Files, secrets: Secrets): string[] {
  const problems = findFileProblems(readProgram(program), published, secrets);
  // .NET keeps texts in UTF-16, which can start at an even or an odd place
  const texts = [
    program.toString('latin1'),
    program.toString('utf16le'),
    program.subarray(1).toString('utf16le'),
  ];
  for (const text of texts) {
    problems.push(...findSecrets(text, secrets).map((problem) => `the program ${problem}`));
    if (text.includes('TELEMETRY_SIM_TEST_')) problems.push('the program is a test build');
  }
  if (program.includes('glTF\x02\0\0\0', 0, 'latin1')) problems.push('the program contains an unpacked car model');
  return [...new Set(problems)];
}
