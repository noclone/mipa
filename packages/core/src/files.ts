import { type Dirent, type FSWatcher, watch as watchDirectory } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  FILE_SEARCH_LIMIT,
  type FileEntry,
  type FileKind,
  type FileMatch,
  joinRelativePath,
  type ProjectId,
  type RelativePath,
} from '@mipa/protocol';
import { CommandError } from './errors';
import { type FileIndex, gitFileIndex } from './file-index';
import type { Workspace } from './workspace';

export interface FilesClient {
  changed(projectId: ProjectId, path: RelativePath): void;
}

export interface FileSearch {
  readonly matches: FileMatch[];
  readonly truncated: boolean;
}

export interface FileService {
  list(projectId: ProjectId, directory: RelativePath): Promise<FileEntry[]>;
  find(projectId: ProjectId, query: string): Promise<FileSearch>;
  watch(client: FilesClient, projectId: ProjectId | null, directories: readonly RelativePath[]): void;
  unwatchAll(client: FilesClient): void;
  dispose(): void;
}

export interface FileServiceOptions {
  readonly index?: FileIndex;
  readonly debounceMs?: number;
}

interface WatchedDirectory {
  readonly projectId: ProjectId;
  readonly directory: RelativePath;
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

const keyOf = (projectId: ProjectId, directory: RelativePath): string => `${projectId}\0${directory}`;

export class FileManager implements FileService {
  readonly #workspace: Workspace;
  readonly #index: FileIndex;
  readonly #debounceMs: number;
  readonly #watched = new Map<string, WatchedDirectory>();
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

  watch(client: FilesClient, projectId: ProjectId | null, directories: readonly RelativePath[]): void {
    if (projectId !== null) {
      this.#root(projectId);
    }
    const wanted = new Set(projectId === null ? [] : directories.map((directory) => keyOf(projectId, directory)));
    for (const key of this.#subscriptions.get(client) ?? []) {
      if (!wanted.has(key)) {
        this.#release(key, client);
      }
    }
    if (projectId !== null) {
      for (const directory of directories) {
        this.#acquire(projectId, directory, client);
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

  #acquire(projectId: ProjectId, directory: RelativePath, client: FilesClient): void {
    const key = keyOf(projectId, directory);
    let watched = this.#watched.get(key);
    if (watched === undefined) {
      watched = { projectId, directory, clients: new Set(), watcher: null, timer: null };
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

  #open(watched: WatchedDirectory): void {
    const project = this.#workspace.state.projects.find((candidate) => candidate.id === watched.projectId);
    if (project === undefined) {
      return;
    }
    try {
      const watcher = watchDirectory(
        path.join(project.rootPath, watched.directory),
        { persistent: false },
        (eventType, name) => {
          if (name === IGNORE_FILE) {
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

  #close(watched: WatchedDirectory): void {
    watched.watcher?.close();
    watched.watcher = null;
    if (watched.timer !== null) {
      clearTimeout(watched.timer);
      watched.timer = null;
    }
  }

  #changedProject(projectId: ProjectId): void {
    for (const watched of this.#watched.values()) {
      if (watched.projectId === projectId) {
        this.#schedule(watched);
      }
    }
  }

  #schedule(watched: WatchedDirectory): void {
    if (watched.timer !== null) {
      return;
    }
    watched.timer = setTimeout(() => {
      watched.timer = null;
      for (const client of watched.clients) {
        client.changed(watched.projectId, watched.directory);
      }
    }, this.#debounceMs);
  }
}
