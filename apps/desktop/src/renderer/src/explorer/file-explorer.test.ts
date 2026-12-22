import type { FilesChangeListener } from '@mipa/client';
import {
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type FileEntry,
  type FileMatch,
  type MethodName,
  type MethodParams,
  type PaneId,
  type ProjectId,
  type RelativePath,
  type WorkspaceState,
} from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';
import type { CoreConnection } from '../core/connection';
import { treeRows } from './explorer-tree';
import { createFileExplorer, type EditorViewState, type ExplorerViewOwner, type FileExplorer } from './file-explorer';

const PROJECT = 'project-1' as ProjectId;
const PANEL: ExplorerViewOwner = { kind: 'panel' };
const PANE: ExplorerViewOwner = { kind: 'pane', paneId: 'pane-1' as PaneId };

const directory = (name: string): FileEntry => ({ name, kind: 'directory', ignored: false });
const file = (name: string): FileEntry => ({ name, kind: 'file', ignored: false });

interface FakeCore {
  readonly connection: CoreConnection;
  readonly tree: Map<RelativePath, FileEntry[]>;
  readonly calls: { method: MethodName; params: unknown }[];
  found: FileMatch[];
  emit: FilesChangeListener;
  readonly generation: { value: number };
  readonly workspace: { value: WorkspaceState | null };
}

const workspaceWith = (projectIds: readonly ProjectId[]): WorkspaceState => ({
  ...emptyWorkspace(),
  projects: projectIds.map((id) => ({
    id,
    name: id,
    rootPath: `/code/${id}`,
    tabs: [],
    activeTabId: null,
    baseRef: null,
    worktree: null,
    worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
    todos: [],
    todoSettings: { whenAgentsFinish: '' },
  })),
  ungroupedProjectIds: [...projectIds],
});

