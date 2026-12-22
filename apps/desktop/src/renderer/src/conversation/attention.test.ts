import {
  type Conversation,
  type ConversationId,
  type ConversationStatus,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type PaneId,
  type ProjectId,
  type SplitId,
  type Tab,
  type TabId,
  type WorkspaceState,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  attentionChanges,
  badgeOf,
  collapsedProjectBadge,
  projectBadge,
  seenConversationIds,
  tabBadge,
  visibleConversationIds,
} from './attention';

const id = (value: string) => value as ConversationId;

const conversation = (conversationId: string, projectId: string): Conversation => ({
  id: id(conversationId),
  projectId: projectId as ProjectId,
  name: null,
  summary: null,
  cwd: '/work',
  providerSessionId: null,
  forkAt: null,
  model: null,
  permissionMode: 'default',
  effort: null,
  lastActiveAt: 0,
  coordinatorId: null,
  remoteControlSessionId: null,
  clearedSessionIds: [],
});

const tab = (tabId: string, conversations: string[], zoomed: number | null = null): Tab => {
  const panes = conversations.map((conversationId, index) => ({
    kind: 'pane' as const,
    id: `${tabId}-${index}` as PaneId,
    content: { kind: 'conversation' as const, conversationId: id(conversationId) },
  }));
  return {
    id: tabId as TabId,
    name: null,
    root:
      panes.length === 1 && panes[0] !== undefined
        ? panes[0]
        : {
            kind: 'split',
            id: `${tabId}-s` as SplitId,
            direction: 'row',
            weights: panes.map(() => 1),
            children: panes,
          },
    panesByRecency: panes.map((pane) => pane.id),
    zoomedPaneId: zoomed === null ? null : (panes[zoomed]?.id ?? null),
    preview: false,
  };
};

const statuses = (entries: Record<string, ConversationStatus>) =>
  new Map(Object.entries(entries).map(([key, status]) => [id(key), status]));

