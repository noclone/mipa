import type { FileEntry, FileMatch, ProjectId, RelativePath } from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, ref, type ShallowRef, shallowRef, watch } from 'vue';
import type { CoreConnection } from '../core/connection';
import { ancestorsOf, ROOT } from './explorer-tree';

export interface FileSearchResult {
  readonly query: string;
  readonly matches: readonly FileMatch[];
  readonly truncated: boolean;
}

export interface ProjectFiles {
  readonly projectId: ProjectId;
  readonly listings: Readonly<ShallowRef<ReadonlyMap<RelativePath, readonly FileEntry[]>>>;
  readonly expanded: Readonly<ShallowRef<ReadonlySet<RelativePath>>>;
  readonly selected: Ref<RelativePath | null>;
  readonly query: Readonly<Ref<string>>;
  readonly search: Readonly<ShallowRef<FileSearchResult | null>>;
  readonly rootError: Readonly<Ref<string | null>>;
  setExpanded(path: RelativePath, open: boolean): void;
  reveal(path: RelativePath): void;
  collapseAll(): void;
  setQuery(query: string): void;
  refresh(): void;
}

export interface FileExplorer {
  readonly current: Readonly<ShallowRef<ProjectFiles | null>>;
  show(projectId: ProjectId | null): void;
  dispose(): void;
}

const SEARCH_DELAY_MS = 120;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

class ProjectFilesState implements ProjectFiles {
  readonly projectId: ProjectId;
  readonly listings = shallowRef<ReadonlyMap<RelativePath, readonly FileEntry[]>>(new Map());
  readonly expanded = shallowRef<ReadonlySet<RelativePath>>(new Set());
  readonly selected = ref<RelativePath | null>(null);
  readonly query = ref('');
  readonly search = shallowRef<FileSearchResult | null>(null);
  readonly rootError = ref<string | null>(null);
  readonly #core: CoreConnection;
  readonly #watchChanged: () => void;
  #searchTimer: ReturnType<typeof setTimeout> | null = null;
  #searchSerial = 0;
  readonly #listSerials = new Map<RelativePath, number>();

  constructor(projectId: ProjectId, core: CoreConnection, watchChanged: () => void) {
    this.projectId = projectId;
    this.#core = core;
    this.#watchChanged = watchChanged;
  }

  visibleDirectories(): RelativePath[] {
    const open = this.expanded.value;
    return [ROOT, ...[...open].filter((path) => ancestorsOf(path).every((ancestor) => open.has(ancestor))).sort()];
  }

  setExpanded(path: RelativePath, open: boolean): void {
    if (this.expanded.value.has(path) === open) {
      return;
    }
    const next = new Set(this.expanded.value);
    if (open) {
      next.add(path);
    } else {
      next.delete(path);
    }
    this.expanded.value = next;
    if (open) {
      for (const directory of this.visibleDirectories()) {
        if (directory === path || directory.startsWith(`${path}/`)) {
          void this.load(directory);
        }
      }
    }
    this.#watchChanged();
  }

  reveal(path: RelativePath): void {
    this.expanded.value = new Set([...this.expanded.value, ...ancestorsOf(path), path]);
    this.selected.value = path;
    this.setQuery('');
    for (const directory of this.visibleDirectories()) {
      if (!this.listings.value.has(directory) || directory === path || path.startsWith(`${directory}/`)) {
        void this.load(directory);
      }
    }
    this.#watchChanged();
  }

  collapseAll(): void {
    this.expanded.value = new Set();
    this.#watchChanged();
  }

  setQuery(query: string): void {
    this.query.value = query;
    this.#scheduleSearch();
  }

  refresh(): void {
    for (const directory of this.visibleDirectories()) {
      void this.load(directory);
    }
    this.#scheduleSearch();
  }

  changed(path: RelativePath): void {
    if (this.visibleDirectories().includes(path)) {
      void this.load(path);
    }
    if (this.query.value.trim() !== '') {
      this.#scheduleSearch();
    }
  }

