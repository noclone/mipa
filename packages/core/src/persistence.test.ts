import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  applyEvent,
  type Conversation,
  ConversationId,
  DEFAULT_GROUP_AGENT,
  DEFAULT_WORKSPACE_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  GroupId,
  PaneId,
  ProjectId,
  type Tab,
  TabId,
  TodoId,
  TodoImageId,
  type WorkspaceEvent,
  type WorkspaceState,
} from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadWorkspace, NewerWorkspaceFormatError, serializeWorkspace, WorkspaceStore } from './persistence';

let directory: string;
let filePath: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-persistence-test-'));
  filePath = path.join(directory, 'state', 'workspace.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const singleTab: Tab = {
  id: TabId.parse('t1'),
  name: '1',
  root: { kind: 'pane', id: PaneId.parse('a1'), content: { kind: 'launcher' } },
  panesByRecency: [PaneId.parse('a1')],
  zoomedPaneId: null,
  preview: false,
};

const conversation: Conversation = {
  id: ConversationId.parse('c1'),
  projectId: ProjectId.parse('p1'),
  name: null,
  summary: 'fix the build',
  cwd: '/work/one',
  providerSessionId: 'session-1',
  forkAt: null,
  model: 'opus',
  effort: 'high',
  permissionMode: 'acceptEdits',
  lastActiveAt: 1234,
  coordinatorId: null,
  remoteControlSessionId: null,
  clearedSessionIds: [],
};

const conversationTab: Tab = {
  id: TabId.parse('t3'),
  name: null,
  root: { kind: 'pane', id: PaneId.parse('a3'), content: { kind: 'conversation', conversationId: conversation.id } },
  panesByRecency: [PaneId.parse('a3')],
  zoomedPaneId: null,
  preview: false,
};

const sample = (): WorkspaceState => {
  const events: WorkspaceEvent[] = [
    { type: 'group.created', group: { id: GroupId.parse('g1'), name: 'work', parentId: null }, index: 0 },
    {
      type: 'project.added',
      project: {
        id: ProjectId.parse('p1'),
        name: 'one',
        rootPath: '/work/one',
        tabs: [singleTab],
        activeTabId: singleTab.id,
        baseRef: null,
        worktree: null,
        worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
        todos: [],
        todoSettings: { whenAgentsFinish: '' },
      },
      location: { groupId: GroupId.parse('g1'), index: 0 },
    },
    { type: 'conversation.created', conversation },
    { type: 'tab.created', projectId: ProjectId.parse('p1'), tab: conversationTab, index: 1 },
    { type: 'tab.activated', projectId: ProjectId.parse('p1'), tabId: singleTab.id },
    {
      type: 'project.added',
      project: {
        id: ProjectId.parse('p2'),
        name: 'two',
        rootPath: '/work/two',
        tabs: [],
        activeTabId: null,
        baseRef: null,
        worktree: null,
        worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
        todos: [],
        todoSettings: { whenAgentsFinish: '' },
      },
      location: { groupId: null, index: 0 },
    },
    { type: 'project.activated', projectId: ProjectId.parse('p1') },
  ];
  return events.reduce((state, event) => applyEvent(state, state.revision + 1, event), emptyWorkspace());
};

const writeRaw = async (content: unknown): Promise<void> => {
  const store = new WorkspaceStore(filePath);
  store.schedule(emptyWorkspace());
  await store.flush();
  await writeFile(filePath, typeof content === 'string' ? content : JSON.stringify(content));
};

