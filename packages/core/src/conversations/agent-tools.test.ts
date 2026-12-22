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
import type { TerminalCommands, TerminalService } from '../terminals';
import { Workspace } from '../workspace';
import { WorktreeService } from '../worktrees/service';
import { type AgentTool, createAgentTools } from './agent-tools';
import type { ToolCaller } from './tool-caller';

const terminalStatuses = new Map<TerminalId, TerminalStatus>();
const terminalCommands = new Map<TerminalId, TerminalCommands>();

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
  commands: (terminalId, limit) => {
    const result = terminalCommands.get(terminalId);
    if (result === undefined) {
      throw new CommandError('not_found', `terminal ${terminalId} does not exist`);
    }
    return { reported: result.reported, commands: result.commands.slice(-limit) };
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
  const toolsFor = (caller: ToolCaller): AgentTool[] =>
    createAgentTools({ workspace, terminals: fakeTerminals, worktrees: () => worktrees, newId }, caller);
  const toolsOf = (conversation: typeof conversationId): AgentTool[] =>
    toolsFor({ kind: 'conversation', conversationId: conversation });
  const tools = toolsOf(conversationId);
  const toolNamed = (name: string): AgentTool => {
    const found = tools.find((candidate) => candidate.name === name);
    if (found === undefined) {
      throw new Error(`no tool ${name}`);
    }
    return found;
  };
  return { workspace, projectId, project, firstPane, conversationId, tools, toolsOf, toolsFor, toolNamed };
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

  it('loads up front the tools that let an agent see and use the terminals', async () => {
    const { tools } = await setup();
    expect(tools.filter((tool) => tool.alwaysLoad === true).map((tool) => tool.name)).toEqual([
      'get_workspace',
      'open_terminal',
      'read_terminal',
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

  it('reads the last commands of a terminal, with their output and exit code', async () => {
    const { toolNamed } = await setup();
    const done = { command: 'npm test', output: 'ok\nall passed', exitCode: 1, running: false, truncated: false };
    terminalCommands.set('known' as TerminalId, {
      reported: true,
      commands: [
        { command: 'ls', output: 'a\nb\nc', exitCode: 0, running: false, truncated: true },
        done,
        { command: null, output: '', exitCode: null, running: true, truncated: false },
      ],
    });
    expect(await toolNamed('read_terminal').run({ terminalId: 'known', commands: 1 })).toBe(
      '$ (command line unknown)\n[still running]',
    );
    expect(await toolNamed('read_terminal').run({ terminalId: 'known', commands: 3, lines: 2 })).toBe(
      [
        '$ ls\n(the start of the output left the terminal history)\n(1 earlier lines left out)\nb\nc\n[exit code 0]',
        '$ npm test\nok\nall passed\n[exit code 1]',
        '$ (command line unknown)\n[still running]',
      ].join('\n\n'),
    );
    terminalCommands.set('known' as TerminalId, { reported: true, commands: [] });
    expect(await toolNamed('read_terminal').run({ terminalId: 'known', commands: 1 })).toBe(
      '(no command has run in this terminal yet)',
    );
    terminalCommands.set('known' as TerminalId, { reported: false, commands: [] });
    expect(await toolNamed('read_terminal').run({ terminalId: 'known', commands: 1 })).toMatch(/does not report/);
  });

  it('reads the terminal used last in its own tab when no terminal is named', async () => {
    const { toolNamed, project } = await setup();
    await expect(toolNamed('read_terminal').run({})).rejects.toThrow(/your tab has no terminal/);
    const opened = JSON.parse(await toolNamed('open_terminal').run({ placement: 'right' })) as { terminalId: string };
    const second = JSON.parse(await toolNamed('open_terminal').run({ placement: 'below' })) as { terminalId: string };
    expect(project().tabs).toHaveLength(1);
    terminalCommands.set(second.terminalId as TerminalId, {
      reported: true,
      commands: [{ command: 'pwd', output: '/work', exitCode: 0, running: false, truncated: false }],
    });
    expect(await toolNamed('read_terminal').run({ commands: 1 })).toBe('$ pwd\n/work\n[exit code 0]');
    expect(opened.terminalId).not.toBe(second.terminalId);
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

  const runAs = (tools: readonly AgentTool[], name: string, input: unknown): Promise<string> => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      throw new Error(`no tool ${name}`);
    }
    return tool.run(input);
  };

  it('places an agent that runs in a terminal by its terminal', async () => {
    const { workspace, projectId, project, toolsFor } = await setup();
    const { paneId, tabId } = await workspace.execute('tab.create', { projectId });
    const { terminalId } = await workspace.execute('pane.openTerminal', { paneId });
    const tools = toolsFor({ kind: 'terminal', terminalId });
    expect(JSON.parse(await runAs(tools, 'get_workspace', {})).you).toEqual({ terminalId, projectId, paneId });
    await expect(runAs(tools, 'read_terminal', {})).rejects.toThrow('your tab has no terminal');
    const opened = JSON.parse(await runAs(tools, 'open_terminal', {}));
    const tab = project().tabs.find((candidate) => candidate.id === tabId);
    expect(layoutPanes(tab?.root as never).map((pane) => pane.id)).toEqual([paneId, opened.paneId]);
    terminalCommands.set(opened.terminalId, { reported: true, commands: [] });
    expect(await runAs(tools, 'read_terminal', { commands: 1 })).toBe('(no command has run in this terminal yet)');
  });

  it('opens a terminal in a tab of another project when asked', async () => {
    const { workspace, projectId, project, toolsOf, conversationId } = await setup();
    const { projectId: otherId } = await workspace.execute('project.add', { rootPath: '/work/other' });
    const before = project().tabs;
    const opened = JSON.parse(await runAs(toolsOf(conversationId), 'open_terminal', { projectId: otherId }));
    const other = workspace.state.projects.find((candidate) => candidate.id === otherId);
    expect(other?.tabs.at(-1)?.root).toMatchObject({ id: opened.paneId, content: { cwd: '/work/other' } });
    expect(project().tabs).toEqual(before);
    expect(projectId).not.toBe(otherId);
  });

  it('asks an agent outside mipa to name the project or the terminal', async () => {
    const { projectId, project, toolsFor } = await setup();
    const tools = toolsFor({ kind: 'outside' });
    expect(JSON.parse(await runAs(tools, 'get_workspace', {})).you).toBeNull();
    await expect(runAs(tools, 'open_terminal', {})).rejects.toThrow('pass projectId');
    await expect(runAs(tools, 'get_setup_script', {})).rejects.toThrow('pass projectId');
    await expect(runAs(tools, 'read_terminal', {})).rejects.toThrow('pass the terminalId');
    await runAs(tools, 'open_terminal', { projectId });
    expect(project().tabs).toHaveLength(2);
    expect(JSON.parse(await runAs(tools, 'get_setup_script', { projectId })).projectId).toBe(projectId);
  });
});