describe('attentionChanges', () => {
  it('reports conversations that start waiting or finish, once', () => {
    const before = statuses({
      a: {
        activity: 'running',
        attention: false,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
      b: {
        activity: 'running',
        attention: false,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
      c: {
        activity: 'idle',
        attention: true,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
    });
    const after = statuses({
      a: {
        activity: 'waiting',
        attention: true,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
      b: {
        activity: 'idle',
        attention: true,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
      c: {
        activity: 'idle',
        attention: true,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
      d: {
        activity: 'running',
        attention: false,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
    });
    expect(attentionChanges(before, after)).toEqual([
      { conversationId: 'a', reason: 'waiting' },
      { conversationId: 'b', reason: 'finished' },
    ]);
    expect(attentionChanges(after, after)).toEqual([]);
  });

  it('reports a finish after an answered permission request', () => {
    const waiting = statuses({
      a: {
        activity: 'waiting',
        attention: true,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
    });
    const finished = statuses({
      a: {
        activity: 'idle',
        attention: true,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
        compactingSince: null,
      },
    });
    expect(attentionChanges(waiting, finished)).toEqual([{ conversationId: 'a', reason: 'finished' }]);
  });
});

describe('where attention shows', () => {
  const state: WorkspaceState = {
    ...emptyWorkspace(),
    projects: [
      {
        id: 'p1' as ProjectId,
        name: 'one',
        rootPath: '/one',
        tabs: [tab('t1', ['a', 'b'], 1), tab('t2', ['c'])],
        activeTabId: 't1' as TabId,
        baseRef: null,
        worktree: null,
        worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
        todos: [],
        todoSettings: { whenAgentsFinish: '' },
      },
      {
        id: 'p2' as ProjectId,
        name: 'two',
        rootPath: '/two',
        tabs: [],
        activeTabId: null,
        baseRef: null,
        worktree: null,
        worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
        todos: [],
        todoSettings: { whenAgentsFinish: '' },
      },
    ],
    ungroupedProjectIds: ['p1' as ProjectId, 'p2' as ProjectId],
    activeProjectId: 'p1' as ProjectId,
    conversations: [conversation('a', 'p1'), conversation('b', 'p1'), conversation('c', 'p1'), conversation('d', 'p2')],
  };
  const current = statuses({
    a: {
      activity: 'idle',
      attention: true,
      headline: null,
      context: null,
      agent: null,
      clipboard: null,
      reminder: null,
      suggestion: null,
      tokens: null,
      background: [],
      remoteControl: null,
      compactingSince: null,
    },
    c: {
      activity: 'waiting',
      attention: true,
      headline: null,
      context: null,
      agent: null,
      clipboard: null,
      reminder: null,
      suggestion: null,
      tokens: null,
      background: [],
      remoteControl: null,
      compactingSince: null,
    },
    d: {
      activity: 'idle',
      attention: true,
      headline: null,
      context: null,
      agent: null,
      clipboard: null,
      reminder: null,
      suggestion: null,
      tokens: null,
      background: [],
      remoteControl: null,
      compactingSince: null,
    },
  });

  it('sees only the panes of the active tab, and only the zoomed one when zoomed', () => {
    expect(visibleConversationIds(state)).toEqual(new Set(['b']));
  });

  it('marks tabs and projects with the most urgent reason', () => {
    const [first, second] = state.projects[0]?.tabs ?? [];
    expect(first && tabBadge(first, current)).toBe('finished');
    expect(second && tabBadge(second, current)).toBe('waiting');
    expect(projectBadge(state, state.projects[0] as never, current)).toBe('waiting');
    expect(projectBadge(state, state.projects[1] as never, current)).toBe('finished');
    expect(projectBadge(state, state.projects[1] as never, new Map())).toBeNull();
  });

  it('marks a collapsed project with the most urgent reason of its own and its worktrees conversations', () => {
    const [first, second] = state.projects;
    if (first === undefined || second === undefined) {
      throw new Error('missing projects');
    }
    const worktree = { ...second, worktree: { parentId: first.id, note: '', preserveBranch: false, createdAt: 1 } };
    const withWorktree = { ...state, projects: [first, worktree] };
    const finishedInWorktree = statuses({ d: current.get(id('d')) as ConversationStatus });
    expect(projectBadge(withWorktree, first, finishedInWorktree)).toBeNull();
    expect(collapsedProjectBadge(withWorktree, first, finishedInWorktree)).toBe('finished');
    expect(collapsedProjectBadge(withWorktree, first, current)).toBe('waiting');
    expect(collapsedProjectBadge(state, first, finishedInWorktree)).toBeNull();
  });

  it('sees notified conversations only when their pane is visible in the focused window', () => {
    expect(seenConversationIds(state, true, [id('a'), id('b'), id('d')])).toEqual(['b']);
    expect(seenConversationIds(state, false, [id('b')])).toEqual([]);
    expect(seenConversationIds(null, true, [id('b')])).toEqual([]);
  });
});

describe('background badge', () => {
  const awaiting: ConversationStatus = {
    activity: 'idle',
    attention: false,
    headline: null,
    context: null,
    agent: null,
    clipboard: null,
    reminder: null,
    suggestion: null,
    tokens: null,
    background: [{ id: 'b1', kind: 'command', label: 'npm test', toolUseId: 'tool-1' }],
    remoteControl: null,
    compactingSince: null,
  };

  it('marks an idle conversation that waits on background tasks', () => {
    expect(badgeOf(awaiting)).toBe('background');
    expect(badgeOf({ ...awaiting, activity: 'running' })).toBeNull();
    expect(badgeOf({ ...awaiting, attention: true })).toBe('finished');
  });

  it('ranks it below the reasons that need the user', () => {
    const tabOf = tab('t', ['a', 'b']);
    expect(tabBadge(tabOf, statuses({ a: awaiting }))).toBe('background');
    expect(tabBadge(tabOf, statuses({ a: awaiting, b: { ...awaiting, background: [], attention: true } }))).toBe(
      'finished',
    );
  });

  it('never raises a notification on its own', () => {
    expect(attentionChanges(new Map(), statuses({ a: awaiting }))).toEqual([]);
  });
});
