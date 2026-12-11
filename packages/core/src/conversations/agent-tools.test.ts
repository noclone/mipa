import {
  DEFAULT_TODO_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  layoutPanes,
  type PaneId,
  ProjectId,
  type TerminalId,
  type TerminalStatus,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { CommandError } from '../errors';
import type { TerminalService } from '../terminals';
import { Workspace } from '../workspace';
import { WorktreeService } from '../worktrees/service';
import { type AgentTool, createAgentTools } from './agent-tools';

const terminalStatuses = new Map<TerminalId, TerminalStatus>();

const fakeTerminals: TerminalService = {
  inspect: async () => ({ foregroundProcess: null }),
  attach: () => ({ snapshot: '', cols: 80, rows: 24 }),
  detach: () => undefined,
  detachAll: () => undefined,
  input: () => undefined,
  resize: () => undefined,
  screenText: (terminalId, maxLines) => {
    if (terminalId !== ('known' as TerminalId)) {
      throw new CommandError('not_found', `terminal ${terminalId} does not exist`);
    }
    return maxLines === 1 ? 'last' : maxLines === 2 ? '' : `screen of ${maxLines} lines`;
  },
  statuses: () => terminalStatuses,
  subscribeStatus: () => () => undefined,
};

const setup = async () => {
  let counter = 0;
  const newId = (): string => `id-${++counter}`;
  const workspace = new Workspace(emptyWorkspace(), { newId, isDirectory: async () => true, now: () => 0 });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const project = () => {
    const found = workspace.state.projects.find((candidate) => candidate.id === projectId);
    if (found === undefined) {
      throw new Error('project vanished');
    }
    return found;
  };
  const firstPane = project().tabs[0]?.panesByRecency[0] as PaneId;
  const { conversationId } = await workspace.execute('pane.openConversation', {
    paneId: firstPane,
    conversationId: null,
  });
  const worktrees = new WorktreeService({ workspace, input: () => undefined, isBusy: () => false, newId });
  const toolsOf = (conversation: typeof conversationId): AgentTool[] =>
    createAgentTools({ workspace, terminals: fakeTerminals, worktrees: () => worktrees, newId }, conversation);
  const tools = toolsOf(conversationId);
  const toolNamed = (name: string): AgentTool => {
    const found = tools.find((candidate) => candidate.name === name);
    if (found === undefined) {
      throw new Error(`no tool ${name}`);
    }
    return found;
  };
  return { workspace, projectId, project, firstPane, conversationId, tools, toolsOf, toolNamed };
};

describe('agent tools', () => {
  it('marks only the tools that change nothing as read-only', async () => {
    const { tools } = await setup();
    expect(tools.map((tool) => [tool.name, tool.readOnly])).toEqual([
      ['get_workspace', true],
      ['get_state', true],
      ['open_terminal', false],
      ['get_setup_script', true],
      ['set_setup_script', false],
      ['read_terminal', true],
    ]);
  });

  it('gives the whole workspace state', async () => {
    const { toolNamed, workspace } = await setup();
    expect(JSON.parse(await toolNamed('get_state').run({}))).toEqual(workspace.state);
  });

  it('describes the workspace and where the agent is', async () => {
    const { toolNamed, workspace, projectId, firstPane, conversationId } = await setup();
    const { terminalId } = await workspace
      .execute('tab.create', { projectId })
      .then(({ paneId }) => workspace.execute('pane.openTerminal', { paneId }));
    terminalStatuses.set(terminalId, { cwd: '/work/app/src', foregroundProcess: 'vim' });
    const described = JSON.parse(await toolNamed('get_workspace').run({}));
    terminalStatuses.clear();
    expect(described.you).toEqual({ conversationId, projectId, paneId: firstPane });
    expect(described.projects[0].tabs).toEqual([
      {
        id: expect.any(String),
        name: null,
        active: false,
        panes: [{ id: firstPane, active: true, kind: 'conversation', conversationId, title: null }],
      },
      {
        id: expect.any(String),
        name: null,
        active: true,
        panes: [
          {
            id: expect.any(String),
            active: true,
            kind: 'terminal',
            terminalId,
            cwd: '/work/app/src',
            foregroundProcess: 'vim',
          },
        ],
      },
    ]);
  });

  it('opens a terminal next to the conversation without moving the focus', async () => {
    const { toolNamed, project, firstPane } = await setup();
    const opened = JSON.parse(await toolNamed('open_terminal').run({ placement: 'below' }));
    const tab = project().tabs[0];
    expect(tab?.panesByRecency).toEqual([firstPane, opened.paneId]);
    expect(tab?.root).toMatchObject({ kind: 'split', direction: 'column' });
    expect(layoutPanes(tab?.root ?? { kind: 'pane', id: firstPane, content: { kind: 'launcher' } })[1]).toEqual({
      kind: 'pane',
      id: opened.paneId,
      content: { kind: 'terminal', terminalId: opened.terminalId, cwd: '/work/app' },
    });
  });

  it('splits side by side by default', async () => {
    const { toolNamed, project } = await setup();
    await toolNamed('open_terminal').run({});
    expect(project().tabs[0]?.root).toMatchObject({ kind: 'split', direction: 'row' });
  });

  it('opens a terminal in a background tab when asked, or when the conversation is hidden', async () => {
    const { toolNamed, project, workspace } = await setup();
    const opened = JSON.parse(await toolNamed('open_terminal').run({ placement: 'tab' }));
    expect(project().tabs).toHaveLength(2);
    expect(project().activeTabId).toBe(project().tabs[0]?.id);
    expect(project().tabs[1]?.root).toMatchObject({ id: opened.paneId, content: { kind: 'terminal' } });
    const firstTab = project().tabs[0];
    if (firstTab === undefined) {
      throw new Error('missing tab');
    }
    await workspace.execute('tab.close', { tabId: firstTab.id });
    await toolNamed('open_terminal').run({ placement: 'right' });
    expect(project().tabs).toHaveLength(2);
  });

  it('refuses to open a terminal for a conversation that no longer exists', async () => {
    const { toolNamed, workspace, projectId } = await setup();
    await workspace.execute('project.remove', { projectId });
    await expect(toolNamed('open_terminal').run({})).rejects.toBeInstanceOf(CommandError);
  });

  it('reads the screen of a terminal', async () => {
    const { toolNamed } = await setup();
    expect(await toolNamed('read_terminal').run({ terminalId: 'known' })).toBe('screen of 200 lines');
    expect(await toolNamed('read_terminal').run({ terminalId: 'known', lines: 1 })).toBe('last');
    expect(await toolNamed('read_terminal').run({ terminalId: 'known', lines: 2 })).toBe('(the screen is empty)');
    await expect(toolNamed('read_terminal').run({ terminalId: 'ghost' })).rejects.toBeInstanceOf(CommandError);
    await expect(toolNamed('read_terminal').run({ terminalId: 'known', lines: 0 })).rejects.toThrow();
  });

  it('describes a conversation that is not shown', async () => {
    const { toolNamed, workspace, project, conversationId } = await setup();
    const tab = project().tabs[0];
    if (tab === undefined) {
      throw new Error('missing tab');
    }
    await workspace.execute('tab.close', { tabId: tab.id });
    const described = JSON.parse(await toolNamed('get_workspace').run({}));
    expect(described.you).toEqual({ conversationId, projectId: project().id, paneId: null });
  });

  it('reads and sets the setup script of the project, keeping its other worktree settings', async () => {
    const { toolNamed, workspace, projectId, project } = await setup();
    expect(JSON.parse(await toolNamed('get_setup_script').run({}))).toEqual({
      projectId,
      projectName: 'app',
      setupScript: '',
    });
    await workspace.update(() => [
      {
        type: 'project.worktreeSettingsChanged',
        projectId,
        settings: { ...DEFAULT_WORKTREE_SETTINGS, archiveScript: 'make clean', runSetup: 'always' },
      },
    ]);
    const script = 'npm ci && cp "$MIPA_ROOT_PATH/CLAUDE.md" .';
    expect(JSON.parse(await toolNamed('set_setup_script').run({ setupScript: script }))).toEqual({
      projectId,
      projectName: 'app',
      setupScript: script,
    });
    expect(project().worktreeSettings).toEqual({
      ...DEFAULT_WORKTREE_SETTINGS,
      archiveScript: 'make clean',
      runSetup: 'always',
      setupScript: script,
    });
    expect(JSON.parse(await toolNamed('get_setup_script').run({})).setupScript).toBe(script);
    await toolNamed('set_setup_script').run({ setupScript: '' });
    expect(project().worktreeSettings.setupScript).toBe('');
  });

  it('reads and sets the setup script of the parent project from a worktree', async () => {
    const { workspace, projectId, project, toolsOf } = await setup();
    const worktreeId = ProjectId.parse('worktree');
    await workspace.update(() => [
      {
        type: 'project.worktreeAdded',
        project: {
          id: worktreeId,
          name: 'fix login',
          rootPath: '/workspaces/app/fix-login',
          tabs: [],
          activeTabId: null,
          baseRef: null,
          worktree: { parentId: projectId, note: '', preserveBranch: false, createdAt: 1 },
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: DEFAULT_TODO_SETTINGS,
        },
      },
    ]);
    const { paneId } = await workspace.execute('tab.create', { projectId: worktreeId });
    const { conversationId } = await workspace.execute('pane.openConversation', { paneId, conversationId: null });
    const tools = toolsOf(conversationId);
    const run = (name: string, input: unknown): Promise<string> => {
      const tool = tools.find((candidate) => candidate.name === name);
      if (tool === undefined) {
        throw new Error(`no tool ${name}`);
      }
      return tool.run(input);
    };
    expect(JSON.parse(await run('set_setup_script', { setupScript: 'uv sync' }))).toEqual({
      projectId,
      projectName: 'app',
      setupScript: 'uv sync',
    });
    expect(project().worktreeSettings.setupScript).toBe('uv sync');
    const worktree = workspace.state.projects.find((candidate) => candidate.id === worktreeId);
    expect(worktree?.worktreeSettings.setupScript).toBe('');
    expect(JSON.parse(await run('get_setup_script', {})).projectId).toBe(projectId);
  });

  it('refuses a setup script without a string', async () => {
    const { toolNamed, project } = await setup();
    await expect(toolNamed('set_setup_script').run({})).rejects.toThrow();
    expect(project().worktreeSettings.setupScript).toBe('');
  });
});
