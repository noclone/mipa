export type CodeKind = 'source' | 'test' | 'generated';

const GENERATED_DIRECTORY =
  /(^|\/)(__generated__|__pycache__|\.next|\.nuxt|coverage|dist|generated|node_modules|vendor)\//i;

const LOCKFILES = new Set([
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'composer.lock',
  'flake.lock',
  'gemfile.lock',
  'go.sum',
  'gradle.lockfile',
  'mix.lock',
  'npm-shrinkwrap.json',
  'package-lock.json',
  'packages.lock.json',
  'pipfile.lock',
  'pnpm-lock.yaml',
  'poetry.lock',
  'pubspec.lock',
  'uv.lock',
  'yarn.lock',
]);

const GENERATED_SUFFIX =
  /(\.generated\.[^./]+|\.designer\.[^./]+|[._](pb|pb2|pb2_grpc)\.[^/]+|[._]gen\.[^./]+|_generated\.[^./]+|\.g\.dart|\.freezed\.dart|\.min\.(js|css|mjs)|\.(js|css|mjs)\.map|\.snap)$/i;

const TEST_DIRECTORY = /(^|\/)(__mocks__|__snapshots__|__tests__|cypress|e2e|spec|test|tests|testdata)\//i;

const TEST_SUFFIX =
  /(\.test\.[^./]+|\.spec\.[^./]+|[-_](test|spec)s?\.[^./]+|(^|\/)test_[^/]*\.py|(^|\/)conftest\.py|\.snap)$/i;

const TEST_CLASS = /(Test|Tests|Spec)\.(java|kt|kts|scala|groovy|cs|swift|php|rb)$/;

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).toLowerCase();

export const codeKind = (path: string): CodeKind => {
  if (GENERATED_DIRECTORY.test(path) || LOCKFILES.has(baseName(path)) || GENERATED_SUFFIX.test(path)) {
    return 'generated';
  }
  return TEST_DIRECTORY.test(path) || TEST_SUFFIX.test(path) || TEST_CLASS.test(path) ? 'test' : 'source';
};
