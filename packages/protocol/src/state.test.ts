import { describe, expect, it } from 'vitest';
import type { WorkspaceEvent } from './events';
import { ConversationId, PaneId, SplitId, TabId } from './layout';
import {
  type Conversation,
  DEFAULT_WORKSPACE_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  GroupId,
  ProjectId,
  type WorkspaceState,
} from './model';
import { applyEvent, emptyWorkspace, InvalidEventError } from './state';

const pid = (value: string): ProjectId => ProjectId.parse(value);
const gid = (value: string): GroupId => GroupId.parse(value);

const replay = (events: WorkspaceEvent[], from: WorkspaceState = emptyWorkspace()): WorkspaceState =>
  events.reduce((state, event) => applyEvent(state, state.revision + 1, event), from);

const addProject = (id: string, groupId: string | null, index: number): WorkspaceEvent => ({
  type: 'project.added',
  project: {
    id: pid(id),
    name: id,
    rootPath: `/work/${id}`,
    tabs: [],
    activeTabId: null,
    baseRef: null,
    worktree: null,
    worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
    todos: [],
    todoSettings: { whenAgentsFinish: '' },
  },
  location: { groupId: groupId === null ? null : gid(groupId), index },
});

const addWorktree = (id: string, parentId: string): WorkspaceEvent => ({
  type: 'project.worktreeAdded',
  project: {
    id: pid(id),
    name: id,
    rootPath: `/workspaces/${id}`,
    tabs: [],
    activeTabId: null,
    baseRef: null,
    worktree: { parentId: pid(parentId), note: '', preserveBranch: false, createdAt: 1 },
    worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
    todos: [],
    todoSettings: { whenAgentsFinish: '' },
  },
});

const createGroup = (id: string, index: number, parentId: string | null = null): WorkspaceEvent => ({
  type: 'group.created',
  group: { id: gid(id), name: id, parentId: parentId === null ? null : gid(parentId) },
  index,
});

const placement = (state: WorkspaceState): Record<string, string[]> => ({
  ungrouped: state.ungroupedProjectIds,
  ...Object.fromEntries(state.groups.map((group) => [group.id, group.projectIds])),
});

const expectEveryProjectPlacedOnce = (state: WorkspaceState): void => {
  const placed = [...state.ungroupedProjectIds, ...state.groups.flatMap((group) => group.projectIds)];
  expect([...placed].sort()).toEqual(
    state.projects
      .filter((project) => project.worktree === null)
      .map((project) => project.id)
      .sort(),
  );
};

const base = (): WorkspaceState =>
  replay([
    createGroup('work', 0),
    createGroup('perso', 1),
    addProject('a', 'work', 0),
    addProject('b', 'work', 1),
    addProject('c', null, 0),
  ]);

describe('worktrees', () => {
  it('adds a worktree under its project without placing it in a list', () => {
    const state = replay([addWorktree('w', 'a')], base());
    expect(state.projects.find((project) => project.id === 'w')?.worktree?.parentId).toBe('a');
    expect(placement(state)).toEqual(placement(base()));
    expectEveryProjectPlacedOnce(state);
  });

  it('refuses a worktree of a worktree, of a missing project, or without its info', () => {
    expect(() => replay([addWorktree('w', 'a'), addWorktree('x', 'w')], base())).toThrow(InvalidEventError);
    expect(() => replay([addWorktree('w', 'missing')], base())).toThrow(InvalidEventError);
    const worktree = addWorktree('w', 'a');
    const plain =
      worktree.type === 'project.worktreeAdded'
        ? { ...worktree, project: { ...worktree.project, worktree: null } }
        : worktree;
    expect(() => replay([plain], base())).toThrow(InvalidEventError);
  });

  it('keeps a worktree attached: it does not move, and its project stays while it exists', () => {
    const state = replay([addWorktree('w', 'a')], base());
    expect(() =>
      replay([{ type: 'project.moved', projectId: pid('w'), to: { groupId: null, index: 0 } }], state),
    ).toThrow(InvalidEventError);
    expect(() => replay([{ type: 'project.removed', projectId: pid('a') }], state)).toThrow(InvalidEventError);
    const removed = replay(
      [
        { type: 'project.removed', projectId: pid('w') },
        { type: 'project.removed', projectId: pid('a') },
      ],
      state,
    );
    expect(removed.projects.map((project) => project.id)).toEqual(['b', 'c']);
  });

  it('updates a worktree’s note and a project’s worktree settings', () => {
    const state = replay(
      [
        addWorktree('w', 'a'),
        {
          type: 'project.worktreeChanged',
          projectId: pid('w'),
          worktree: { parentId: pid('a'), note: 'login bug', preserveBranch: true, createdAt: 1 },
        },
        {
          type: 'project.worktreeSettingsChanged',
          projectId: pid('a'),
          settings: { ...DEFAULT_WORKTREE_SETTINGS, setupScript: 'npm ci' },
        },
      ],
      base(),
    );
    expect(state.projects.find((project) => project.id === 'w')?.worktree).toMatchObject({
      note: 'login bug',
      preserveBranch: true,
    });
    expect(state.projects.find((project) => project.id === 'a')?.worktreeSettings.setupScript).toBe('npm ci');
    expect(() =>
      replay(
        [
          {
            type: 'project.worktreeChanged',
            projectId: pid('w'),
            worktree: { parentId: pid('b'), note: '', preserveBranch: false, createdAt: 1 },
          },
        ],
        state,
      ),
    ).toThrow(InvalidEventError);
  });
});

