import type { FilesChangeListener } from '@mipa/client';
import {
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type FileEntry,
  type FileMatch,
  type MethodName,
  type MethodParams,
  type ProjectId,
  type RelativePath,
  type WorkspaceState,
} from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';
import type { CoreConnection } from '../core/connection';
import { treeRows } from './explorer-tree';
import { createFileExplorer, type FileExplorer } from './file-explorer';

const PROJECT = 'project-1' as ProjectId;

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
    explorer.show(PROJECT);
    await settle();
    expect(outline(explorer)).toEqual(['src', 'README.md']);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''] });
  });

  it('loads and watches a folder once it is expanded, and stops watching it once collapsed', async () => {
    explorer.show(PROJECT);
    await settle();
    explorer.current.value?.setExpanded('src', true);
    await settle();
    expect(outline(explorer)).toEqual(['src', 'src/lib', 'src/main.ts', 'README.md']);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: ['', 'src'] });

    explorer.current.value?.setExpanded('src/lib', true);
    explorer.current.value?.setExpanded('src', false);
    await settle();
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''] });

    explorer.current.value?.setExpanded('src', true);
    await settle();
    expect(outline(explorer)).toEqual(['src', 'src/lib', 'src/lib/util.ts', 'src/main.ts', 'README.md']);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: ['', 'src', 'src/lib'] });
  });

  it('reloads a shown folder when the core reports a change, and collapses one that disappeared', async () => {
    explorer.show(PROJECT);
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
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: [''] });
  });

  it('ignores changes of another project and reports a root that cannot be read', async () => {
    explorer.show(PROJECT);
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
    explorer.show(PROJECT);
    await settle();
    explorer.current.value?.setExpanded('src', true);
    explorer.show(null);
    expect(watched(core)).toEqual({ projectId: null, paths: [] });
    explorer.show(PROJECT);
    await settle();
    expect(outline(explorer)).toContain('src/main.ts');
  });

  it('searches file names after a pause in typing and clears the search with an empty query', async () => {
    vi.useFakeTimers();
    explorer.show(PROJECT);
    core.found = [{ path: 'src/main.ts', kind: 'file' }];
    explorer.current.value?.setQuery('ma');
    explorer.current.value?.setQuery('main');
    await vi.runAllTimersAsync();
    expect(core.calls.filter((call) => call.method === 'files.find').map((call) => call.params)).toEqual([
      { projectId: PROJECT, query: 'main' },
    ]);
    expect(explorer.current.value?.search.value).toEqual({
      query: 'main',
      matches: [{ path: 'src/main.ts', kind: 'file' }],
      truncated: false,
    });

    explorer.current.value?.setQuery('  ');
    expect(explorer.current.value?.search.value).toBeNull();
  });

  it('reveals a folder found by a search: clears the search, opens the way to it and selects it', async () => {
    vi.useFakeTimers();
    explorer.show(PROJECT);
    explorer.current.value?.setQuery('lib');
    await vi.runAllTimersAsync();
    explorer.current.value?.reveal('src/lib');
    await vi.runAllTimersAsync();
    const shown = explorer.current.value;
    expect(shown?.query.value).toBe('');
    expect(shown?.search.value).toBeNull();
    expect(shown?.selected.value).toBe('src/lib');
    expect(outline(explorer)).toEqual(['src', 'src/lib', 'src/lib/util.ts', 'src/main.ts', 'README.md']);
    expect(watched(core)).toEqual({ projectId: PROJECT, paths: ['', 'src', 'src/lib'] });
  });

  it('reloads and watches again after a reconnection, and forgets removed projects', async () => {
    explorer.show(PROJECT);
    await settle();
    const watches = core.calls.filter((call) => call.method === 'files.watch').length;
    core.generation.value += 1;
    await settle();
    expect(core.calls.filter((call) => call.method === 'files.watch').length).toBe(watches + 1);

    explorer.current.value?.setExpanded('src', true);
    core.workspace.value = workspaceWith([]);
    await settle();
    explorer.show(PROJECT);
    await settle();
    expect(explorer.current.value?.expanded.value.size).toBe(0);
  });
});
