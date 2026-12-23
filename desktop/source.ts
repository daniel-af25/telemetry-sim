/**
 * Whether the program to share would be built from exactly what is public: committed, unchanged and
 * on `origin/main`. Anything else could carry private content under a harmless name.
 *
 * Tests:
 *   npx vitest run test/desktop
 */
import { spawnSync } from 'node:child_process';

/** Everything that Vite and the compiler read, also settings that they pick up by name. */
const SOURCES = [
  'src', 'public', 'desktop', 'scripts', 'index.html', 'vite.config.*', 'tsconfig.json', 'package.json',
  'package-lock.json', '.env*', 'postcss.config.*', '.postcssrc*', '.browserslistrc',
];

/** One line per problem. `allowUnpublished` accepts a commit that is not on `origin/main`. */
export function findSourceProblems(root: string, allowUnpublished = false): string[] {
  const git = (...args: string[]) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf-8', windowsHide: true, maxBuffer: 1e8 });
  const lines = (...args: string[]): string[] => {
    const result = git(...args);
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr}`);
    return result.stdout.split(/\r?\n/).filter((line) => line !== '');
  };

  // Said explicitly, because the settings of git can hide new files
  const problems = lines(
    'status', '--porcelain', '--untracked-files=all', '--ignored=matching', '--no-renames', '--', ...SOURCES,
  ).map((line) => `${line.slice(3)}: is not committed as it is`);
  // "S" and small letters mark files whose changes git was told not to report
  for (const line of lines('ls-files', '-v', '--', ...SOURCES)) {
    if (!line.startsWith('H ')) problems.push(`${line.slice(2)}: git does not report its changes`);
  }
  if (!allowUnpublished && git('merge-base', '--is-ancestor', 'HEAD', 'origin/main').status !== 0) {
    problems.push(
      'the commit is not on origin/main, so it may not be public. Run "git fetch" after it was merged, ' +
        'or accept it with --allow-unpublished',
    );
  }
  return problems;
}
