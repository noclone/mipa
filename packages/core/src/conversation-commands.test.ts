import {
  activePaneId,
  DEFAULT_WORKSPACE_SETTINGS,
  emptyWorkspace,
  type PaneId,
  type ProjectId,
  type Tab,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { CommandError } from './errors';
import { Workspace } from './workspace';

const setup = async () => {
  let counter = 0;
  const workspace = new Workspace(emptyWorkspace(), {
    newId: () => `id-${++counter}`,
    isDirectory: async () => true,
    now: () => 4242,
  });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/a' });
  const activeTab = (id: ProjectId = projectId): Tab => {
    const project = workspace.state.projects.find((candidate) => candidate.id === id);
    const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
    if (tab === undefined) {
      throw new Error('no active tab');
    }
    return tab;
  };
  const pane = (id: ProjectId = projectId): PaneId => activePaneId(activeTab(id));
  return { workspace, projectId, activeTab, pane };
};

const expectCommandError = async (promise: Promise<unknown>, code: string): Promise<void> => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(CommandError);
  expect((error as CommandError).code).toBe(code);
};

describe('conversation commands', () => {
  it('creates a conversation in the project root and shows it in the launcher pane', async () => {
    const { workspace, projectId, activeTab, pane } = await setup();
    const paneId = pane();
    const { conversationId } = await workspace.execute('pane.openConversation', { paneId, conversationId: null });
    expect(workspace.state.conversations).toEqual([
      {
        id: conversationId,
        projectId,
        name: null,
        summary: null,
        cwd: '/work/a',
        providerSessionId: null,
        forkAt: null,
        model: null,
        effort: null,
        permissionMode: 'default',
        lastActiveAt: 4242,
        coordinatorId: null,
        remoteControlSessionId: null,
        clearedSessionIds: [],
      },
    ]);
    expect(activeTab().root).toEqual({ kind: 'pane', id: paneId, content: { kind: 'conversation', conversationId } });
  });

  it('starts a new conversation in the default permission mode of the settings', async () => {
    const { workspace, pane } = await setup();
    await workspace.execute('settings.update', {
      settings: {
        defaultPermissionMode: 'acceptEdits',
        resumeAfterRestart: true,
        preventSleep: true,
        terminalFont: null,
        workspaces: DEFAULT_WORKSPACE_SETTINGS,
      },
    });
    expect(workspace.state.settings).toEqual({
      defaultPermissionMode: 'acceptEdits',
      resumeAfterRestart: true,
      preventSleep: true,
      terminalFont: null,
      workspaces: DEFAULT_WORKSPACE_SETTINGS,
    });
    await workspace.execute('pane.openConversation', { paneId: pane(), conversationId: null });
    expect(workspace.state.conversations.map((conversation) => conversation.permissionMode)).toEqual(['acceptEdits']);
  });

  it('reopens an existing conversation of the same project in a launcher pane', async () => {
    const { workspace, projectId, activeTab, pane } = await setup();
    const { conversationId } = await workspace.execute('pane.openConversation', {
      paneId: pane(),
      conversationId: null,
    });
    await workspace.execute('tab.close', { tabId: activeTab().id });
    await workspace.execute('tab.create', { projectId });
    await workspace.execute('pane.openConversation', { paneId: pane(), conversationId });
    expect(activeTab().root).toMatchObject({ content: { kind: 'conversation', conversationId } });
    expect(workspace.state.conversations).toHaveLength(1);
  });

  it('refuses to show a conversation twice, in a busy pane, or in another project', async () => {
    const { workspace, projectId, pane } = await setup();
    const first = pane();
    const { conversationId } = await workspace.execute('pane.openConversation', {
      paneId: first,
      conversationId: null,
    });
    await expectCommandError(
      workspace.execute('pane.openConversation', { paneId: first, conversationId: null }),
      'conflict',
    );
    const { paneId: second } = await workspace.execute('pane.split', { paneId: first, direction: 'row' });
    await expectCommandError(
      workspace.execute('pane.openConversation', { paneId: second, conversationId }),
      'conflict',
    );
    const { projectId: other } = await workspace.execute('project.add', { rootPath: '/work/b' });
    expect(other).not.toBe(projectId);
    await expectCommandError(
      workspace.execute('pane.openConversation', { paneId: pane(other), conversationId }),
      'invalid_params',
    );
    await expectCommandError(
      workspace.execute('pane.openConversation', { paneId: second, conversationId: 'ghost' as typeof conversationId }),
      'not_found',
    );
  });

  it('switches a conversation pane to another conversation of the project, in place', async () => {
    const { workspace, projectId, activeTab, pane } = await setup();
    const paneId = pane();
    const { conversationId: first } = await workspace.execute('pane.openConversation', {
      paneId,
      conversationId: null,
    });
    const tabs = workspace.state.projects[0]?.tabs.length;
    const { tabId } = await workspace.execute('tab.create', { projectId });
    const otherPane = activePaneId(activeTab());
    const { conversationId: second } = await workspace.execute('pane.openConversation', {
      paneId: otherPane,
      conversationId: null,
    });
    await workspace.execute('pane.close', { paneId: otherPane });
    await workspace.execute('pane.switchConversation', { paneId, conversationId: second });
    const shown = workspace.state.projects[0]?.tabs.flatMap((tab) =>
      tab.root.kind === 'pane' ? [tab.root.content] : [],
    );
    expect(shown).toContainEqual({ kind: 'conversation', conversationId: second });
    expect(shown).not.toContainEqual({ kind: 'conversation', conversationId: first });
    expect(workspace.state.projects[0]?.tabs.length).toBe(tabs);
    expect(workspace.state.conversations.map((conversation) => conversation.id)).toContain(first);
    expect(tabId).toBeDefined();
  });

  it('focuses a conversation already open elsewhere instead of showing it twice', async () => {
    const { workspace, projectId, activeTab, pane } = await setup();
    const firstPane = pane();
    await workspace.execute('pane.openConversation', { paneId: firstPane, conversationId: null });
    await workspace.execute('tab.create', { projectId });
    const secondPane = activePaneId(activeTab());
    const { conversationId: second } = await workspace.execute('pane.openConversation', {
      paneId: secondPane,
      conversationId: null,
    });
    await workspace.execute('pane.focus', { paneId: firstPane });
    await workspace.execute('pane.switchConversation', { paneId: firstPane, conversationId: second });
    expect(activePaneId(activeTab())).toBe(secondPane);
    await expectCommandError(
      workspace.execute('pane.switchConversation', { paneId: firstPane, conversationId: 'missing' as never }),
      'not_found',
    );
  });

  it('renames a conversation and clears the name back to automatic', async () => {
    const { workspace, pane } = await setup();
    const { conversationId } = await workspace.execute('pane.openConversation', {
      paneId: pane(),
      conversationId: null,
    });
    await workspace.execute('conversation.rename', { conversationId, name: 'build fix' });
    expect(workspace.state.conversations[0]?.name).toBe('build fix');
    await workspace.execute('conversation.rename', { conversationId, name: null });
    expect(workspace.state.conversations[0]?.name).toBeNull();
  });

  it('forgets the conversations of a removed project', async () => {
    const { workspace, projectId, pane } = await setup();
    await workspace.execute('pane.openConversation', { paneId: pane(), conversationId: null });
    await workspace.execute('project.remove', { projectId });
    expect(workspace.state.conversations).toEqual([]);
  });

  describe('conversation.show', () => {
    const hiddenConversation = async () => {
      const context = await setup();
      const { workspace, activeTab, pane } = context;
      const { conversationId } = await workspace.execute('pane.openConversation', {
        paneId: pane(),
        conversationId: null,
      });
      await workspace.execute('tab.close', { tabId: activeTab().id });
      expect(activeTab().root).toMatchObject({ kind: 'pane', content: { kind: 'launcher' } });
      return { ...context, conversationId };
    };

    it('focuses the pane that already shows the conversation, in its tab and project', async () => {
      const { workspace, projectId, activeTab, pane } = await setup();
      const shownIn = pane();
      const { conversationId } = await workspace.execute('pane.openConversation', {
        paneId: shownIn,
        conversationId: null,
      });
      const tabId = activeTab().id;
      await workspace.execute('pane.split', { paneId: shownIn, direction: 'row' });
      await workspace.execute('tab.create', { projectId });
      const { projectId: other } = await workspace.execute('project.add', { rootPath: '/work/b' });
      expect(workspace.state.activeProjectId).toBe(other);
      expect(await workspace.execute('conversation.show', { conversationId })).toEqual({ paneId: shownIn });
      expect(workspace.state.activeProjectId).toBe(projectId);
      expect(activeTab().id).toBe(tabId);
      expect(pane()).toBe(shownIn);
    });

    it('opens a hidden conversation in the active launcher pane of its project', async () => {
      const { workspace, projectId, activeTab, pane, conversationId } = await hiddenConversation();
      await workspace.execute('tab.create', { projectId });
      const launcher = pane();
      expect(await workspace.execute('conversation.show', { conversationId })).toEqual({ paneId: launcher });
      expect(activeTab().root).toEqual({
        kind: 'pane',
        id: launcher,
        content: { kind: 'conversation', conversationId },
      });
    });

    it('opens a hidden conversation in a new tab when the active pane is busy', async () => {
      const { workspace, projectId, activeTab, conversationId } = await hiddenConversation();
      const { paneId: busy } = await workspace.execute('tab.create', { projectId });
      await workspace.execute('pane.openTerminal', { paneId: busy });
      await workspace.execute('project.add', { rootPath: '/work/b' });
      const { paneId } = await workspace.execute('conversation.show', { conversationId });
      expect(workspace.state.activeProjectId).toBe(projectId);
      expect(activeTab().root).toEqual({ kind: 'pane', id: paneId, content: { kind: 'conversation', conversationId } });
      expect(workspace.state.projects.find((project) => project.id === projectId)?.tabs).toHaveLength(3);
    });

    it('opens a hidden conversation in the launcher tab that replaced its closed tab', async () => {
      const { workspace, projectId, activeTab, pane, conversationId } = await hiddenConversation();
      const launcher = pane();
      expect(await workspace.execute('conversation.show', { conversationId })).toEqual({ paneId: launcher });
      expect(activeTab().root).toEqual({
        kind: 'pane',
        id: launcher,
        content: { kind: 'conversation', conversationId },
      });
      expect(workspace.state.projects.find((project) => project.id === projectId)?.tabs).toHaveLength(1);
    });

    it('rejects an unknown conversation', async () => {
      const { workspace } = await setup();
      await expectCommandError(
        workspace.execute('conversation.show', { conversationId: 'ghost' as never }),
        'not_found',
      );
    });
  });

  describe('conversation.move', () => {
    it('closes the pane that showed it and shows it in the target project, working in its root', async () => {
      const { workspace, projectId, activeTab, pane } = await setup();
      const shownIn = pane();
      const { conversationId } = await workspace.execute('pane.openConversation', {
        paneId: shownIn,
        conversationId: null,
      });
      const { paneId: kept } = await workspace.execute('pane.split', { paneId: shownIn, direction: 'row' });
      const { projectId: target } = await workspace.execute('project.add', { rootPath: '/work/b' });
      const launcher = pane(target);
      await workspace.execute('project.activate', { projectId });
      expect(await workspace.execute('conversation.move', { conversationId, projectId: target })).toEqual({
        paneId: launcher,
      });
      expect(workspace.state.conversations[0]).toMatchObject({ projectId: target, cwd: '/work/b' });
      expect(activeTab(projectId).root).toMatchObject({ kind: 'pane', id: kept });
      expect(workspace.state.activeProjectId).toBe(target);
      expect(activeTab(target).root).toEqual({
        kind: 'pane',
        id: launcher,
        content: { kind: 'conversation', conversationId },
      });
    });

    it('replaces the tab that only showed it with a launcher tab, and moves a hidden conversation too', async () => {
      const { workspace, projectId, activeTab, pane } = await setup();
      const { conversationId } = await workspace.execute('pane.openConversation', {
        paneId: pane(),
        conversationId: null,
      });
      const { projectId: target } = await workspace.execute('project.add', { rootPath: '/work/b' });
      await workspace.execute('pane.openTerminal', { paneId: pane(target) });
      const closedTab = activeTab(projectId).id;
      await workspace.execute('conversation.move', { conversationId, projectId: target });
      expect(activeTab(projectId).id).not.toBe(closedTab);
      expect(activeTab(projectId).root).toMatchObject({ kind: 'pane', content: { kind: 'launcher' } });
      expect(workspace.state.projects.find((project) => project.id === target)?.tabs).toHaveLength(2);
      const tabs = workspace.state.projects.find((project) => project.id === target)?.tabs ?? [];
      await workspace.execute('tab.close', { tabId: tabs[1]?.id as never });
      await workspace.execute('conversation.move', { conversationId, projectId });
      expect(workspace.state.conversations[0]).toMatchObject({ projectId, cwd: '/work/a' });
    });

    it('refuses the project it already belongs to, and unknown projects or conversations', async () => {
      const { workspace, projectId, pane } = await setup();
      const { conversationId } = await workspace.execute('pane.openConversation', {
        paneId: pane(),
        conversationId: null,
      });
      await expectCommandError(workspace.execute('conversation.move', { conversationId, projectId }), 'invalid_params');
      await expectCommandError(
        workspace.execute('conversation.move', { conversationId, projectId: 'ghost' as never }),
        'not_found',
      );
      await expectCommandError(
        workspace.execute('conversation.move', { conversationId: 'ghost' as never, projectId }),
        'not_found',
      );
    });
  });
});
