import { createHash } from 'node:crypto';
import { type Dirent, type FSWatcher, watch as watchDirectory } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  FILE_SEARCH_LIMIT,
  type FileContent,
  type FileEntry,
  type FileKind,
  type FileMatch,
  FileVersion,
  type FileWriteOutcome,
  joinRelativePath,
  MAX_FILE_IMAGE_BYTES,
  MAX_FILE_TEXT_BYTES,
  type ProjectId,
  parentRelativePath,
  type RelativePath,
} from '@mipa/protocol';
import { CommandError } from './errors';
import { type FileIndex, gitFileIndex } from './file-index';
import { isBinary } from './git-status';
import type { Workspace } from './workspace';

export interface FilesClient {
  changed(projectId: ProjectId, path: RelativePath): void;
  contentChanged(projectId: ProjectId, path: RelativePath): void;
}

export interface FileSearch {
  readonly matches: FileMatch[];
  readonly truncated: boolean;
}

export interface FileService {
  list(projectId: ProjectId, directory: RelativePath): Promise<FileEntry[]>;
  find(projectId: ProjectId, query: string): Promise<FileSearch>;
  read(projectId: ProjectId, file: RelativePath): Promise<FileContent>;
  write(projectId: ProjectId, file: RelativePath, text: string, version: FileVersion | null): Promise<FileWriteOutcome>;
  watch(
    client: FilesClient,
    projectId: ProjectId | null,
    directories: readonly RelativePath[],
    files?: readonly RelativePath[],
  ): void;
  unwatchAll(client: FilesClient): void;
  dispose(): void;
}

export interface FileServiceOptions {
  readonly index?: FileIndex;
  readonly debounceMs?: number;
}

type WatchedKind = 'directory' | 'file';

interface Watched {
  readonly projectId: ProjectId;
  readonly kind: WatchedKind;
  readonly path: RelativePath;
  readonly clients: Set<FilesClient>;
  watcher: FSWatcher | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const HIDDEN_NAMES = new Set(['.git']);

const IGNORE_FILE = '.gitignore';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const compareEntries = (left: FileEntry, right: FileEntry): number =>
  left.kind === right.kind
    ? collator.compare(left.name, right.name) || left.name.localeCompare(right.name)
    : left.kind === 'directory'
      ? -1
      : 1;

const kindOf = async (directory: string, name: string, isDirectory: boolean, isLink: boolean): Promise<FileKind> => {
  if (isDirectory) {
    return 'directory';
  }
  if (!isLink) {
    return 'file';
  }
  try {
    return (await stat(path.join(directory, name))).isDirectory() ? 'directory' : 'file';
  } catch {
    return 'file';
  }
};

const baseName = (file: RelativePath): string => file.slice(file.lastIndexOf('/') + 1);

const ancestorsOf = (file: RelativePath): RelativePath[] => {
  const segments = file.split('/');
  return segments.slice(0, -1).map((_, position) => segments.slice(0, position + 1).join('/'));
};

const keyOf = (projectId: ProjectId, kind: WatchedKind, target: RelativePath): string =>
  `${projectId}\0${kind}\0${target}`;

const IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['ico', 'image/x-icon'],
  ['avif', 'image/avif'],
]);

const imageType = (file: RelativePath): string | undefined => {
  const name = baseName(file).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? undefined : IMAGE_TYPES.get(name.slice(dot + 1));
};

const versionOf = (bytes: Uint8Array): FileVersion =>
  FileVersion.parse(createHash('sha256').update(bytes).digest('hex'));

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const decodeText = (bytes: Uint8Array): string | null => {
  if (isBinary(bytes)) {
    return null;
  }
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
};

const isMissing = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

export class FileManager implements FileService {
  readonly #workspace: Workspace;
  readonly #index: FileIndex;
  readonly #debounceMs: number;
  readonly #watched = new Map<string, Watched>();
  readonly #subscriptions = new Map<FilesClient, Set<string>>();

