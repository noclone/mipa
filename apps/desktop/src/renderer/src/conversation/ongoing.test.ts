import {
  type Conversation,
  type ConversationId,
  type ConversationStatus,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type PaneId,
  type Project,
  type ProjectId,
  type SplitId,
  type Tab,
  type TabId,
  type WorkspaceState,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { ongoingConversations, ongoingTree, waitingCount } from './ongoing';

const id = (value: string) => value as ConversationId;

const conversation = (
  conversationId: string,
  projectId: string,
  lastActiveAt = 0,
  name: string | null = null,
): Conversation => ({
  id: id(conversationId),
  projectId: projectId as ProjectId,
  name,
  summary: null,
  cwd: '/work',
  providerSessionId: null,
  forkAt: null,
  model: null,
  permissionMode: 'default',
  effort: null,
  lastActiveAt,
  coordinatorId: null,
  remoteControlSessionId: null,
  clearedSessionIds: [],
});

const tab = (tabId: string, conversations: string[]): Tab => {
  const panes = conversations.map((conversationId, index) => ({
    kind: 'pane' as const,
    id: `${tabId}-${index}` as PaneId,
    content: { kind: 'conversation' as const, conversationId: id(conversationId) },
  }));
  return {
    id: tabId as TabId,
    name: null,
    root: {
      kind: 'split',
      id: `${tabId}-s` as SplitId,
      direction: 'row',
      weights: panes.map(() => 1),
      children: panes,
    },
    panesByRecency: panes.map((pane) => pane.id),
    zoomedPaneId: null,
    preview: false,
  };
};

const statuses = (entries: Record<string, ConversationStatus>) =>
  new Map(Object.entries(entries).map(([key, status]) => [id(key), status]));

const project: Project = {
  id: 'p1' as ProjectId,
  name: 'one',
  rootPath: '/one',
  tabs: [tab('t1', ['a', 'b']), tab('t2', ['c'])],
  activeTabId: 't1' as TabId,
  baseRef: null,
  worktree: null,
  worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
  todos: [],
  todoSettings: { whenAgentsFinish: '' },
};

const state: WorkspaceState = {
  ...emptyWorkspace(),
  projects: [project],
  ungroupedProjectIds: [project.id],
  activeProjectId: project.id,
  conversations: [
    conversation('a', 'p1', 1, 'Alpha'),
    conversation('b', 'p1'),
    conversation('c', 'p1'),
    conversation('d', 'p1', 5),
    conversation('e', 'p1', 9),
    conversation('f', 'p1', 7),
    conversation('g', 'p2'),
  ],
};

describe('ongoingConversations', () => {
  it('lists the conversations shown in the tabs, then the busy ones in the background', () => {
    const current = statuses({
      b: {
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
      c: {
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
      e: {
        activity: 'starting',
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
      g: {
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
    expect(ongoingConversations(state, project, current, id('b'))).toEqual([
      { id: 'a', title: 'Alpha', state: 'idle', current: false },
      { id: 'b', title: 'New conversation', state: 'waiting', current: true },
      { id: 'c', title: 'New conversation', state: 'working', current: false },
      { id: 'e', title: 'New conversation', state: 'working', current: false },
      { id: 'd', title: 'New conversation', state: 'finished', current: false },
    ]);
  });

  it('keeps a conversation that waits on background tasks, with its own state', () => {
    const current = statuses({
      f: {
        activity: 'idle',
        attention: false,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [{ id: 'b1', kind: 'agent', label: 'Mockups', toolUseId: null }],
        remoteControl: null,
        compactingSince: null,
      },
    });
    expect(ongoingConversations(state, project, current, null).map((entry) => [entry.id, entry.state])).toEqual([
      ['a', 'idle'],
      ['b', 'idle'],
      ['c', 'idle'],
      ['f', 'background'],
    ]);
  });

  it('lists nothing for a project without conversations', () => {
    const empty: Project = { ...project, id: 'p3' as ProjectId, tabs: [] };
    expect(ongoingConversations(state, empty, new Map(), null)).toEqual([]);
  });
});

describe('ongoingTree', () => {
  const linked = (
    conversationId: string,
    projectId: string,
    name: string,
    coordinatorId: string | null,
  ): Conversation => ({
    ...conversation(conversationId, projectId, 0, name),
    coordinatorId: coordinatorId as ConversationId,
    remoteControlSessionId: null,
    clearedSessionIds: [],
  });
  const worktree = (projectId: string, name: string, tabs: Tab[]): Project => ({
    ...project,
    id: projectId as ProjectId,
    name,
    rootPath: `/ws/${name}`,
    tabs,
    worktree: { parentId: project.id, note: '', preserveBranch: false, createdAt: 1 },
  });
  const tree = ongoingTree(
    {
      ...state,
      projects: [
        { ...project, tabs: [tab('t1', ['coord', 'plain', 'here']), tab('t2', ['coord2'])] },
        worktree('w1', 'auto-scroll', [tab('t3', ['away', 'sub'])]),
        worktree('w2', 'manual', [tab('t4', ['own'])]),
        worktree('w3', 'orphaned', [tab('t5', ['lost'])]),
        worktree('w4', 'shared', [tab('t6', ['helper', 'mine'])]),
      ],
      conversations: [
        linked('coord', 'p1', 'Coordinator · one', null),
        linked('coord2', 'p1', 'Coordinator · one 2', null),
        linked('plain', 'p1', 'Plain', null),
        linked('here', 'p1', 'Login check', 'coord'),
        linked('away', 'w1', 'Auto-scroll after send', 'coord'),
        linked('sub', 'w1', 'Sub agent', 'away'),
        linked('own', 'w2', 'Own work', null),
        linked('closed', 'p1', 'Coordinator · closed', null),
        linked('lost', 'w3', 'Lost agent', 'closed'),
        linked('helper', 'w4', 'Helper', 'coord2'),
        linked('mine', 'w4', 'Mine', null),
      ],
    },
    new Map(),
    id('away'),
  );
  const shape = (projectId: string) =>
    (tree.rows.get(projectId as ProjectId) ?? []).map((row) => [
      row.title,
      row.agents.map((agent) => [agent.title, agent.worktree?.name ?? null, agent.current]),
    ]);

  it('nests the agents a shown coordinator started under it, with the worktree they run in', () => {
    expect(shape('p1')).toEqual([
      [
        'Coordinator · one',
        [
          ['Login check', null, false],
          ['Auto-scroll after send', 'auto-scroll', true],
          ['Sub agent', 'auto-scroll', false],
        ],
      ],
      ['Plain', []],
      ['Coordinator · one 2', [['Helper', 'shared', false]]],
    ]);
    expect(shape('w1')).toEqual([]);
    expect(shape('w2')).toEqual([['Own work', []]]);
    expect(shape('w4')).toEqual([['Mine', []]]);
  });

  it('keeps an agent in its own place when its coordinator is not shown', () => {
    expect(shape('w3')).toEqual([['Lost agent', []]]);
  });

  it('says which coordinator started the agents of a worktree', () => {
    expect([...tree.startedBy]).toEqual([
      ['w1', 'Coordinator · one'],
      ['w3', 'Coordinator · closed'],
      ['w4', 'Coordinator · one 2'],
    ]);
  });

  it('folds a worktree whose conversations are all listed under a coordinator', () => {
    expect([...tree.folded]).toEqual(['w1']);
  });
});

describe('waitingCount', () => {
  it('counts the known conversations that wait for an answer', () => {
    const current = statuses({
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
      g: {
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
      z: {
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
    });
    expect(waitingCount(state, current)).toBe(2);
  });
});
