import { describe, expect, it } from 'vitest';
import type { WorkspaceEvent } from './events';
import { type LayoutNode, PaneId, SplitId, type Tab, TabId, tabProblems } from './layout';
import { DEFAULT_WORKTREE_SETTINGS, ProjectId, type WorkspaceState } from './model';
import { applyEvent, emptyWorkspace, InvalidEventError } from './state';

const pane = (id: string): LayoutNode => ({ kind: 'pane', id: PaneId.parse(id), content: { kind: 'launcher' } });

const split = (id: string, direction: 'row' | 'column', children: LayoutNode[], weights?: number[]): LayoutNode => ({
  kind: 'split',
  id: SplitId.parse(id),
  direction,
  children,
  weights: weights ?? children.map(() => 1 / children.length),
});

const tab = (id: string, root: LayoutNode, recency?: string[]): Tab => {
  const panes: string[] = [];
  const walk = (node: LayoutNode): void => {
    if (node.kind === 'pane') {
      panes.push(node.id);
    } else {
      node.children.forEach(walk);
    }
  };
  walk(root);
  return {
    id: TabId.parse(id),
    name: id,
    root,
    panesByRecency: (recency ?? panes).map((paneId) => PaneId.parse(paneId)),
    zoomedPaneId: null,
    preview: false,
  };
};

const projectId = ProjectId.parse('p');

const replay = (events: WorkspaceEvent[], from: WorkspaceState = emptyWorkspace()): WorkspaceState =>
  events.reduce((state, event) => applyEvent(state, state.revision + 1, event), from);

const withProject = (): WorkspaceState =>
  replay([
    {
      type: 'project.added',
      project: {
        id: projectId,
        name: 'p',
        rootPath: '/p',
        tabs: [tab('t1', pane('a'))],
        activeTabId: TabId.parse('t1'),
        baseRef: null,
        worktree: null,
        worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
        todos: [],
        todoSettings: { whenAgentsFinish: '' },
      },
      location: { groupId: null, index: 0 },
    },
  ]);

const tabIds = (state: WorkspaceState): string[] => state.projects[0]?.tabs.map((t) => t.id) ?? [];
const activeTab = (state: WorkspaceState): string | null | undefined => state.projects[0]?.activeTabId;

describe('tabProblems', () => {
  it('accepts a normalized layout', () => {
    expect(
      tabProblems(tab('t', split('s', 'row', [pane('a'), split('col', 'column', [pane('b'), pane('c')])]))),
    ).toEqual([]);
  });

  it.each<[string, Tab]>([
    ['a split with one child', tab('t', split('s', 'row', [pane('a')]))],
    ['weights that do not sum to one', tab('t', split('s', 'row', [pane('a'), pane('b')], [0.5, 0.6]))],
    ['a weight count mismatch', tab('t', split('s', 'row', [pane('a'), pane('b')], [1]))],
    [
      'a nested split of the same direction',
      tab('t', split('s', 'row', [pane('a'), split('n', 'row', [pane('b'), pane('c')])])),
    ],
    ['a duplicate node id', tab('t', split('s', 'row', [pane('a'), pane('a')]), ['a'])],
    ['a recency list missing a pane', tab('t', split('s', 'row', [pane('a'), pane('b')]), ['a'])],
    ['a recency list with a stranger', tab('t', pane('a'), ['a', 'x'])],
    ['an empty recency list', tab('t', pane('a'), [])],
    ['a zoom on a missing pane', { ...tab('t', pane('a')), zoomedPaneId: PaneId.parse('x') }],
  ])('reports %s', (_label, candidate) => {
    expect(tabProblems(candidate)).not.toEqual([]);
  });
});

