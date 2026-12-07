import type { GitChangeListener } from '@mipa/client';
import type { GitCommit, GitHistory, MethodName, MethodParams, ProjectId } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';
import type { CoreConnection } from '../core/connection';
import { createToasts, type Toasts } from '../ui/toasts';
import { createGraphStore, type GraphStore } from './graph-store';

const PROJECT = 'project-1' as ProjectId;

const hashOf = (index: number): string => index.toString(16).padStart(40, '0');

const commitAt = (index: number, parents: number[] = [index + 1]): GitCommit => ({
  hash: hashOf(index),
  parents: parents.map(hashOf),
  subject: `commit ${index}`,
  message: `commit ${index}`,
  authorName: 'a',
  authorEmail: 'a@example.com',
  authoredAt: 0,
  refs: [],
});

interface FakeCore {
  readonly connection: CoreConnection;
  readonly calls: { method: MethodName; params: Record<string, unknown> }[];
  total: number;
  headIndex: number;
  failure: string | null;
  emit: GitChangeListener;
}

const fakeCore = (): FakeCore => {
  const listeners = new Set<GitChangeListener>();
  const fake: FakeCore = {
    calls: [],
    total: 120,
    headIndex: 3,
    failure: null,
    emit: (projectId) => {
      for (const listener of listeners) {
        listener(projectId);
      }
    },
    connection: {
      requestQuietly: async <M extends MethodName>(method: M, params: MethodParams<M>) => {
        fake.calls.push({ method, params: params as Record<string, unknown> });
        if (method === 'git.log') {
          const { skip = 0, limit = 50 } = params as MethodParams<'git.log'>;
          const commits = Array.from({ length: Math.max(0, Math.min(limit, fake.total - skip)) }, (_, offset) =>
            commitAt(skip + offset),
          );
          const history: GitHistory = {
            commits,
            hasMore: skip + limit < fake.total,
            head: { revision: hashOf(fake.headIndex), branch: 'main' },
            upstream: null,
          };
          return { history };
        }
        if (fake.failure !== null) {
          throw new Error(fake.failure);
        }
        if (method === 'git.applyCommit') {
          return { outcome: { kind: 'landed', commit: hashOf(0), branch: 'main', warning: null } };
        }
        return {};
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
  for (let round = 0; round < 10; round += 1) {
    await nextTick();
    await Promise.resolve();
  }
};

const logCalls = (core: FakeCore): unknown[] =>
  core.calls.filter((call) => call.method === 'git.log').map(({ params }) => [params.scope, params.skip, params.limit]);

let core: FakeCore;
let toasts: Toasts;
let store: GraphStore;

beforeEach(() => {
  core = fakeCore();
  toasts = createToasts(60_000);
  store = createGraphStore(core.connection, toasts);
});

afterEach(() => {
  store.dispose();
  toasts.dispose();
});

describe('graph sessions', () => {
  it('loads the first page of every branch and selects the HEAD commit', async () => {
    const session = store.session(PROJECT);
    session.load();
    await settle();
    expect(logCalls(core)).toEqual([['all', 0, 50]]);
    expect(session.history.value?.commits).toHaveLength(50);
    expect(session.selected.value).toBe(hashOf(3));
    expect(store.session(PROJECT)).toBe(session);
  });

  it('loads more pages, and keeps as many commits when the repository changes', async () => {
    const session = store.session(PROJECT);
    await session.refresh();
    await session.loadMore();
    expect(session.history.value?.commits).toHaveLength(100);
    core.calls.length = 0;
    core.emit(PROJECT);
    await settle();
    expect(logCalls(core)).toEqual([['all', 0, 100]]);
    expect(session.history.value?.commits).toHaveLength(100);
  });

  it('starts over when the branch filter changes', async () => {
    const session = store.session(PROJECT);
    await session.refresh();
    await session.loadMore();
    core.calls.length = 0;
    session.setScope(['refs/heads/main']);
    await settle();
    expect(logCalls(core)).toEqual([[['refs/heads/main'], 0, 50]]);
    expect(session.history.value?.commits).toHaveLength(50);
  });

  it('loads pages until it can reveal an older commit', async () => {
    const session = store.session(PROJECT);
    await session.refresh();
    await session.reveal(hashOf(110));
    expect(session.selected.value).toBe(hashOf(110));
    expect(session.revealing.value).toBe(hashOf(110));
    expect(session.history.value?.commits).toHaveLength(120);
  });
});

describe('graph actions', () => {
  it('asks before acting, then creates the branch and tells the result', async () => {
    const session = store.session(PROJECT);
    await session.refresh();
    session.request('createBranch', commitAt(5));
    session.setBranchName('topic');
    expect(session.pending.value).toMatchObject({ action: 'createBranch', name: 'topic' });
    expect(session.selected.value).toBe(hashOf(5));
    await session.confirm();
    expect(core.calls.find((call) => call.method === 'git.createBranch')?.params).toEqual({
      projectId: PROJECT,
      commit: hashOf(5),
      name: 'topic',
    });
    expect(session.pending.value).toBeNull();
    expect(toasts.items.value.map((toast) => toast.title)).toEqual(['Created topic at 0000000']);
  });

  it('turns a refused action into a toast and never cherry-picks a merge', async () => {
    const session = store.session(PROJECT);
    await session.refresh();
    core.failure = 'Commit or stash your changes, then try again.';
    session.request('revert', commitAt(5));
    await session.confirm();
    session.request('cherryPick', commitAt(6, [7, 8]));
    await session.confirm();
    expect(toasts.items.value.map((toast) => [toast.title, toast.description])).toEqual([
      ['The action did not complete.', 'Commit or stash your changes, then try again.'],
      ['The action did not complete.', "Can't cherry-pick/revert a merge commit from here"],
    ]);
    expect(core.calls.filter((call) => call.method === 'git.applyCommit')).toHaveLength(1);
  });

  it('offers to show all branches when the new commit is outside the filter', async () => {
    const session = store.session(PROJECT);
    session.setScope('head');
    await settle();
    core.total = 0;
    session.request('cherryPick', commitAt(5));
    await session.confirm();
    const [toast] = toasts.items.value;
    expect(toast?.action?.label).toBe('Show all branches');
    core.total = 120;
    toast?.action?.run();
    await settle();
    expect(session.scope.value).toBe('all');
    expect(session.selected.value).toBe(hashOf(0));
  });
});
