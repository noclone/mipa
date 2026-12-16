import type { FileKind } from '@mipa/protocol';

export const FILE_ICONS = [
  'anyType',
  'archive',
  'bazel',
  'binaryData',
  'c',
  'config',
  'cpp',
  'Csharp',
  'css',
  'csv',
  'docker',
  'editorConfig',
  'font',
  'gitignore',
  'go',
  'gradle',
  'graphql',
  'groovy',
  'h',
  'html',
  'image',
  'java',
  'javaClass',
  'javaScript',
  'json',
  'jupyter',
  'kotlin',
  'manifest',
  'markdown',
  'microsoftWindows',
  'patch',
  'perl',
  'php',
  'properties',
  'python',
  'rst',
  'ruby',
  'rust',
  'scala',
  'shell',
  'sourceMap',
  'sql',
  'swiftLang',
  'terraform',
  'text',
  'toml',
  'typeScript',
  'vue',
  'xml',
  'xsd',
  'yaml',
] as const;

export const FOLDER_ICONS = [
  'folder',
  'excludeRoot',
  'testRoot',
  'sourceRoot',
  'resourcesRoot',
  'webFolder',
  'logFolder',
  'folderGithub',
] as const;

export type FileIconName = (typeof FILE_ICONS)[number];
export type FolderIconName = (typeof FOLDER_ICONS)[number];
export type EntryIconName = FileIconName | FolderIconName;

const FOLDERS_BY_NAME: ReadonlyMap<string, FolderIconName> = new Map([
  ['test', 'testRoot'],
  ['tests', 'testRoot'],
  ['__tests__', 'testRoot'],
  ['spec', 'testRoot'],
  ['specs', 'testRoot'],
  ['e2e', 'testRoot'],
  ['src', 'sourceRoot'],
  ['resources', 'resourcesRoot'],
  ['public', 'webFolder'],
  ['static', 'webFolder'],
  ['www', 'webFolder'],
  ['log', 'logFolder'],
  ['logs', 'logFolder'],
  ['.github', 'folderGithub'],
]);

const FILES_BY_NAME: ReadonlyMap<string, FileIconName> = new Map([
  ['dockerfile', 'docker'],
  ['containerfile', 'docker'],
  ['.dockerignore', 'docker'],
  ['.gitignore', 'gitignore'],
  ['.gitattributes', 'gitignore'],
  ['.gitmodules', 'gitignore'],
  ['.npmignore', 'gitignore'],
  ['.editorconfig', 'editorConfig'],
  ['makefile', 'config'],
  ['gnumakefile', 'config'],
  ['build', 'bazel'],
  ['workspace', 'bazel'],
  ['license', 'text'],
  ['licence', 'text'],
  ['copying', 'text'],
  ['notice', 'text'],
  ['readme', 'text'],
  ['.bashrc', 'shell'],
  ['.zshrc', 'shell'],
  ['.profile', 'shell'],
]);

const group = <Icon extends string>(icon: Icon, extensions: readonly string[]): [string, Icon][] =>
  extensions.map((extension) => [extension, icon]);

const FILES_BY_EXTENSION: ReadonlyMap<string, FileIconName> = new Map([
  ...group('javaScript', ['js', 'mjs', 'cjs', 'jsx']),
  ...group('typeScript', ['ts', 'mts', 'cts', 'tsx']),
  ...group('vue', ['vue']),
  ...group('json', ['json', 'jsonc', 'json5', 'jsonl']),
  ...group('yaml', ['yaml', 'yml']),
  ...group('toml', ['toml']),
  ...group('markdown', ['md', 'markdown', 'mdx']),
  ...group('rst', ['rst']),
  ...group('text', ['txt', 'log', 'lock']),
  ...group('html', ['html', 'htm', 'xhtml']),
  ...group('css', ['css', 'scss', 'sass', 'less']),
  ...group('xml', ['xml', 'plist', 'xsl', 'xslt']),
  ...group('xsd', ['xsd']),
  ...group('image', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'icns', 'avif', 'tif', 'tiff', 'svg']),
  ...group('font', ['woff', 'woff2', 'ttf', 'otf', 'eot']),
  ...group('archive', ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'jar', 'war', 'deb', 'rpm']),
  ...group('shell', ['sh', 'bash', 'zsh', 'fish', 'ksh']),
  ...group('microsoftWindows', ['ps1', 'psm1', 'bat', 'cmd']),
  ...group('python', ['py', 'pyi', 'pyw']),
  ...group('jupyter', ['ipynb']),
  ...group('rust', ['rs']),
  ...group('go', ['go']),
  ...group('kotlin', ['kt', 'kts']),
  ...group('java', ['java']),
  ...group('javaClass', ['class']),
  ...group('scala', ['scala', 'sc']),
  ...group('groovy', ['groovy', 'gvy']),
  ...group('gradle', ['gradle']),
  ...group('ruby', ['rb', 'gemspec']),
  ...group('php', ['php']),
  ...group('perl', ['pl', 'pm']),
  ...group('swiftLang', ['swift']),
  ...group('c', ['c']),
  ...group('cpp', ['cc', 'cpp', 'cxx', 'c++', 'hpp', 'hh', 'hxx']),
  ...group('h', ['h']),
  ...group('Csharp', ['cs']),
  ...group('sql', ['sql']),
  ...group('graphql', ['graphql', 'gql']),
  ...group('terraform', ['tf', 'tfvars', 'hcl']),
  ...group('bazel', ['bzl', 'bazel']),
  ...group('properties', ['properties']),
  ...group('config', ['ini', 'cfg', 'conf', 'env']),
  ...group('csv', ['csv', 'tsv']),
  ...group('patch', ['patch', 'diff']),
  ...group('sourceMap', ['map']),
  ...group('manifest', ['mf']),
  ...group('docker', ['dockerfile']),
  ...group('binaryData', ['bin', 'exe', 'dll', 'so', 'dylib', 'o', 'a', 'wasm']),
]);

const fileIcon = (name: string): FileIconName => {
  const lower = name.toLowerCase();
  const byName = FILES_BY_NAME.get(lower);
  if (byName !== undefined) {
    return byName;
  }
  if (lower.startsWith('dockerfile.') || lower.startsWith('containerfile.')) {
    return 'docker';
  }
  if (lower === '.env' || lower.startsWith('.env.')) {
    return 'config';
  }
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) {
    return 'anyType';
  }
  return FILES_BY_EXTENSION.get(lower.slice(dot + 1)) ?? 'anyType';
};

const folderIcon = (name: string, ignored: boolean): FolderIconName =>
  ignored ? 'excludeRoot' : (FOLDERS_BY_NAME.get(name.toLowerCase()) ?? 'folder');

export const entryIcon = (name: string, kind: FileKind, ignored: boolean): EntryIconName =>
  kind === 'directory' ? folderIcon(name, ignored) : fileIcon(name);