describe('tab events', () => {
  it('creates tabs at a position without stealing the active tab', () => {
    const state = replay([{ type: 'tab.created', projectId, tab: tab('t0', pane('z')), index: 0 }], withProject());
    expect(tabIds(state)).toEqual(['t0', 't1']);
    expect(activeTab(state)).toBe('t1');
  });

  it('makes the first tab of an empty project active', () => {
    const state = replay(
      [
        { type: 'tab.closed', projectId, tabId: TabId.parse('t1') },
        { type: 'tab.created', projectId, tab: tab('t2', pane('b')), index: 0 },
      ],
      withProject(),
    );
    expect(activeTab(state)).toBe('t2');
  });

  it('activates the next tab, or the previous one, when the active tab closes', () => {
    const base = replay(
      [
        { type: 'tab.created', projectId, tab: tab('t2', pane('b')), index: 1 },
        { type: 'tab.created', projectId, tab: tab('t3', pane('c')), index: 2 },
        { type: 'tab.activated', projectId, tabId: TabId.parse('t2') },
      ],
      withProject(),
    );
    const afterMiddle = replay([{ type: 'tab.closed', projectId, tabId: TabId.parse('t2') }], base);
    expect(activeTab(afterMiddle)).toBe('t3');
    const afterLast = replay([{ type: 'tab.closed', projectId, tabId: TabId.parse('t3') }], afterMiddle);
    expect(activeTab(afterLast)).toBe('t1');
    const afterAll = replay([{ type: 'tab.closed', projectId, tabId: TabId.parse('t1') }], afterLast);
    expect(activeTab(afterAll)).toBeNull();
  });

  it('keeps the active tab when another one closes', () => {
    const state = replay(
      [
        { type: 'tab.created', projectId, tab: tab('t2', pane('b')), index: 1 },
        { type: 'tab.closed', projectId, tabId: TabId.parse('t2') },
      ],
      withProject(),
    );
    expect(activeTab(state)).toBe('t1');
  });

  it('replaces a tab and reorders tabs', () => {
    const updated = tab('t1', split('s', 'column', [pane('a'), pane('b')]), ['b', 'a']);
    const state = replay(
      [
        { type: 'tab.updated', projectId, tab: updated },
        { type: 'tab.created', projectId, tab: tab('t2', pane('c')), index: 1 },
        { type: 'tab.moved', projectId, tabId: TabId.parse('t2'), index: 0 },
      ],
      withProject(),
    );
    expect(tabIds(state)).toEqual(['t2', 't1']);
    expect(state.projects[0]?.tabs[1]).toEqual(updated);
  });

  it('forgets the active project when it is removed', () => {
    const state = replay(
      [
        { type: 'project.activated', projectId },
        { type: 'project.removed', projectId },
      ],
      withProject(),
    );
    expect(state.activeProjectId).toBeNull();
  });

  it.each<[string, WorkspaceEvent]>([
    ['an invalid layout', { type: 'tab.updated', projectId, tab: tab('t1', split('s', 'row', [pane('a')])) }],
    ['an unknown tab update', { type: 'tab.updated', projectId, tab: tab('nope', pane('a')) }],
    ['a duplicate tab id', { type: 'tab.created', projectId, tab: tab('t1', pane('x')), index: 0 }],
    ['a new tab reusing a pane', { type: 'tab.created', projectId, tab: tab('t2', pane('a')), index: 0 }],
    ['an unknown tab activation', { type: 'tab.activated', projectId, tabId: TabId.parse('nope') }],
    ['a move past the end', { type: 'tab.moved', projectId, tabId: TabId.parse('t1'), index: 1 }],
    ['an unknown project activation', { type: 'project.activated', projectId: ProjectId.parse('nope') }],
    [
      'a project whose active tab is missing',
      {
        type: 'project.added',
        project: {
          id: ProjectId.parse('q'),
          name: 'q',
          rootPath: '/q',
          tabs: [],
          activeTabId: TabId.parse('t9'),
          baseRef: null,
          worktree: null,
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: { whenAgentsFinish: '' },
        },
        location: { groupId: null, index: 0 },
      },
    ],
    [
      'a project with tabs and no active tab',
      {
        type: 'project.added',
        project: {
          id: ProjectId.parse('q'),
          name: 'q',
          rootPath: '/q',
          tabs: [tab('t9', pane('q'))],
          activeTabId: null,
          baseRef: null,
          worktree: null,
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: { whenAgentsFinish: '' },
        },
        location: { groupId: null, index: 0 },
      },
    ],
  ])('rejects %s', (_label, event) => {
    expect(() => replay([event], withProject())).toThrow(InvalidEventError);
  });
});