  async load(directory: RelativePath): Promise<void> {
    const serial = (this.#listSerials.get(directory) ?? 0) + 1;
    this.#listSerials.set(directory, serial);
    try {
      const { entries } = await this.#core.requestQuietly('files.list', { projectId: this.projectId, path: directory });
      if (this.#listSerials.get(directory) !== serial) {
        return;
      }
      const next = new Map(this.listings.value);
      next.set(directory, entries);
      this.listings.value = next;
      if (directory === ROOT) {
        this.rootError.value = null;
      }
    } catch (error) {
      if (this.#listSerials.get(directory) !== serial) {
        return;
      }
      if (directory === ROOT) {
        this.rootError.value = messageOf(error);
        return;
      }
      const next = new Map(this.listings.value);
      next.delete(directory);
      this.listings.value = next;
      if (this.expanded.value.has(directory)) {
        this.setExpanded(directory, false);
      }
    }
  }

  dispose(): void {
    if (this.#searchTimer !== null) {
      clearTimeout(this.#searchTimer);
      this.#searchTimer = null;
    }
  }

  #scheduleSearch(): void {
    if (this.#searchTimer !== null) {
      clearTimeout(this.#searchTimer);
    }
    const query = this.query.value.trim();
    this.#searchSerial += 1;
    if (query === '') {
      this.#searchTimer = null;
      this.search.value = null;
      return;
    }
    const serial = this.#searchSerial;
    this.#searchTimer = setTimeout(() => {
      this.#searchTimer = null;
      this.#core
        .requestQuietly('files.find', { projectId: this.projectId, query })
        .then(({ matches, truncated }) => {
          if (serial === this.#searchSerial) {
            this.search.value = { query, matches, truncated };
          }
        })
        .catch(() => {
          if (serial === this.#searchSerial) {
            this.search.value = { query, matches: [], truncated: false };
          }
        });
    }, SEARCH_DELAY_MS);
  }
}

export const createFileExplorer = (core: CoreConnection): FileExplorer => {
  const projects = new Map<ProjectId, ProjectFilesState>();
  const current = shallowRef<ProjectFilesState | null>(null);
  let watching: string | null = null;

  const syncWatch = (): void => {
    const shown = current.value;
    const projectId = shown?.projectId ?? null;
    const paths = shown?.visibleDirectories() ?? [];
    const key = JSON.stringify([projectId, paths]);
    if (key === watching || core.status.value !== 'connected') {
      return;
    }
    watching = key;
    core.requestQuietly('files.watch', { projectId, paths }).catch(() => {
      watching = null;
    });
  };

  const stateOf = (projectId: ProjectId): ProjectFilesState => {
    let state = projects.get(projectId);
    if (state === undefined) {
      state = new ProjectFilesState(projectId, core, () => {
        if (current.value === state) {
          syncWatch();
        }
      });
      projects.set(projectId, state);
    }
    return state;
  };

  const show = (projectId: ProjectId | null): void => {
    const next = projectId === null ? null : stateOf(projectId);
    current.value = next;
    next?.refresh();
    syncWatch();
  };

  const stopFiles = core.onFilesChanged((projectId, path) => {
    if (current.value?.projectId === projectId) {
      current.value.changed(path);
    }
  });

  const stopGeneration = watch(core.generation, () => {
    watching = null;
    current.value?.refresh();
    syncWatch();
  });

  const stopProjects = watch(core.workspace, (workspace) => {
    if (workspace === null) {
      return;
    }
    for (const [projectId, state] of projects) {
      if (!workspace.projects.some((project) => project.id === projectId)) {
        state.dispose();
        projects.delete(projectId);
      }
    }
  });

  return {
    current,
    show,
    dispose: () => {
      stopFiles();
      stopGeneration();
      stopProjects();
      for (const state of projects.values()) {
        state.dispose();
      }
      projects.clear();
    },
  };
};

export const FileExplorerKey: InjectionKey<FileExplorer> = Symbol('FileExplorer');

export const useFileExplorer = (): FileExplorer => {
  const explorer = inject(FileExplorerKey);
  if (explorer === undefined) {
    throw new Error('the file explorer is not provided');
  }
  return explorer;
};
