import {
  type FileEntry,
  type FileMatch,
  layoutPanes,
  type PaneId,
  type ProjectId,
  parentRelativePath,
  type RelativePath,
  type WorkspaceState,
} from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, ref, type ShallowRef, shallowRef, watch } from 'vue';
import type { CoreConnection } from '../core/connection';
import type { monaco } from '../diff/monaco';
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
  readonly rootError: Readonly<Ref<string | null>>;
  setExpanded(path: RelativePath, open: boolean): void;
  collapseAll(): void;
  refresh(): void;
}

export type EditorViewState = monaco.editor.ICodeEditorViewState;

export interface ExplorerView {
  readonly files: ProjectFiles;
  readonly selected: Ref<RelativePath | null>;
  readonly query: Readonly<Ref<string>>;
  readonly search: Readonly<ShallowRef<FileSearchResult | null>>;
  select(path: RelativePath | null): void;
  setQuery(query: string): void;
  reveal(path: RelativePath): void;
  readonly pendingOpen: Readonly<Ref<RelativePath | null>>;
  open(path: RelativePath): void;
  openHandled(): void;
  editorState(path: RelativePath): EditorViewState | null;
  keepEditorState(path: RelativePath, state: EditorViewState): void;
  previewScroll(path: RelativePath): number;
  keepPreviewScroll(path: RelativePath, scrollTop: number): void;
}

export type ExplorerViewOwner = { readonly kind: 'panel' } | { readonly kind: 'pane'; readonly paneId: PaneId };

export interface FileExplorer {
  readonly current: Readonly<ShallowRef<ProjectFiles | null>>;
  attach(projectId: ProjectId): () => void;
  view(projectId: ProjectId, owner: ExplorerViewOwner): ExplorerView;
  watchFile(projectId: ProjectId, path: RelativePath): () => void;
  dispose(): void;
}

const SEARCH_DELAY_MS = 120;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

class ProjectFilesState implements ProjectFiles {
  readonly projectId: ProjectId;
  readonly listings = shallowRef<ReadonlyMap<RelativePath, readonly FileEntry[]>>(new Map());
  readonly expanded = shallowRef<ReadonlySet<RelativePath>>(new Set());
  readonly rootError = ref<string | null>(null);
  readonly views = new Set<ExplorerViewState>();
  readonly #core: CoreConnection;
  readonly #watchChanged: () => void;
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

