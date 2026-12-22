import {
  DEFAULT_TODO_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type MethodName,
  methods,
  ProjectId,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CLIENT_METHOD_NAMES, type CoreServices, createMethodRunner, type MethodRunner } from '../method-runner';
import { createTodoTools } from '../todos/todo-tools';
import { Workspace } from '../workspace';
import { type AgentTool, createAgentTools } from './agent-tools';
import { createConversationTools } from './conversation-tools';
import { createMethodTools, METHOD_EXPOSURE, methodToolName } from './method-tools';
import type { ToolCaller } from './tool-caller';

const setup = async () => {
  let counter = 0;
  const newId = (): string => `id-${++counter}`;
  const workspace = new Workspace(emptyWorkspace(), { newId, isDirectory: async () => true, now: () => 0 });
  const openConversation = async (projectId: ProjectId) => {
    const { paneId } = await workspace.execute('tab.create', { projectId });
    return (await workspace.execute('pane.openConversation', { paneId, conversationId: null })).conversationId;
  };
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const { projectId: otherId } = await workspace.execute('project.add', { rootPath: '/work/other' });
  const worktreeId = ProjectId.parse('worktree');
  await workspace.update(() => [
    {
      type: 'project.worktreeAdded',
      project: {
        id: worktreeId,
        name: 'Salmon',
        rootPath: '/ws/app/salmon',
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
  const inProject = await openConversation(projectId);
  const inWorktree = await openConversation(worktreeId);
  const inOther = await openConversation(otherId);
  const calls: [MethodName, unknown][] = [];
  const recorder: Pick<MethodRunner, 'run'> = {
    run: async (method, params) => {
      calls.push([method, params]);
      return {} as never;
    },
  };
  const runner = createMethodRunner({
    workspace,
    git: { status: async () => null },
  } as unknown as CoreServices);
  const tools = (conversationId: typeof inProject, use: Pick<MethodRunner, 'run'> = recorder): AgentTool[] =>
    createMethodTools({ workspace, runner: () => use }, { kind: 'conversation', conversationId });
  const toolNamed = (conversationId: typeof inProject, name: string, use?: Pick<MethodRunner, 'run'>): AgentTool => {
    const found = tools(conversationId, use).find((candidate) => candidate.name === name);
    if (found === undefined) {
      throw new Error(`no tool ${name}`);
    }
    return found;
  };
  return { workspace, projectId, otherId, worktreeId, inProject, inWorktree, inOther, calls, runner, tools, toolNamed };
};

describe('method tools', () => {
  it('names a tool after its method in snake case', () => {
    expect(methodToolName('project.remove')).toBe('project_remove');
    expect(methodToolName('git.checkoutBranch')).toBe('git_checkout_branch');
    expect(methodToolName('conversation.continueInterrupted')).toBe('conversation_continue_interrupted');
  });

  it('exposes every method that is not excluded, with unique names', async () => {
    const { tools, inProject } = await setup();
    const exposed = Object.entries(METHOD_EXPOSURE)
      .filter(([, exposure]) => !('excluded' in exposure))
      .map(([method]) => methodToolName(method as MethodName));
    const names = tools(inProject).map((tool) => tool.name);
    expect(names).toEqual(exposed);
    expect(Object.keys(METHOD_EXPOSURE).sort()).toEqual(Object.keys(methods).sort());
    const caller: ToolCaller = { kind: 'conversation', conversationId: inProject };
    const handWritten = [
      ...createAgentTools({} as never, caller),
      ...createConversationTools({} as never),
      ...createTodoTools({} as never, caller),
    ].map((tool) => tool.name);
    const all = [...handWritten, ...names];
    expect(new Set(all).size).toBe(all.length);
    for (const name of all) {
      expect(name).toMatch(/^[a-z][a-z_]*$/);
    }
  });

  it('keeps out the methods bound to a client and those only the user may use', () => {
    const excluded = Object.entries(METHOD_EXPOSURE)
      .filter(([, exposure]) => 'excluded' in exposure)
      .map(([method]) => method);
    expect(excluded).toEqual(expect.arrayContaining([...CLIENT_METHOD_NAMES]));
    expect(excluded).toEqual(
      expect.arrayContaining([
        'conversation.answerPermission',
        'conversation.answerQuestion',
        'conversation.setPermissionMode',
        'todo.add',
        'todo.update',
      ]),
    );
  });

  it('runs reads without asking and asks before any change', async () => {
    const { tools, inProject } = await setup();
    const readOnly = new Map(tools(inProject).map((tool) => [tool.name, tool.readOnly]));
    expect(readOnly.get('git_status')).toBe(true);
    expect(readOnly.get('git_diff')).toBe(true);
    expect(readOnly.get('files_list')).toBe(true);
    expect(readOnly.get('worktree_loss')).toBe(true);
    expect(readOnly.get('tab_close')).toBe(false);
    expect(readOnly.get('project_remove')).toBe(false);
    expect(readOnly.get('git_commit')).toBe(false);
    expect(readOnly.get('terminal_input')).toBe(false);
  });

  it('gives every tool an input schema the agent can read', async () => {
    const { tools, inProject } = await setup();
    for (const tool of tools(inProject)) {
      expect(() => z.toJSONSchema(z.object(tool.input), { io: 'input' }), tool.name).not.toThrow();
    }
  });

  it('runs the method with the parameters as the protocol parses them', async () => {
    const { toolNamed, inProject, calls } = await setup();
    await toolNamed(inProject, 'git_log').run({ projectId: 'p', scope: 'head' });
    expect(calls).toEqual([['git.log', { projectId: 'p', scope: 'head', skip: 0, limit: expect.any(Number) }]]);
  });

  it('refuses parameters the protocol rejects, with its message', async () => {
    const { toolNamed, inProject, calls } = await setup();
    await expect(toolNamed(inProject, 'tab_close').run({})).rejects.toThrow('tabId');
    await expect(
      toolNamed(inProject, 'conversation_rewind').run({
        conversationId: 'other',
        messageId: 'm',
        conversation: false,
        files: false,
      }),
    ).rejects.toThrow('rewind the conversation, the files or both');
    expect(calls).toEqual([]);
  });

  it('acts on the workspace like the window does', async () => {
    const { workspace, toolNamed, inProject, projectId, runner } = await setup();
    const project = () => workspace.state.projects.find((candidate) => candidate.id === projectId);
    const tabId = project()?.tabs[0]?.id;
    expect(await toolNamed(inProject, 'tab_close', runner).run({ tabId })).toBe('{}');
    expect(project()?.tabs.map((tab) => tab.id)).not.toContain(tabId);
    expect(JSON.parse(await toolNamed(inProject, 'git_status', runner).run({ projectId }))).toEqual({ status: null });
  });

  it('reports a failure of the method', async () => {
    const { toolNamed, inProject, runner } = await setup();
    await expect(toolNamed(inProject, 'tab_close', runner).run({ tabId: 'missing' })).rejects.toThrow('missing');
  });

  it('refuses what would end the conversation of the agent calling it', async () => {
    const { toolNamed, inProject, inWorktree, inOther, projectId, otherId, worktreeId, calls } = await setup();
    const refusal = 'This would end your own conversation';
    await expect(toolNamed(inProject, 'project_remove').run({ projectId })).rejects.toThrow(refusal);
    await expect(toolNamed(inWorktree, 'project_remove').run({ projectId })).rejects.toThrow(refusal);
    await expect(toolNamed(inWorktree, 'worktree_delete').run({ projectId: worktreeId, force: false })).rejects.toThrow(
      refusal,
    );
    const rewind = { messageId: 'm', conversation: true, files: false };
    await expect(
      toolNamed(inProject, 'conversation_rewind').run({ ...rewind, conversationId: inProject }),
    ).rejects.toThrow(refusal);
    expect(calls).toEqual([]);
    await toolNamed(inOther, 'project_remove').run({ projectId });
    await toolNamed(inProject, 'project_remove').run({ projectId: otherId });
    await toolNamed(inProject, 'worktree_delete').run({ projectId: worktreeId, force: false });
    await toolNamed(inProject, 'conversation_rewind').run({ ...rewind, conversationId: inOther });
    expect(calls.map(([method]) => method)).toEqual([
      'project.remove',
      'project.remove',
      'worktree.delete',
      'conversation.rewind',
    ]);
  });

  const externalRun = (
    { workspace, calls }: Awaited<ReturnType<typeof setup>>,
    caller: ToolCaller,
  ): ((name: string, input: unknown) => Promise<string>) => {
    const runner: Pick<MethodRunner, 'run'> = {
      run: async (method, params) => {
        calls.push([method, params]);
        return {} as never;
      },
    };
    const tools = createMethodTools({ workspace, runner: () => runner }, caller);
    return async (name, input) => {
      const tool = tools.find((candidate) => candidate.name === name);
      if (tool === undefined) {
        throw new Error(`no tool ${name}`);
      }
      return tool.run(input);
    };
  };

  it('refuses an agent it does not run what can delete work', async () => {
    const context = await setup();
    const { projectId, worktreeId, inOther, calls } = context;
    const run = externalRun(context, { kind: 'outside' });
    const rewind = { conversationId: inOther, messageId: 'm', conversation: true };
    const refused: [string, unknown][] = [
      ['project_remove', { projectId }],
      ['worktree_delete', { projectId: worktreeId, force: false }],
      ['worktree_delete_branch', { parentId: projectId, branch: 'salmon' }],
      ['worktree_run_cleanup', {}],
      ['git_discard', { projectId, section: 'changes', paths: ['a.txt'] }],
      ['git_remote', { projectId, action: 'forcePush' }],
      ['conversation_rewind', { ...rewind, files: true }],
    ];
    for (const [name, input] of refused) {
      await expect(run(name, input), name).rejects.toThrow('This can delete work for good');
    }
    expect(calls).toEqual([]);
    await run('git_remote', { projectId, action: 'push' });
    await run('conversation_rewind', { ...rewind, files: false });
    expect(calls.map(([method]) => method)).toEqual(['git.remote', 'conversation.rewind']);
  });

  it('refuses an agent in a terminal what would close or type into that terminal', async () => {
    const context = await setup();
    const { workspace, projectId, calls } = context;
    const own = await workspace.execute('tab.create', { projectId });
    const { terminalId } = await workspace.execute('pane.openTerminal', { paneId: own.paneId });
    const other = await workspace.execute('tab.create', { projectId });
    const run = externalRun(context, { kind: 'terminal', terminalId });
    const refusal = 'the terminal you run in';
    await expect(run('pane_close', { paneId: own.paneId })).rejects.toThrow(refusal);
    await expect(run('tab_close', { tabId: own.tabId })).rejects.toThrow(refusal);
    await expect(run('terminal_input', { terminalId, data: 'y' })).rejects.toThrow(refusal);
    expect(calls).toEqual([]);
    await run('pane_close', { paneId: other.paneId });
    await run('tab_close', { tabId: other.tabId });
    await run('terminal_input', { terminalId: 'another', data: 'y' });
    expect(calls).toHaveLength(3);
  });
});