describe('loadWorkspace', () => {
  it('starts empty when there is no file', async () => {
    expect(await loadWorkspace(filePath)).toEqual({ state: emptyWorkspace(), status: 'missing' });
  });

  it('reads back what the store wrote, with the revision reset', async () => {
    const store = new WorkspaceStore(filePath);
    store.schedule(sample());
    await store.flush();
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state).toEqual({ ...sample(), revision: 0 });
  });

  it('writes the agreed format', () => {
    expect(JSON.parse(serializeWorkspace(sample()))).toEqual({
      format: 'mipa-workspace',
      version: 22,
      workspace: {
        projects: [
          {
            id: 'p1',
            name: 'one',
            rootPath: '/work/one',
            tabs: [
              {
                id: 't1',
                name: '1',
                root: { kind: 'pane', id: 'a1', content: { kind: 'launcher' } },
                panesByRecency: ['a1'],
                zoomedPaneId: null,
                preview: false,
              },
              {
                id: 't3',
                name: null,
                root: { kind: 'pane', id: 'a3', content: { kind: 'conversation', conversationId: 'c1' } },
                panesByRecency: ['a3'],
                zoomedPaneId: null,
                preview: false,
              },
            ],
            activeTabId: 't1',
            baseRef: null,
            worktree: null,
            worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
            todos: [],
            todoSettings: { whenAgentsFinish: '' },
          },
          {
            id: 'p2',
            name: 'two',
            rootPath: '/work/two',
            tabs: [],
            activeTabId: null,
            baseRef: null,
            worktree: null,
            worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
            todos: [],
            todoSettings: { whenAgentsFinish: '' },
          },
        ],
        groups: [{ id: 'g1', name: 'work', parentId: null, projectIds: ['p1'], agent: DEFAULT_GROUP_AGENT }],
        ungroupedProjectIds: ['p2'],
        activeProjectId: 'p1',
        conversations: [
          {
            id: 'c1',
            projectId: 'p1',
            name: null,
            summary: 'fix the build',
            cwd: '/work/one',
            providerSessionId: 'session-1',
            forkAt: null,
            model: 'opus',
            effort: 'high',
            permissionMode: 'acceptEdits',
            lastActiveAt: 1234,
            coordinatorId: null,
            remoteControlSessionId: null,
            clearedSessionIds: [],
          },
        ],
        settings: {
          defaultPermissionMode: 'default',
          resumeAfterRestart: true,
          preventSleep: true,
          terminalFont: null,
          workspaces: DEFAULT_WORKSPACE_SETTINGS,
        },
      },
    });
  });

  const workspaceWith = (workspace: object) => ({
    format: 'mipa-workspace',
    version: 1,
    workspace: { projects: [], groups: [], ungroupedProjectIds: [], activeProjectId: null, ...workspace },
  });
  const bareProject = (id: string, tabs: object[] = [], activeTabId: string | null = null) => ({
    id,
    name: id,
    rootPath: `/${id}`,
    tabs,
    activeTabId,
  });

  it.each<[string, unknown, string]>([
    ['invalid JSON', '{ not json', 'JSON'],
    ['another format', { format: 'other', version: 1, workspace: {} }, 'format'],
    ['a missing field', { format: 'mipa-workspace', version: 1, workspace: { projects: [], groups: [] } }, 'ungrouped'],
    [
      'a project placed twice',
      workspaceWith({
        projects: [bareProject('p1')],
        groups: [{ id: 'g1', name: 'g', projectIds: ['p1'] }],
        ungroupedProjectIds: ['p1'],
      }),
      'placed twice',
    ],
    ['a project placed nowhere', workspaceWith({ projects: [bareProject('p1')] }), 'placed nowhere'],
    ['an unknown project id', workspaceWith({ ungroupedProjectIds: ['ghost'] }), 'not defined'],
    [
      'an invalid tab layout',
      workspaceWith({
        projects: [
          bareProject(
            'p1',
            [
              {
                id: 't1',
                name: '1',
                root: { kind: 'pane', id: 'a', content: { kind: 'launcher' } },
                panesByRecency: [],
                zoomedPaneId: null,
              },
            ],
            't1',
          ),
        ],
        ungroupedProjectIds: ['p1'],
      }),
      'recency',
    ],
    ['an unknown active project', workspaceWith({ activeProjectId: 'ghost' }), 'unknown project'],
    [
      'duplicate group ids',
      workspaceWith({
        groups: [
          { id: 'g1', name: 'a', projectIds: [] },
          { id: 'g1', name: 'b', projectIds: [] },
        ],
      }),
      'already exists',
    ],
  ])('moves aside a file with %s and starts empty', async (_label, content, reason) => {
    await writeRaw(content);
    const loaded = await loadWorkspace(filePath, () => new Date('2026-12-04T10:20:30.000Z'));
    expect(loaded.state).toEqual(emptyWorkspace());
    expect(loaded.status).toBe('recovered');
    const movedTo = `${filePath}.corrupt-2026-12-04T10-20-30.000Z`;
    expect(loaded).toMatchObject({ movedTo, reason: expect.stringContaining(reason) });
    expect(await readdir(path.dirname(filePath))).toEqual([path.basename(movedTo)]);
  });

  it('turns the numbered default tab names of a version 1 file into automatic names', async () => {
    const { revision: _revision, conversations: _conversations, ...workspace } = sample();
    const tab = workspace.projects[0]?.tabs[0];
    if (tab === undefined) {
      throw new Error('the sample has no tab');
    }
    const project = workspace.projects[0];
    const named = { ...tab, id: 't2', name: 'logs', root: { ...tab.root, id: 'a2' }, panesByRecency: ['a2'] };
    await writeRaw({
      format: 'mipa-workspace',
      version: 1,
      workspace: {
        ...workspace,
        projects: [{ ...project, tabs: [{ ...tab, name: '1' }, named] }, workspace.projects[1]],
      },
    });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.projects[0]?.tabs.map((t) => t.name)).toEqual([null, 'logs']);
  });

  it('reads a version 2 file as a workspace without conversations', async () => {
    const { revision: _revision, conversations: _conversations, ...workspace } = sample();
    const project = workspace.projects[0];
    if (project === undefined) {
      throw new Error('the sample has no project');
    }
    await writeRaw({
      format: 'mipa-workspace',
      version: 2,
      workspace: { ...workspace, projects: [{ ...project, tabs: [singleTab] }, workspace.projects[1]] },
    });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.conversations).toEqual([]);
    expect(loaded.state.projects[0]?.tabs).toEqual([singleTab]);
  });

  it('reads a version 3 file written before efforts and settings with their defaults', async () => {
    const { revision: _revision, settings: _settings, ...workspace } = sample();
    await writeRaw({
      format: 'mipa-workspace',
      version: 3,
      workspace: {
        ...workspace,
        conversations: workspace.conversations.map(({ effort: _effort, ...conversation }) => conversation),
      },
    });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.settings).toEqual({
      defaultPermissionMode: 'default',
      resumeAfterRestart: true,
      preventSleep: true,
      terminalFont: null,
      workspaces: DEFAULT_WORKSPACE_SETTINGS,
    });
    expect(loaded.state.conversations[0]?.effort).toBeNull();
  });

  it('moves aside a file showing a conversation it does not define', async () => {
    const { revision: _revision, ...workspace } = sample();
    await writeRaw({ format: 'mipa-workspace', version: 3, workspace: { ...workspace, conversations: [] } });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('recovered');
  });

  it('reads a version 3 file, whose tabs are not previews', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const project of saved.workspace.projects) {
      for (const tab of project.tabs) {
        delete tab.preview;
      }
    }
    await writeRaw({ ...saved, version: 3 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state).toEqual({ ...sample(), revision: 0 });
  });

  it('reads a version 4 file as it is', async () => {
    await writeRaw({ ...JSON.parse(serializeWorkspace(sample())), version: 4 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state).toEqual({ ...sample(), revision: 0 });
  });

  it('reads a version 6 file, whose projects have no pinned base', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const project of saved.workspace.projects) {
      delete project.baseRef;
    }
    await writeRaw({ ...saved, version: 6 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.projects.map((project) => project.baseRef)).toEqual(sample().projects.map(() => null));
  });

  it('reads a version 7 file, whose settings resume chats after a restart', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    delete saved.workspace.settings.resumeAfterRestart;
    await writeRaw({ ...saved, version: 7 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.settings.resumeAfterRestart).toBe(true);
  });

  it('keeps a tab holding the file explorer', async () => {
    const explorerTab: Tab = {
      ...singleTab,
      id: TabId.parse('t9'),
      root: { kind: 'pane', id: PaneId.parse('a9'), content: { kind: 'explorer' } },
      panesByRecency: [PaneId.parse('a9')],
    };
    const base = sample();
    const state = applyEvent(base, base.revision + 1, {
      type: 'tab.created',
      projectId: ProjectId.parse('p1'),
      tab: explorerTab,
      index: 2,
    });
    const store = new WorkspaceStore(filePath);
    store.schedule(state);
    await store.flush();
    const loaded = await loadWorkspace(filePath);
    expect(loaded.state.projects[0]?.tabs[2]).toEqual(explorerTab);
  });

  it('reads a version 21 file, from before the file explorer could open in a tab', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    await writeRaw({ ...saved, version: 21 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.projects).toEqual(sample().projects);
  });

  it('reads a version 20 file, from before diff tabs could show a submodule', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    await writeRaw({ ...saved, version: 20 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.projects).toEqual(sample().projects);
  });

  it('reads a version 19 file, whose settings keep the default terminal font', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    delete saved.workspace.settings.terminalFont;
    await writeRaw({ ...saved, version: 19 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.settings.terminalFont).toBeNull();
  });

  it('reads a version 18 file, whose conversations left no session with a clear', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const conversation of saved.workspace.conversations) {
      delete conversation.clearedSessionIds;
    }
    await writeRaw({ ...saved, version: 18 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.conversations.map((conversation) => conversation.clearedSessionIds)).toEqual([[]]);
  });

  it('reads a version 17 file, whose settings prevent sleep while agents work', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    delete saved.workspace.settings.preventSleep;
    await writeRaw({ ...saved, version: 17 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state.settings.preventSleep).toBe(true);
  });

  it('reads a version 8 file, whose projects are no worktrees and settings have default workspaces', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const project of saved.workspace.projects) {
      delete project.worktree;
      delete project.worktreeSettings;
    }
    delete saved.workspace.settings.workspaces;
    await writeRaw({ ...saved, version: 8 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state).toEqual({ ...sample(), revision: 0 });
  });

  it('places worktrees under their project, with their tabs', async () => {
    const worktreeTab: Tab = {
      id: TabId.parse('t9'),
      name: null,
      root: { kind: 'pane', id: PaneId.parse('a9'), content: { kind: 'launcher' } },
      panesByRecency: [PaneId.parse('a9')],
      zoomedPaneId: null,
      preview: false,
    };
    const worktree = {
      id: ProjectId.parse('w1'),
      name: 'blue-whale',
      rootPath: '/home/me/mipa/workspaces/one/blue-whale',
      tabs: [worktreeTab],
      activeTabId: worktreeTab.id,
      baseRef: null,
      worktree: { parentId: ProjectId.parse('p1'), note: 'fix login', preserveBranch: false, createdAt: 1 },
      worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
      todos: [],
      todoSettings: { whenAgentsFinish: '' },
    };
    const withWorktree = applyEvent(sample(), sample().revision + 1, {
      type: 'project.worktreeAdded',
      project: worktree,
    });
    const store = new WorkspaceStore(filePath);
    store.schedule(withWorktree);
    await store.flush();
    const loaded = await loadWorkspace(filePath);
    expect(loaded.status).toBe('loaded');
    expect(loaded.state).toEqual({ ...withWorktree, revision: 0 });
  });

  it('reads a version 9 file, whose groups have no agent settings, and keeps them from version 10', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const group of saved.workspace.groups) {
      delete group.agent;
    }
    await writeRaw({ ...saved, version: 9 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.state).toEqual({ ...sample(), revision: 0 });
    const agent = {
      systemPrompt: 'Be brief.',
      env: { MODE: 'perso' },
      permissionMode: 'acceptEdits' as const,
      model: 'haiku',
      allowedTools: ['Bash(npm test:*)'],
      deniedTools: [],
    };
    const withAgent = applyEvent(sample(), sample().revision + 1, {
      type: 'group.agentChanged',
      groupId: GroupId.parse('g1'),
      agent,
    });
    const store = new WorkspaceStore(filePath);
    store.schedule(withAgent);
    await store.flush();
    expect((await loadWorkspace(filePath)).state.groups[0]?.agent).toEqual(agent);
  });

  it('reads a version 10 file, whose groups have no model nor tool rules', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const group of saved.workspace.groups) {
      delete group.agent.model;
      delete group.agent.allowedTools;
      delete group.agent.deniedTools;
    }
    await writeRaw({ ...saved, version: 10 });
    expect((await loadWorkspace(filePath)).state).toEqual({ ...sample(), revision: 0 });
  });

  it('reads a version 11 file, whose projects have no TODO list', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const project of saved.workspace.projects) {
      delete project.todos;
    }
    await writeRaw({ ...saved, version: 11 });
    expect((await loadWorkspace(filePath)).state).toEqual({ ...sample(), revision: 0 });
  });

  it('reads a version 15 file, whose groups are all top-level', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const group of saved.workspace.groups) {
      delete group.parentId;
    }
    await writeRaw({ ...saved, version: 15 });
    expect((await loadWorkspace(filePath)).state).toEqual({ ...sample(), revision: 0 });
  });

  it('reads a version 12 file, whose TODO items have no images', async () => {
    const withItem = applyEvent(sample(), sample().revision + 1, {
      type: 'todo.added',
      projectId: ProjectId.parse('p1'),
      item: {
        id: TodoId.parse('t1'),
        text: 'Fix the header',
        status: 'open',
        note: null,
        conversationId: null,
        images: [],
        createdAt: 1,
        updatedAt: 1,
      },
    });
    const saved = JSON.parse(serializeWorkspace(withItem));
    for (const project of saved.workspace.projects) {
      for (const item of project.todos) {
        delete item.images;
      }
    }
    await writeRaw({ ...saved, version: 12 });
    expect((await loadWorkspace(filePath)).state).toEqual({ ...withItem, revision: 0 });
  });

  it('reads a version 14 file and drops the dismissal of the setup script card', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const project of saved.workspace.projects) {
      project.worktreeSettings.setupPromptDismissed = true;
    }
    await writeRaw({ ...saved, version: 14 });
    const loaded = await loadWorkspace(filePath);
    expect(loaded.state).toEqual({ ...sample(), revision: 0 });
    expect(JSON.parse(serializeWorkspace(loaded.state)).workspace.projects[0].worktreeSettings).not.toHaveProperty(
      'setupPromptDismissed',
    );
  });

  it('keeps the images of TODO items', async () => {
    const withImage = applyEvent(sample(), sample().revision + 1, {
      type: 'todo.added',
      projectId: ProjectId.parse('p1'),
      item: {
        id: TodoId.parse('t1'),
        text: 'Fix the header',
        status: 'open',
        note: null,
        conversationId: null,
        images: [{ id: TodoImageId.parse('i1'), mediaType: 'image/png', bytes: 42 }],
        createdAt: 1,
        updatedAt: 1,
      },
    });
    const store = new WorkspaceStore(filePath);
    store.schedule(withImage);
    await store.flush();
    expect((await loadWorkspace(filePath)).state).toEqual({ ...withImage, revision: 0 });
  });

  it('reads a version 13 file, whose conversations have no coordinator and projects no TODO settings', async () => {
    const saved = JSON.parse(serializeWorkspace(sample()));
    for (const project of saved.workspace.projects) {
      delete project.todoSettings;
    }
    for (const savedConversation of saved.workspace.conversations) {
      delete savedConversation.coordinatorId;
    }
    await writeRaw({ ...saved, version: 13 });
    expect((await loadWorkspace(filePath)).state).toEqual({ ...sample(), revision: 0 });
  });

  it('keeps the coordinator of an agent and the TODO settings', async () => {
    const agent: Conversation = { ...conversation, id: ConversationId.parse('c2'), coordinatorId: conversation.id };
    const events: WorkspaceEvent[] = [
      { type: 'conversation.created', conversation: agent },
      {
        type: 'project.todoSettingsChanged',
        projectId: ProjectId.parse('p1'),
        settings: { whenAgentsFinish: 'Run task release' },
      },
    ];
    const withAgent = events.reduce((state, event) => applyEvent(state, state.revision + 1, event), sample());
    const store = new WorkspaceStore(filePath);
    store.schedule(withAgent);
    await store.flush();
    const loaded = (await loadWorkspace(filePath)).state;
    expect(loaded).toEqual({ ...withAgent, revision: 0 });
    expect(loaded.conversations.find((candidate) => candidate.id === agent.id)?.coordinatorId).toBe(conversation.id);
    expect(loaded.projects[0]?.todoSettings.whenAgentsFinish).toBe('Run task release');
  });

  it('keeps subgroups, their order and their projects', async () => {
    const created = (id: string, parentId: string | null, index: number): WorkspaceEvent => ({
      type: 'group.created',
      group: { id: GroupId.parse(id), name: id, parentId: parentId === null ? null : GroupId.parse(parentId) },
      index,
    });
    const events: WorkspaceEvent[] = [
      created('g2', null, 1),
      created('acme', 'g1', 0),
      created('globex', 'g1', 0),
      created('initech', 'g2', 0),
      { type: 'project.moved', projectId: ProjectId.parse('p2'), to: { groupId: GroupId.parse('acme'), index: 0 } },
      { type: 'group.moved', groupId: GroupId.parse('g1'), index: 1 },
    ];
    const nested = events.reduce((state, event) => applyEvent(state, state.revision + 1, event), sample());
    const store = new WorkspaceStore(filePath);
    store.schedule(nested);
    await store.flush();
    const loaded = (await loadWorkspace(filePath)).state;
    const tree = (state: WorkspaceState, parentId: string | null): string[] =>
      state.groups.filter((group) => group.parentId === parentId).map((group) => group.id);
    expect(tree(loaded, null)).toEqual(['g2', 'g1']);
    expect(tree(loaded, 'g1')).toEqual(['globex', 'acme']);
    expect(tree(loaded, 'g2')).toEqual(['initech']);
    expect(loaded.groups.find((group) => group.id === 'acme')?.projectIds).toEqual(['p2']);
    expect(loaded).toEqual({ ...nested, groups: loaded.groups, revision: 0 });
  });

  it('keeps the settings', async () => {
    const store = new WorkspaceStore(filePath);
    const settings = {
      defaultPermissionMode: 'acceptEdits' as const,
      resumeAfterRestart: false,
      preventSleep: false,
      terminalFont: 'Fira Code',
      workspaces: DEFAULT_WORKSPACE_SETTINGS,
    };
    store.schedule({ ...sample(), settings });
    await store.flush();
    expect((await loadWorkspace(filePath)).state.settings).toEqual(settings);
  });

  it('refuses a file from a newer mipa and leaves it untouched', async () => {
    const newer = JSON.stringify({ format: 'mipa-workspace', version: 23, workspace: {} });
    await writeRaw(newer);
    await expect(loadWorkspace(filePath)).rejects.toBeInstanceOf(NewerWorkspaceFormatError);
    expect(await readFile(filePath, 'utf8')).toBe(newer);
  });
});