describe('applyEvent', () => {
  it('builds groups and projects at the given positions', () => {
    const state = base();
    expect(state.revision).toBe(5);
    expect(state.groups.map((group) => group.id)).toEqual(['work', 'perso']);
    expect(placement(state)).toEqual({ ungrouped: ['c'], work: ['a', 'b'], perso: [] });
    expectEveryProjectPlacedOnce(state);
  });

  it('inserts a project before existing ones', () => {
    const state = replay([addProject('d', 'work', 0)], base());
    expect(placement(state).work).toEqual(['d', 'a', 'b']);
  });

  it('renames a project and a group', () => {
    const state = replay(
      [
        { type: 'project.renamed', projectId: pid('a'), name: 'alpha' },
        { type: 'group.renamed', groupId: gid('work'), name: 'Work' },
      ],
      base(),
    );
    expect(state.projects.find((project) => project.id === 'a')?.name).toBe('alpha');
    expect(state.groups[0]?.name).toBe('Work');
  });

  it('pins and unpins the compare base of a project', () => {
    const pinned = replay([{ type: 'project.baseRefChanged', projectId: pid('a'), baseRef: 'origin/develop' }], base());
    expect(pinned.projects.find((project) => project.id === 'a')?.baseRef).toBe('origin/develop');
    const unpinned = replay([{ type: 'project.baseRefChanged', projectId: pid('a'), baseRef: null }], pinned);
    expect(unpinned.projects.find((project) => project.id === 'a')?.baseRef).toBeNull();
  });

  it('removes a project from its list and from the projects', () => {
    const state = replay([{ type: 'project.removed', projectId: pid('a') }], base());
    expect(placement(state).work).toEqual(['b']);
    expect(state.projects.map((project) => project.id)).toEqual(['b', 'c']);
    expectEveryProjectPlacedOnce(state);
  });

  it('moves a project to another group', () => {
    const state = replay(
      [{ type: 'project.moved', projectId: pid('a'), to: { groupId: gid('perso'), index: 0 } }],
      base(),
    );
    expect(placement(state)).toEqual({ ungrouped: ['c'], work: ['b'], perso: ['a'] });
    expectEveryProjectPlacedOnce(state);
  });

  it('moves a project out of every group', () => {
    const state = replay([{ type: 'project.moved', projectId: pid('b'), to: { groupId: null, index: 0 } }], base());
    expect(placement(state)).toEqual({ ungrouped: ['b', 'c'], work: ['a'], perso: [] });
  });

  it('reorders a project within its group, the index counting after removal', () => {
    const state = replay(
      [{ type: 'project.moved', projectId: pid('a'), to: { groupId: gid('work'), index: 1 } }],
      base(),
    );
    expect(placement(state).work).toEqual(['b', 'a']);
  });

  it('sends the projects of a deleted group to the end of the ungrouped list', () => {
    const state = replay([{ type: 'group.deleted', groupId: gid('work') }], base());
    expect(state.groups.map((group) => group.id)).toEqual(['perso']);
    expect(state.ungroupedProjectIds).toEqual(['c', 'a', 'b']);
    expectEveryProjectPlacedOnce(state);
  });

  it('reorders groups', () => {
    const state = replay([{ type: 'group.moved', groupId: gid('work'), index: 1 }], base());
    expect(state.groups.map((group) => group.id)).toEqual(['perso', 'work']);
  });

  it('does not mutate the previous state', () => {
    const before = base();
    const snapshot: unknown = JSON.parse(JSON.stringify(before));
    replay([{ type: 'project.moved', projectId: pid('a'), to: { groupId: null, index: 0 } }], before);
    expect(before).toEqual(snapshot);
  });

  it.each<[string, WorkspaceEvent]>([
    ['a duplicate project', addProject('a', null, 0)],
    ['a duplicate group', createGroup('work', 0)],
    ['an unknown group as destination', addProject('d', 'nope', 0)],
    ['an index past the end', addProject('d', 'work', 3)],
    ['an unknown project', { type: 'project.renamed', projectId: pid('nope'), name: 'x' }],
    ['an unknown group', { type: 'group.deleted', groupId: gid('nope') }],
    ['a move past the end', { type: 'project.moved', projectId: pid('a'), to: { groupId: gid('work'), index: 2 } }],
  ])('rejects %s', (_label, event) => {
    expect(() => replay([event], base())).toThrow(InvalidEventError);
  });

  it('rejects an event whose revision does not follow the state', () => {
    const state = base();
    expect(() => applyEvent(state, state.revision, createGroup('x', 0))).toThrow(InvalidEventError);
    expect(() => applyEvent(state, state.revision + 2, createGroup('x', 0))).toThrow(InvalidEventError);
  });
});