  constructor(workspace: Workspace, options: FileServiceOptions = {}) {
    this.#workspace = workspace;
    this.#index = options.index ?? gitFileIndex;
    this.#debounceMs = options.debounceMs ?? 100;
  }

  async list(projectId: ProjectId, directory: RelativePath): Promise<FileEntry[]> {
    const root = this.#root(projectId);
    const absolute = path.join(root, directory);
    let dirents: Dirent[];
    try {
      dirents = await readdir(absolute, { withFileTypes: true });
    } catch {
      throw new CommandError('not_found', `${directory === '' ? 'the project root' : directory} cannot be read`);
    }
    const visible = dirents.filter((dirent) => !HIDDEN_NAMES.has(dirent.name));
    const kinds = await Promise.all(
      visible.map((dirent) => kindOf(absolute, dirent.name, dirent.isDirectory(), dirent.isSymbolicLink())),
    );
    const ignored = await this.#index.ignored(
      root,
      visible.map((dirent) => joinRelativePath(directory, dirent.name)),
    );
    return visible
      .map(
        (dirent, position): FileEntry => ({
          name: dirent.name,
          kind: kinds[position] ?? 'file',
          ignored: ignored.has(joinRelativePath(directory, dirent.name)),
        }),
      )
      .sort(compareEntries);
  }

  async find(projectId: ProjectId, query: string): Promise<FileSearch> {
    const root = this.#root(projectId);
    const needle = query.trim().toLowerCase();
    const files = await this.#index.files(root);
    const directories = new Set(files.flatMap(ancestorsOf));
    const matches = [
      ...[...directories].map((path): FileMatch => ({ path, kind: 'directory' })),
      ...files.map((path): FileMatch => ({ path, kind: 'file' })),
    ]
      .filter((match) => baseName(match.path).toLowerCase().includes(needle))
      .sort((left, right) => collator.compare(left.path, right.path) || left.path.localeCompare(right.path));
    return { matches: matches.slice(0, FILE_SEARCH_LIMIT), truncated: matches.length > FILE_SEARCH_LIMIT };
  }

  async read(projectId: ProjectId, file: RelativePath): Promise<FileContent> {
    const absolute = path.join(this.#root(projectId), file);
    const info = await stat(absolute).catch(() => null);
    if (info === null || !info.isFile()) {
      throw new CommandError('not_found', `${file} is not a file`);
    }
    const mediaType = imageType(file);
    if (info.size > (mediaType === undefined ? MAX_FILE_TEXT_BYTES : MAX_FILE_IMAGE_BYTES)) {
      return { kind: 'tooLarge', size: info.size };
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(absolute);
    } catch {
      throw new CommandError('not_found', `${file} cannot be read`);
    }
    if (mediaType !== undefined) {
      return { kind: 'image', mediaType, data: bytes.toString('base64') };
    }
    const text = decodeText(bytes);
    return text === null ? { kind: 'binary' } : { kind: 'text', text, version: versionOf(bytes) };
  }

  async write(
    projectId: ProjectId,
    file: RelativePath,
    text: string,
    version: FileVersion | null,
  ): Promise<FileWriteOutcome> {
    if (file === '') {
      throw new CommandError('invalid_params', 'the project root is not a file');
    }
    const absolute = path.join(this.#root(projectId), file);
    if (version !== null) {
      let current: Buffer;
      try {
        current = await readFile(absolute);
      } catch (error) {
        if (isMissing(error)) {
          return { kind: 'changedOnDisk' };
        }
        throw new CommandError('not_found', `${file} cannot be read`);
      }
      if (versionOf(current) !== version) {
        return { kind: 'changedOnDisk' };
      }
    }
    const bytes = Buffer.from(text, 'utf8');
    try {
      await writeFile(absolute, bytes);
    } catch (error) {
      throw new CommandError(
        'not_found',
        `${file} cannot be written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { kind: 'saved', version: versionOf(bytes) };
  }

  watch(
    client: FilesClient,
    projectId: ProjectId | null,
    directories: readonly RelativePath[],
    files: readonly RelativePath[] = [],
  ): void {
    if (projectId !== null) {
      this.#root(projectId);
    }
    const targets: [WatchedKind, RelativePath][] =
      projectId === null
        ? []
        : [
            ...directories.map((directory): [WatchedKind, RelativePath] => ['directory', directory]),
            ...files.map((file): [WatchedKind, RelativePath] => ['file', file]),
          ];
    const wanted = new Set(projectId === null ? [] : targets.map(([kind, target]) => keyOf(projectId, kind, target)));
    for (const key of this.#subscriptions.get(client) ?? []) {
      if (!wanted.has(key)) {
        this.#release(key, client);
      }
    }
    if (projectId !== null) {
      for (const [kind, target] of targets) {
        this.#acquire(projectId, kind, target, client);
      }
    }
    if (wanted.size === 0) {
      this.#subscriptions.delete(client);
    } else {
      this.#subscriptions.set(client, wanted);
    }
  }

  unwatchAll(client: FilesClient): void {
    this.watch(client, null, []);
  }

  dispose(): void {
    for (const watched of this.#watched.values()) {
      this.#close(watched);
    }
    this.#watched.clear();
    this.#subscriptions.clear();
  }

  #root(projectId: ProjectId): string {
    const project = this.#workspace.state.projects.find((candidate) => candidate.id === projectId);
    if (project === undefined) {
      throw new CommandError('not_found', `project ${projectId} does not exist`);
    }
    return project.rootPath;
  }

  #acquire(projectId: ProjectId, kind: WatchedKind, target: RelativePath, client: FilesClient): void {
    const key = keyOf(projectId, kind, target);
    let watched = this.#watched.get(key);
    if (watched === undefined) {
      watched = { projectId, kind, path: target, clients: new Set(), watcher: null, timer: null };
      this.#watched.set(key, watched);
    }
    watched.clients.add(client);
    if (watched.watcher === null) {
      this.#open(watched);
    }
  }

  #release(key: string, client: FilesClient): void {
    const watched = this.#watched.get(key);
    if (watched === undefined) {
      return;
    }
    watched.clients.delete(client);
    if (watched.clients.size === 0) {
      this.#close(watched);
      this.#watched.delete(key);
    }
  }

  #open(watched: Watched): void {
    const project = this.#workspace.state.projects.find((candidate) => candidate.id === watched.projectId);
    if (project === undefined) {
      return;
    }
    const directory = watched.kind === 'directory' ? watched.path : parentRelativePath(watched.path);
    const name = baseName(watched.path);
    try {
      const watcher = watchDirectory(
        path.join(project.rootPath, directory),
        { persistent: false },
        (eventType, changed) => {
          if (watched.kind === 'file') {
            if (changed === name) {
              this.#schedule(watched);
            }
          } else if (changed === IGNORE_FILE) {
            this.#changedProject(watched.projectId);
          } else if (eventType === 'rename') {
            this.#schedule(watched);
          }
        },
      );
      watcher.on('error', () => {
        watcher.close();
        if (watched.watcher === watcher) {
          watched.watcher = null;
        }
        this.#schedule(watched);
      });
      watched.watcher = watcher;
    } catch {
      watched.watcher = null;
    }
  }

  #close(watched: Watched): void {
    watched.watcher?.close();
    watched.watcher = null;
    if (watched.timer !== null) {
      clearTimeout(watched.timer);
      watched.timer = null;
    }
  }

  #changedProject(projectId: ProjectId): void {
    for (const watched of this.#watched.values()) {
      if (watched.projectId === projectId && watched.kind === 'directory') {
        this.#schedule(watched);
      }
    }
  }

  #schedule(watched: Watched): void {
    if (watched.timer !== null) {
      return;
    }
    watched.timer = setTimeout(() => {
      watched.timer = null;
      for (const client of watched.clients) {
        if (watched.kind === 'directory') {
          client.changed(watched.projectId, watched.path);
        } else {
          client.contentChanged(watched.projectId, watched.path);
        }
      }
    }, this.#debounceMs);
  }
}