const fakeCore = (): FakeCore => {
  const listeners = new Set<FilesChangeListener>();
  const generation = ref(1);
  const workspace = shallowRef<WorkspaceState | null>(workspaceWith([PROJECT]));
  const fake: FakeCore = {
    tree: new Map(),
    calls: [],
    found: [],
    emit: (projectId, path) => {
      for (const listener of listeners) {
        listener(projectId, path);
      }
    },
    generation,
    workspace,
    connection: {
      status: ref('connected'),
      generation,
      workspace,
      requestQuietly: async <M extends MethodName>(method: M, params: MethodParams<M>) => {
        fake.calls.push({ method, params });
        if (method === 'files.list') {
          const { path } = params as MethodParams<'files.list'>;
          const entries = fake.tree.get(path);
          if (entries === undefined) {
            throw new Error(`${path} cannot be read`);
          }
          return { entries };
        }
        if (method === 'files.find') {
          return { matches: fake.found, truncated: false };
        }
        return {};
      },
      onFilesChanged: (listener: FilesChangeListener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as unknown as CoreConnection,
  };
  return fake;
};

const settle = async (): Promise<void> => {
  for (let round = 0; round < 5; round += 1) {
    await nextTick();
    await Promise.resolve();
  }
};

const outline = (explorer: FileExplorer): string[] => {
  const shown = explorer.current.value;
  return shown === null ? [] : treeRows(shown.listings.value, shown.expanded.value).map((row) => row.path);
};

const watched = (core: FakeCore): unknown =>
  core.calls.filter((call) => call.method === 'files.watch').at(-1)?.params ?? null;

let core: FakeCore;
let explorer: FileExplorer;

beforeEach(() => {
  core = fakeCore();
  core.tree.set('', [directory('src'), file('README.md')]);
  core.tree.set('src', [directory('lib'), file('main.ts')]);
  core.tree.set('src/lib', [file('util.ts')]);
  explorer = createFileExplorer(core.connection);
});

afterEach(() => {
  explorer.dispose();
  vi.useRealTimers();
});

describe('createFileExplorer', () => {
  it('loads the root of the shown project and watches it', async () => {
    explorer.attach(PROJECT);
    await settle();
    expect(outline(explorer)).toEqual(['src', 'README.md']);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''], files: [] });
  });

  it('loads and watches a folder once it is expanded, and stops watching it once collapsed', async () => {
    explorer.attach(PROJECT);
    await settle();
    explorer.current.value?.setExpanded('src', true);
    await settle();
    expect(outline(explorer)).toEqual(['src', 'src/lib', 'src/main.ts', 'README.md']);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: ['', 'src'], files: [] });

    explorer.current.value?.setExpanded('src/lib', true);
    explorer.current.value?.setExpanded('src', false);
    await settle();
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''], files: [] });

    explorer.current.value?.setExpanded('src', true);
    await settle();
    expect(outline(explorer)).toEqual(['src', 'src/lib', 'src/lib/util.ts', 'src/main.ts', 'README.md']);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: ['', 'src', 'src/lib'], files: [] });
  });

  it('reloads a shown folder when the core reports a change, and collapses one that disappeared', async () => {
    explorer.attach(PROJECT);
    await settle();
    explorer.current.value?.setExpanded('src', true);
    await settle();

    core.tree.set('', [directory('src'), file('README.md'), file('added.ts')]);
    core.emit(PROJECT, '');
    await settle();
    expect(outline(explorer)).toContain('added.ts');

    core.tree.delete('src');
    core.emit(PROJECT, 'src');
    await settle();
    expect(explorer.current.value?.expanded.value.has('src')).toBe(false);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''], files: [] });
  });

  it('ignores changes of another project and reports a root that cannot be read', async () => {
    explorer.attach(PROJECT);
    await settle();
    const listed = core.calls.length;
    core.emit('other' as ProjectId, '');
    await settle();
    expect(core.calls.length).toBe(listed);

    core.tree.delete('');
    explorer.current.value?.refresh();
    await settle();
    expect(explorer.current.value?.rootError.value).toBe(' cannot be read');
  });

  it('keeps the expanded folders of each project when switching back and forth', async () => {
    const release = explorer.attach(PROJECT);
    await settle();
    explorer.current.value?.setExpanded('src', true);
    release();
    expect(watched(core)).toEqual({ projectId: null, paths: [], files: [] });
    explorer.attach(PROJECT);
    await settle();
    expect(outline(explorer)).toContain('src/main.ts');
  });

  it('searches file names after a pause in typing and clears the search with an empty query', async () => {
    vi.useFakeTimers();
    explorer.attach(PROJECT);
    core.found = [{ path: 'src/main.ts', kind: 'file' }];
    const view = explorer.view(PROJECT, PANEL);
    view.setQuery('ma');
    view.setQuery('main');
    await vi.runAllTimersAsync();
    expect(core.calls.filter((call) => call.method === 'files.find').map((call) => call.params)).toEqual([
      { projectId: PROJECT, query: 'main' },
    ]);
    expect(view.search.value).toEqual({
      query: 'main',
      matches: [{ path: 'src/main.ts', kind: 'file' }],
      truncated: false,
    });

    view.setQuery('  ');
    expect(view.search.value).toBeNull();
  });

  it('reveals a folder found by a search: clears the search, opens the way to it and selects it', async () => {
    vi.useFakeTimers();
    explorer.attach(PROJECT);
    const view = explorer.view(PROJECT, PANEL);
    view.setQuery('lib');
    await vi.runAllTimersAsync();
    view.reveal('src/lib');
    await vi.runAllTimersAsync();
    expect(view.query.value).toBe('');
    expect(view.search.value).toBeNull();
    expect(view.selected.value).toBe('src/lib');
    expect(outline(explorer)).toEqual(['src', 'src/lib', 'src/lib/util.ts', 'src/main.ts', 'README.md']);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: ['', 'src', 'src/lib'], files: [] });
  });

  it('opens a file in a tab: clears the search, opens the way to it, selects it and asks for its editor once', async () => {
    vi.useFakeTimers();
    explorer.attach(PROJECT);
    const view = explorer.view(PROJECT, PANE);
    view.setQuery('util');
    await vi.runAllTimersAsync();
    view.open('src/lib/util.ts');
    await vi.runAllTimersAsync();
    expect(view.search.value).toBeNull();
    expect(view.selected.value).toBe('src/lib/util.ts');
    expect(outline(explorer)).toContain('src/lib/util.ts');
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: ['', 'src', 'src/lib'], files: [] });
    expect(view.pendingOpen.value).toBe('src/lib/util.ts');
    view.openHandled();
    expect(view.pendingOpen.value).toBeNull();
    view.open('README.md');
    expect(view.files.expanded.value.has('')).toBe(false);
  });

  it('reloads and watches again after a reconnection, and forgets removed projects', async () => {
    explorer.attach(PROJECT);
    await settle();
    const watches = core.calls.filter((call) => call.method === 'files.watch').length;
    core.generation.value += 1;
    await settle();
    expect(core.calls.filter((call) => call.method === 'files.watch').length).toBe(watches + 1);

    explorer.current.value?.setExpanded('src', true);
    core.workspace.value = workspaceWith([]);
    await settle();
    core.workspace.value = workspaceWith([PROJECT]);
    explorer.attach(PROJECT);
    await settle();
    expect(explorer.current.value?.expanded.value.size).toBe(0);
  });

  it('shares the open folders between the column and a tab, but not the selection nor the search', async () => {
    vi.useFakeTimers();
    explorer.attach(PROJECT);
    const panel = explorer.view(PROJECT, PANEL);
    const pane = explorer.view(PROJECT, PANE);
    expect(panel.files).toBe(pane.files);
    pane.reveal('src/lib');
    await vi.runAllTimersAsync();
    expect(panel.files.expanded.value.has('src/lib')).toBe(true);
    expect(pane.selected.value).toBe('src/lib');
    expect(panel.selected.value).toBeNull();
    core.found = [{ path: 'src/main.ts', kind: 'file' }];
    panel.setQuery('main');
    await vi.runAllTimersAsync();
    expect(panel.search.value?.matches).toHaveLength(1);
    expect(pane.search.value).toBeNull();
    expect(explorer.view(PROJECT, PANE)).toBe(pane);
  });

  it('keeps watching while either the column or the tab is shown', async () => {
    const releaseColumn = explorer.attach(PROJECT);
    const releaseTab = explorer.attach(PROJECT);
    await settle();
    releaseColumn();
    await settle();
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''], files: [] });
    releaseTab();
    await settle();
    expect(watched(core)).toEqual({ projectId: null, paths: [], files: [] });
  });

  it('watches the files open in an editor of the shown project', async () => {
    explorer.attach(PROJECT);
    await settle();
    const stopMain = explorer.watchFile(PROJECT, 'src/main.ts');
    const stopOther = explorer.watchFile('other' as ProjectId, 'x.ts');
    await settle();
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''], files: ['src/main.ts'] });
    stopMain();
    stopOther();
    await settle();
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''], files: [] });
  });

  it('keeps the editor position of each file of a tab until its pane is closed', async () => {
    explorer.attach(PROJECT);
    const scrolled = { viewState: { scrollLeft: 0 } } as EditorViewState;
    explorer.view(PROJECT, PANE).keepEditorState('src/main.ts', scrolled);
    expect(explorer.view(PROJECT, PANE).editorState('src/main.ts')).toBe(scrolled);
    expect(explorer.view(PROJECT, PANE).editorState('README.md')).toBeNull();
    core.workspace.value = workspaceWith([PROJECT]);
    await settle();
    expect(explorer.view(PROJECT, PANE).editorState('src/main.ts')).toBeNull();
  });

  it('keeps the scroll of each previewed file of a tab until its pane is closed', async () => {
    explorer.attach(PROJECT);
    explorer.view(PROJECT, PANE).keepPreviewScroll('README.md', 240);
    expect(explorer.view(PROJECT, PANE).previewScroll('README.md')).toBe(240);
    expect(explorer.view(PROJECT, PANE).previewScroll('NOTES.md')).toBe(0);
    core.workspace.value = workspaceWith([PROJECT]);
    await settle();
    expect(explorer.view(PROJECT, PANE).previewScroll('README.md')).toBe(0);
  });

  it('forgets the view of a tab once its pane is closed', async () => {
    explorer.attach(PROJECT);
    const pane = explorer.view(PROJECT, PANE);
    pane.selected.value = 'README.md';
    core.workspace.value = workspaceWith([PROJECT]);
    await settle();
    expect(explorer.view(PROJECT, PANE).selected.value).toBeNull();
  });
});