  openTo(path: RelativePath): void {
    this.expanded.value = new Set([...this.expanded.value, ...ancestorsOf(path), path]);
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

  refresh(): void {
    for (const directory of this.visibleDirectories()) {
      void this.load(directory);
    }
    for (const view of this.views) {
      view.searchAgain();
    }
  }

  changed(path: RelativePath): void {
    if (this.visibleDirectories().includes(path)) {
      void this.load(path);
    }
    for (const view of this.views) {
      view.searchAgain();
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
    for (const view of this.views) {
      view.dispose();
    }
    this.views.clear();
  }
}

class ExplorerViewState implements ExplorerView {
  readonly files: ProjectFilesState;
  readonly owner: ExplorerViewOwner;
  readonly selected = ref<RelativePath | null>(null);
  readonly query = ref('');
  readonly search = shallowRef<FileSearchResult | null>(null);
  readonly pendingOpen = ref<RelativePath | null>(null);
  readonly #core: CoreConnection;
  readonly #editorStates = new Map<RelativePath, EditorViewState>();
  readonly #previewScrolls = new Map<RelativePath, number>();
  #searchTimer: ReturnType<typeof setTimeout> | null = null;
  #searchSerial = 0;

  constructor(files: ProjectFilesState, owner: ExplorerViewOwner, core: CoreConnection) {
    this.files = files;
    this.owner = owner;
    this.#core = core;
  }

  select(path: RelativePath | null): void {
    this.selected.value = path;
  }

  setQuery(query: string): void {
    this.query.value = query;
    this.#scheduleSearch();
  }

  reveal(path: RelativePath): void {
    this.files.openTo(path);
    this.selected.value = path;
    this.setQuery('');
  }

  open(path: RelativePath): void {
    const directory = parentRelativePath(path);
    if (directory !== ROOT) {
      this.files.openTo(directory);
    }
    this.selected.value = path;
    this.setQuery('');
    this.pendingOpen.value = path;
  }

  openHandled(): void {
    this.pendingOpen.value = null;
  }

  editorState(path: RelativePath): EditorViewState | null {
    return this.#editorStates.get(path) ?? null;
  }

  keepEditorState(path: RelativePath, state: EditorViewState): void {
    this.#editorStates.set(path, state);
  }

  previewScroll(path: RelativePath): number {
    return this.#previewScrolls.get(path) ?? 0;
  }

  keepPreviewScroll(path: RelativePath, scrollTop: number): void {
    this.#previewScrolls.set(path, scrollTop);
  }

  searchAgain(): void {
    if (this.query.value.trim() !== '') {
      this.#scheduleSearch();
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
        .requestQuietly('files.find', { projectId: this.files.projectId, query })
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

interface WatchedFile {
  readonly projectId: ProjectId;
  readonly path: RelativePath;
}

const paneExists = (workspace: WorkspaceState, paneId: PaneId): boolean =>
  workspace.projects.some((project) =>
    project.tabs.some((tab) => layoutPanes(tab.root).some((pane) => pane.id === paneId)),
  );

export const createFileExplorer = (core: CoreConnection): FileExplorer => {
  const projects = new Map<ProjectId, ProjectFilesState>();
  const views = new Map<string, ExplorerViewState>();
  const current = shallowRef<ProjectFilesState | null>(null);
  const holders: { readonly projectId: ProjectId }[] = [];
  const watchedFiles: WatchedFile[] = [];
  let watching: string | null = null;

  const syncWatch = (): void => {
    const shown = current.value;
    const projectId = shown?.projectId ?? null;
    const paths = shown?.visibleDirectories() ?? [];
    const files = [
      ...new Set(watchedFiles.filter((file) => file.projectId === projectId).map((file) => file.path)),
    ].sort();
    const key = JSON.stringify([projectId, paths, files]);
    if (key === watching || core.status.value !== 'connected') {
      return;
    }
    watching = key;
    core.requestQuietly('files.watch', { projectId, paths, files }).catch(() => {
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

  const showLastHolder = (refresh: boolean): void => {
    const projectId = holders.at(-1)?.projectId ?? null;
    const next = projectId === null ? null : stateOf(projectId);
    const changed = next !== current.value;
    current.value = next;
    if (refresh || changed) {
      next?.refresh();
    }
    syncWatch();
  };

  const attach = (projectId: ProjectId): (() => void) => {
    const holder = { projectId };
    holders.push(holder);
    showLastHolder(true);
    return () => {
      const index = holders.indexOf(holder);
      if (index !== -1) {
        holders.splice(index, 1);
        showLastHolder(false);
      }
    };
  };

  const viewKey = (projectId: ProjectId, owner: ExplorerViewOwner): string =>
    owner.kind === 'panel' ? `panel:${projectId}` : `pane:${owner.paneId}`;

  const view = (projectId: ProjectId, owner: ExplorerViewOwner): ExplorerView => {
    const key = viewKey(projectId, owner);
    const files = stateOf(projectId);
    let state = views.get(key);
    if (state === undefined || state.files !== files) {
      state?.dispose();
      state = new ExplorerViewState(files, owner, core);
      views.set(key, state);
      files.views.add(state);
    }
    return state;
  };

  const watchFile = (projectId: ProjectId, path: RelativePath): (() => void) => {
    const entry: WatchedFile = { projectId, path };
    watchedFiles.push(entry);
    syncWatch();
    return () => {
      const index = watchedFiles.indexOf(entry);
      if (index !== -1) {
        watchedFiles.splice(index, 1);
        syncWatch();
      }
    };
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
    for (const [key, state] of views) {
      const gone =
        !projects.has(state.files.projectId) ||
        (state.owner.kind === 'pane' && !paneExists(workspace, state.owner.paneId));
      if (gone) {
        state.dispose();
        state.files.views.delete(state);
        views.delete(key);
      }
    }
  });

  return {
    current,
    attach,
    view,
    watchFile,
    dispose: () => {
      stopFiles();
      stopGeneration();
      stopProjects();
      for (const state of projects.values()) {
        state.dispose();
      }
      projects.clear();
      views.clear();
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