describe('WorkspaceStore', () => {
  it('coalesces scheduled saves into one write of the latest state', async () => {
    const store = new WorkspaceStore(filePath, { delayMs: 20 });
    store.schedule(emptyWorkspace());
    store.schedule(sample());
    await expect.poll(async () => (await loadWorkspace(filePath)).status).toBe('loaded');
    expect((await loadWorkspace(filePath)).state.projects).toHaveLength(2);
  });

  it('writes immediately on flush, private to the user, leaving no temporary file', async () => {
    const store = new WorkspaceStore(filePath, { delayMs: 60_000 });
    store.schedule(sample());
    await store.flush();
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(filePath))).mode & 0o777).toBe(0o700);
    expect(await readdir(path.dirname(filePath))).toEqual(['workspace.json']);
  });

  it('reports a failed write and keeps accepting saves', async () => {
    const errors: unknown[] = [];
    await writeFile(path.join(directory, 'blocker'), '');
    const blocked = new WorkspaceStore(path.join(directory, 'blocker', 'workspace.json'), {
      onError: (error) => errors.push(error),
    });
    blocked.schedule(sample());
    await blocked.flush();
    expect(errors).toHaveLength(1);
    blocked.schedule(sample());
    await blocked.flush();
    expect(errors).toHaveLength(2);
  });
});