describe('subgroups', () => {
  const nested = (): WorkspaceState =>
    replay([createGroup('acme', 0, 'work'), createGroup('globex', 1, 'work'), addProject('d', 'acme', 0)], base());
  const order = (state: WorkspaceState): [string, string | null][] =>
    state.groups.map((group) => [group.id, group.parentId]);
  const childrenOf = (state: WorkspaceState, parentId: string | null): string[] =>
    state.groups.filter((group) => group.parentId === parentId).map((group) => group.id);

  it('creates subgroups inside a group, ordered among their siblings', () => {
    const state = replay([createGroup('initech', 0, 'work')], nested());
    expect(childrenOf(state, 'work')).toEqual(['initech', 'acme', 'globex']);
    expect(childrenOf(state, null)).toEqual(['work', 'perso']);
    expect(placement(state)).toMatchObject({ acme: ['d'], work: ['a', 'b'] });
    expectEveryProjectPlacedOnce(state);
  });

  it('creates a top-level group at its index among top-level groups only', () => {
    const state = replay([createGroup('club', 1)], nested());
    expect(childrenOf(state, null)).toEqual(['work', 'club', 'perso']);
  });

  it('reorders a subgroup among its siblings', () => {
    const state = replay([{ type: 'group.moved', groupId: gid('globex'), index: 0 }], nested());
    expect(childrenOf(state, 'work')).toEqual(['globex', 'acme']);
    expect(childrenOf(state, null)).toEqual(['work', 'perso']);
  });

  it('reorders top-level groups without moving subgroups out of their group', () => {
    const state = replay([{ type: 'group.moved', groupId: gid('work'), index: 1 }], nested());
    expect(childrenOf(state, null)).toEqual(['perso', 'work']);
    expect(childrenOf(state, 'work')).toEqual(['acme', 'globex']);
  });

  it('moves projects into and out of a subgroup', () => {
    const state = replay(
      [
        { type: 'project.moved', projectId: pid('a'), to: { groupId: gid('globex'), index: 0 } },
        { type: 'project.moved', projectId: pid('d'), to: { groupId: gid('work'), index: 0 } },
      ],
      nested(),
    );
    expect(placement(state)).toMatchObject({ work: ['d', 'b'], acme: [], globex: ['a'] });
  });

  it('sends the projects of a deleted subgroup to the end of its parent group', () => {
    const state = replay([{ type: 'group.deleted', groupId: gid('acme') }], nested());
    expect(childrenOf(state, 'work')).toEqual(['globex']);
    expect(placement(state)).toMatchObject({ ungrouped: ['c'], work: ['a', 'b', 'd'] });
  });

  it('promotes the subgroups of a deleted group to top-level groups in its place', () => {
    const state = replay([{ type: 'group.deleted', groupId: gid('work') }], nested());
    expect(
      order(state)
        .filter(([, parentId]) => parentId === null)
        .map(([id]) => id),
    ).toEqual(['acme', 'globex', 'perso']);
    expect(placement(state)).toMatchObject({ ungrouped: ['c', 'a', 'b'], acme: ['d'] });
    expectEveryProjectPlacedOnce(state);
  });

  it.each<[string, WorkspaceEvent]>([
    ['a subgroup of a subgroup', createGroup('deep', 0, 'acme')],
    ['a subgroup of an unknown group', createGroup('lost', 0, 'nope')],
    ['a subgroup index past its siblings', createGroup('late', 3, 'work')],
    ['a subgroup move past its siblings', { type: 'group.moved', groupId: gid('acme'), index: 2 }],
  ])('rejects %s', (_label, event) => {
    expect(() => replay([event], nested())).toThrow(InvalidEventError);
  });
});

