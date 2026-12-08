import {
  type ConversationId,
  DEFAULT_TODO_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  layoutConversationIds,
  type PaneId,
  PaneId as PaneIdSchema,
  ProjectId,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { FakeProvider } from '../conversations/fake-provider';
import { ConversationManager } from '../conversations/manager';
import type { Prompt } from '../conversations/provider';
import { NO_TOKENS } from '../conversations/token-meter';
import { newTab } from '../tabs';
import { Workspace } from '../workspace';
import { AgentFolders, worktreeNote } from './agent-folders';

const textPrompt = (text: string): Prompt => ({ text, attachments: [] });

const setup = async () => {
  let counter = 0;
  const newId = (): string => `id-${++counter}`;
  const workspace = new Workspace(emptyWorkspace(), { newId, isDirectory: async () => true, now: () => 1000 });
  const provider = new FakeProvider();
  const created: { parentId: ProjectId; name: string | null; note: string }[] = [];
  const repositories = new Set<string>(['/work/app']);
  let release: (() => void) | null = null;
  const options = { slow: false };
  const folders = new AgentFolders({
    workspace,
    statuses: () => manager.statuses(),
    inRepository: async (rootPath) => [...repositories].some((root) => rootPath.startsWith(root)),
    createWorktree: async (parentId, name, note) => {
      created.push({ parentId, name, note });
      if (options.slow) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      const id = ProjectId.parse(`wt-${created.length}`);
      const tab = newTab({ newId }, null);
      const setupTab = newTab({ newId }, 'Setup', {
        kind: 'pane',
        id: PaneIdSchema.parse(newId()),
        content: { kind: 'launcher' },
      });
      await workspace.update(() => [
        {
          type: 'project.worktreeAdded',
          project: {
            id,
            name: `Worktree ${created.length}`,
            rootPath: `/work/app-wt-${created.length}`,
            tabs: [tab, setupTab],
            activeTabId: setupTab.id,
            baseRef: null,
            worktree: { parentId, note, preserveBranch: false, createdAt: 1 },
            worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
            todos: [],
            todoSettings: DEFAULT_TODO_SETTINGS,
          },
        },
        { type: 'project.activated', projectId: id },
      ]);
      return id;
    },
    newId,
  });
  const manager: ConversationManager = new ConversationManager(workspace, {
    provider,
    newId,
    now: () => 1000,
    beforePrompt: (conversationId, text) => folders.beforePrompt(conversationId, text),
  });
  manager.start();
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const open = async (target: ProjectId): Promise<ConversationId> => {
    const { paneId } = await workspace.execute('tab.create', { projectId: target });
    return (await workspace.execute('pane.openConversation', { paneId: paneId as PaneId, conversationId: null }))
      .conversationId;
  };
  const conversation = (id: ConversationId) => workspace.state.conversations.find((candidate) => candidate.id === id);
  const startedIn = async (target: ProjectId, sessionId: string): Promise<ConversationId> => {
    const id = await open(target);
    await manager.prompt(id, textPrompt('first'));
    provider.last.listener.started({ sessionId, model: null });
    await Promise.resolve();
    return id;
  };
  const endTurn = (): void => provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
  const shownIn = (target: ProjectId): ConversationId[] =>
    workspace.state.projects
      .find((project) => project.id === target)
      ?.tabs.flatMap((tab) => layoutConversationIds(tab.root)) ?? [];
  return {
    workspace,
    provider,
    manager,
    folders,
    projectId,
    created,
    repositories,
    options,
    release: () => release?.(),
    open,
    conversation,
    startedIn,
    endTurn,
    shownIn,
  };
};

describe('one active agent per folder', () => {
  it('starts a conversation where it is when no other agent is active there', async () => {
    const { manager, provider, projectId, created, open, conversation } = await setup();
    const id = await open(projectId);
    await manager.prompt(id, textPrompt('hello'));
    expect(created).toEqual([]);
    expect(conversation(id)?.projectId).toBe(projectId);
    expect(provider.last.options.cwd).toBe('/work/app');
  });

  it('moves a new conversation to a new worktree of the project at its first message while another agent works there', async () => {
    const { workspace, manager, provider, projectId, created, open, conversation, startedIn, shownIn } = await setup();
    const busy = await startedIn(projectId, 'session-busy');
    const id = await open(projectId);
    await manager.prompt(id, textPrompt('Add a dark theme\nwith details'));
    expect(created).toEqual([{ parentId: projectId, name: null, note: 'Add a dark theme' }]);
    expect(conversation(id)).toMatchObject({ projectId: 'wt-1', cwd: '/work/app-wt-1' });
    expect(conversation(busy)?.projectId).toBe(projectId);
    expect(shownIn(projectId)).toEqual([busy]);
    const worktree = workspace.state.projects.find((project) => project.id === 'wt-1');
    expect(worktree?.tabs[0]?.root).toMatchObject({
      kind: 'pane',
      content: { kind: 'conversation', conversationId: id },
    });
    expect(worktree?.activeTabId).toBe(worktree?.tabs[0]?.id);
    expect(workspace.state.activeProjectId).toBe('wt-1');
    expect(provider.last.options.cwd).toBe('/work/app-wt-1');
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['Add a dark theme\nwith details']);
  });

  it('counts an agent that already ran and is still shown, but not one whose tab was closed', async () => {
    const { workspace, manager, projectId, created, open, conversation, startedIn, endTurn } = await setup();
    const finished = await startedIn(projectId, 'session-done');
    endTurn();
    const second = await open(projectId);
    await manager.prompt(second, textPrompt('next'));
    expect(conversation(second)?.projectId).toBe('wt-1');

    const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
    const tab = project?.tabs.find((candidate) => layoutConversationIds(candidate.root).includes(finished));
    if (tab === undefined) {
      throw new Error('missing tab');
    }
    await workspace.execute('tab.close', { tabId: tab.id });
    const third = await open(projectId);
    await manager.prompt(third, textPrompt('again'));
    expect(created).toHaveLength(1);
    expect(conversation(third)?.projectId).toBe(projectId);
  });

  it('does not count a conversation opened without any message', async () => {
    const { manager, projectId, created, open, conversation } = await setup();
    await open(projectId);
    const second = await open(projectId);
    await manager.prompt(second, textPrompt('hello'));
    expect(created).toEqual([]);
    expect(conversation(second)?.projectId).toBe(projectId);
  });

  it('leaves a conversation that already started where it is', async () => {
    const { workspace, manager, projectId, created, conversation, startedIn, endTurn } = await setup();
    const first = await startedIn(projectId, 'session-first');
    endTurn();
    const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
    const tab = project?.tabs.find((candidate) => layoutConversationIds(candidate.root).includes(first));
    if (tab === undefined) {
      throw new Error('missing tab');
    }
    await workspace.execute('tab.close', { tabId: tab.id });
    await startedIn(projectId, 'session-second');
    await workspace.execute('conversation.show', { conversationId: first });
    await manager.prompt(first, textPrompt('continue'));
    expect(created).toEqual([]);
    expect(conversation(first)?.projectId).toBe(projectId);
  });

  it('moves a fork at its first message, since its source is active in the folder', async () => {
    const { manager, provider, projectId, created, conversation, startedIn, endTurn } = await setup();
    const source = await startedIn(projectId, 'session-source');
    endTurn();
    provider.latestForkPoint = async () => 'last-answer';
    const { conversationId: forked } = await manager.fork(source, 'right', 'try another way');
    expect(created).toHaveLength(1);
    expect(conversation(forked)).toMatchObject({ projectId: 'wt-1', forkAt: 'last-answer' });
    expect(provider.last.options).toMatchObject({
      cwd: '/work/app-wt-1',
      resume: 'session-source',
      forkAt: 'last-answer',
    });
  });

  it('creates the new worktree from the project of a busy worktree', async () => {
    const { manager, projectId, created, open, conversation, startedIn } = await setup();
    const first = await open(projectId);
    await manager.prompt(first, textPrompt('task one'));
    const other = await startedIn(projectId, 'session-other');
    expect(conversation(other)?.projectId).toBe('wt-1');
    const third = await open(ProjectId.parse('wt-1'));
    await manager.prompt(third, textPrompt('task three'));
    expect(created.map((entry) => entry.parentId)).toEqual([projectId, projectId]);
    expect(conversation(third)?.projectId).toBe('wt-2');
  });

  it('leaves the conversation in place in a folder outside any git repository', async () => {
    const { workspace, manager, created, conversation, open, startedIn } = await setup();
    const { projectId: plain } = await workspace.execute('project.add', { rootPath: '/notes' });
    await startedIn(plain, 'session-notes');
    const second = await open(plain);
    await manager.prompt(second, textPrompt('hello'));
    expect(created).toEqual([]);
    expect(conversation(second)?.projectId).toBe(plain);
  });

  it('moves the second of two conversations sending their first message at once', async () => {
    const { manager, projectId, created, open, conversation } = await setup();
    const first = await open(projectId);
    const second = await open(projectId);
    await Promise.all([manager.prompt(first, textPrompt('one')), manager.prompt(second, textPrompt('two'))]);
    expect(created).toHaveLength(1);
    expect(conversation(first)?.projectId).toBe(projectId);
    expect(conversation(second)?.projectId).toBe('wt-1');
  });

  it('creates one worktree when a second message is sent during the move', async () => {
    const { manager, provider, projectId, created, options, release, open, conversation, startedIn } = await setup();
    await startedIn(projectId, 'session-busy');
    const id = await open(projectId);
    options.slow = true;
    const first = manager.prompt(id, textPrompt('one'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = manager.prompt(id, textPrompt('two'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([first, second]);
    expect(created).toHaveLength(1);
    expect(conversation(id)?.projectId).toBe('wt-1');
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['one']);
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['one', 'two']);
  });

  it('keeps the first line of the message, shortened, as the worktree note', () => {
    expect(worktreeNote('  Fix it\nmore')).toBe('Fix it');
    expect(worktreeNote('x'.repeat(100))).toBe(`${'x'.repeat(79)}…`);
  });

  it('places a coordinator in a new worktree only when the folder is taken', async () => {
    const { folders, projectId, created, startedIn } = await setup();
    expect(await folders.folderFor(projectId, 'TODO coordinator')).toBe(projectId);
    await startedIn(projectId, 'session-busy');
    expect(await folders.folderFor(projectId, 'TODO coordinator')).toBe('wt-1');
    expect(created).toEqual([{ parentId: projectId, name: null, note: 'TODO coordinator' }]);
  });
});
