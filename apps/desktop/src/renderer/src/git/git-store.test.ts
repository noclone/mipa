import type { GitChangeListener } from '@mipa/client';
import {
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type GitStatus,
  type MethodName,
  type MethodParams,
  type ProjectId,
  type WorkspaceState,
} from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';
import type { CoreConnection } from '../core/connection';
import { createGitStore, type GitStore } from './git-store';

const PROJECT = 'project-1' as ProjectId;
const OTHER = 'project-2' as ProjectId;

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

const statusWith = (paths: readonly string[]): GitStatus => ({
  branch: 'main',
  head: null,
  changes: paths.map((path) => ({ path, originalPath: null, kind: 'modified', additions: 1, deletions: 0 })),
  staged: [],
  conflicts: [],
  submodules: [],
  operation: null,
  upstream: null,
  remoteElsewhere: false,
});

interface FakeCore {
  readonly connection: CoreConnection;
  readonly calls: { method: MethodName; params: unknown }[];
  status: GitStatus | null;
  failure: string | null;
  emit: GitChangeListener;
  readonly generation: { value: number };
}

const fakeCore = (): FakeCore => {
  const listeners = new Set<GitChangeListener>();
  const generation = ref(1);
  const fake: FakeCore = {
    calls: [],
    status: statusWith(['a.ts']),
    failure: null,
    emit: (projectId) => {
      for (const listener of listeners) {
        listener(projectId);
      }
    },
    generation,
    connection: {
      status: ref('connected'),
      generation,
      workspace: shallowRef(workspaceWith([PROJECT, OTHER])),
      requestQuietly: async <M extends MethodName>(method: M, params: MethodParams<M>) => {
        fake.calls.push({ method, params });
        if (method === 'git.status') {
          return { status: fake.status };
        }
        if (fake.failure !== null && method !== 'git.watch') {
          throw new Error(fake.failure);
        }
        return method === 'git.sequencer' ? { outcome: 'empty' } : {};
      },
      onGitChanged: (listener: GitChangeListener) => {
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

const calls = (core: FakeCore, method: MethodName): unknown[] =>
  core.calls.filter((call) => call.method === method).map((call) => call.params);

let core: FakeCore;
let store: GitStore;

beforeEach(() => {
  core = fakeCore();
  store = createGitStore(core.connection);
});

afterEach(() => store.dispose());

describe('createGitStore', () => {
  it('follows one project: watches it and loads its status', async () => {
    store.follow(PROJECT);
    await settle();
    expect(calls(core, 'git.watch')).toEqual([{ projectId: PROJECT }]);
    expect(store.current.value?.load.value).toEqual({ kind: 'ready', status: statusWith(['a.ts']) });
    store.follow(null);
    expect(calls(core, 'git.watch')).toEqual([{ projectId: PROJECT }, { projectId: null }]);
  });

  it('reloads a project the core reports as changed, and tells the listeners', async () => {
    const changed: ProjectId[] = [];
    store.onChanged((projectId) => changed.push(projectId));
    store.follow(PROJECT);
    await settle();
    core.status = statusWith(['a.ts', 'b.ts']);
    core.emit(PROJECT);
    await settle();
    const load = store.current.value?.load.value;
    expect(load?.kind === 'ready' ? load.status?.changes.map((change) => change.path) : null).toEqual(['a.ts', 'b.ts']);
    expect(changed.at(-1)).toBe(PROJECT);
  });

  it('runs actions, refreshes afterwards and keeps the failure of the last one', async () => {
    const project = store.project(PROJECT);
    await project.stage(['a.ts']);
    expect(calls(core, 'git.stage')).toEqual([{ projectId: PROJECT, paths: ['a.ts'] }]);
    expect(project.failure.value).toBeNull();

    core.failure = 'Author identity unknown';
    project.message.value = '  Fix it  ';
    await project.commit();
    expect(calls(core, 'git.commit')).toEqual([{ projectId: PROJECT, message: 'Fix it' }]);
    expect(project.failure.value).toBe('Author identity unknown');
    expect(project.message.value).toBe('  Fix it  ');

    core.failure = null;
    await project.commit();
    expect(project.message.value).toBe('');
    expect(project.failure.value).toBeNull();
    expect(project.busy.value).toBe(false);
  });

  it('runs a sequencer action without touching the commit failure, then refreshes', async () => {
    const project = store.project(PROJECT);
    const loads = calls(core, 'git.status').length;
    expect(await project.sequencer('cherryPick', 'continue', null)).toEqual({ kind: 'finished', outcome: 'empty' });
    expect(calls(core, 'git.sequencer')).toEqual([
      { projectId: PROJECT, operation: 'cherryPick', action: 'continue', identity: null },
    ]);
    core.failure = 'error: Committing is not possible because you have unmerged files.';
    expect(await project.sequencer('revert', 'abort', 'REVERT_HEAD:1:2:3:4')).toEqual({
      kind: 'failed',
      message: 'error: Committing is not possible because you have unmerged files.',
    });
    expect(project.failure.value).toBeNull();
    expect(project.sequencing.value).toBeNull();
    expect(calls(core, 'git.status').length).toBe(loads + 2);
  });

  it('does not commit an empty message and watches again after a reconnection', async () => {
    store.follow(PROJECT);
    await settle();
    await store.project(PROJECT).commit();
    expect(calls(core, 'git.commit')).toEqual([]);
    core.generation.value += 1;
    await settle();
    expect(calls(core, 'git.watch')).toEqual([{ projectId: PROJECT }, { projectId: PROJECT }]);
  });
});