describe('conversations', () => {
  const cid = (value: string): ConversationId => ConversationId.parse(value);
  const conversation = (id: string, projectId: string): Conversation => ({
    id: cid(id),
    projectId: pid(projectId),
    name: null,
    summary: null,
    cwd: `/work/${projectId}`,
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
  const showIn = (projectId: string, tabId: string, conversationIds: string[]): WorkspaceEvent => {
    const panes = conversationIds.map((conversationId, index) => ({
      kind: 'pane' as const,
      id: PaneId.parse(`${tabId}-p${index}`),
      content: { kind: 'conversation' as const, conversationId: cid(conversationId) },
    }));
    const [only] = panes;
    return {
      type: 'tab.created',
      projectId: pid(projectId),
      index: 0,
      tab: {
        id: TabId.parse(tabId),
        name: null,
        root:
          panes.length === 1 && only !== undefined
            ? only
            : {
                kind: 'split',
                id: SplitId.parse(`${tabId}-s`),
                direction: 'row',
                children: panes,
                weights: panes.map(() => 1 / panes.length),
              },
        panesByRecency: panes.map((pane) => pane.id),
        zoomedPaneId: null,
        preview: false,
      },
    };
  };
  const created = (id: string, projectId: string): WorkspaceEvent => ({
    type: 'conversation.created',
    conversation: conversation(id, projectId),
  });

  it('creates and updates conversations, and shows one in a pane of its project', () => {
    const state = replay(
      [
        created('x', 'a'),
        { type: 'conversation.updated', conversation: { ...conversation('x', 'a'), name: 'refactor' } },
        showIn('a', 't1', ['x']),
      ],
      base(),
    );
    expect(state.conversations.map((c) => [c.id, c.name])).toEqual([['x', 'refactor']]);
  });

  it('refuses a conversation shown in another project, twice, or unknown', () => {
    const state = replay([created('x', 'a')], base());
    expect(() => replay([showIn('b', 't1', ['x'])], state)).toThrow(InvalidEventError);
    expect(() => replay([showIn('a', 't1', ['x', 'x'])], state)).toThrow(InvalidEventError);
    expect(() => replay([showIn('a', 't1', ['x']), showIn('a', 't2', ['x'])], state)).toThrow(InvalidEventError);
    expect(() => replay([showIn('a', 't1', ['nope'])], state)).toThrow(InvalidEventError);
  });

  it('moves a conversation to another project only while no pane shows it', () => {
    const state = replay([created('x', 'a'), created('y', 'a'), showIn('a', 't1', ['x'])], base());
    const moved = replay([{ type: 'conversation.updated', conversation: conversation('y', 'b') }], state);
    expect(moved.conversations.find((c) => c.id === 'y')?.projectId).toBe('b');
    expect(() => replay([{ type: 'conversation.updated', conversation: conversation('x', 'b') }], state)).toThrow(
      InvalidEventError,
    );
  });

  it('forgets the conversations of a removed project', () => {
    const state = replay(
      [created('x', 'a'), created('y', 'b'), { type: 'project.removed', projectId: pid('a') }],
      base(),
    );
    expect(state.conversations.map((c) => c.id)).toEqual(['y']);
  });
});

describe('settings', () => {
  it('replaces the settings', () => {
    const state = emptyWorkspace();
    const next = applyEvent(state, state.revision + 1, {
      type: 'settings.updated',
      settings: {
        defaultPermissionMode: 'acceptEdits',
        resumeAfterRestart: true,
        preventSleep: true,
        terminalFont: null,
        workspaces: DEFAULT_WORKSPACE_SETTINGS,
      },
    });
    expect(next.settings).toEqual({
      defaultPermissionMode: 'acceptEdits',
      resumeAfterRestart: true,
      preventSleep: true,
      terminalFont: null,
      workspaces: DEFAULT_WORKSPACE_SETTINGS,
    });
    expect(state.settings.defaultPermissionMode).toBe('default');
  });
});
