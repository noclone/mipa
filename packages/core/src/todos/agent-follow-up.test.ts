import {
  type Conversation,
  type ConversationActivity,
  ConversationId,
  type ConversationStatus,
  emptyWorkspace,
  ProjectId,
  type TodoId,
  type TodoStatus,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import type { ConversationStatusListener } from '../conversations/manager';
import { Workspace } from '../workspace';
import { AgentFollowUp, followUpAfterTurn, turnEnded } from './agent-follow-up';

const COORDINATOR = ConversationId.parse('coordinator');
const LOGIN = ConversationId.parse('agent-login');
const DOCS = ConversationId.parse('agent-docs');

const setup = async () => {
  let counter = 0;
  const workspace = new Workspace(emptyWorkspace(), {
    newId: () => `id-${++counter}`,
    isDirectory: async () => true,
    now: () => 1000,
  });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const conversation = (id: ConversationId, name: string, coordinatorId: ConversationId | null): Conversation => ({
    id,
    projectId: ProjectId.parse(projectId),
    name,
    summary: null,
    cwd: '/work/app',
    providerSessionId: null,
    forkAt: null,
    model: null,
    effort: null,
    permissionMode: 'default',
    lastActiveAt: 0,
    coordinatorId,
    remoteControlSessionId: null,
    clearedSessionIds: [],
  });
  await workspace.update(() => [
    { type: 'conversation.created', conversation: conversation(COORDINATOR, 'TODO coordinator', null) },
    { type: 'conversation.created', conversation: conversation(LOGIN, 'TODO: Fix the login', COORDINATOR) },
    { type: 'conversation.created', conversation: conversation(DOCS, 'TODO: Write the docs', COORDINATOR) },
  ]);
  const add = async (text: string, conversationId: ConversationId): Promise<TodoId> => {
    const { todoId } = await workspace.execute('todo.add', { projectId, text });
    await workspace.execute('todo.update', { projectId, todoId, status: 'inProgress', conversationId });
    return todoId;
  };
  const login = await add('Fix the login', LOGIN);
  const docs = await add('Write the docs', DOCS);
  const setItem = (todoId: TodoId, status: TodoStatus, note: string | null = null) =>
    workspace.execute('todo.update', { projectId, todoId, status, note });

  const statuses = new Map<ConversationId, ConversationStatus>();
  const listeners = new Set<ConversationStatusListener>();
  const setActivity = (conversationId: ConversationId, activity: ConversationActivity): void => {
    const status = { activity } as ConversationStatus;
    statuses.set(conversationId, status);
    for (const listener of listeners) {
      listener(conversationId, status);
    }
  };
  const runTurn = (conversationId: ConversationId): void => {
    setActivity(conversationId, 'running');
    setActivity(conversationId, 'idle');
  };
  const prompts: { conversationId: ConversationId; text: string }[] = [];
  const followUp = new AgentFollowUp({
    workspace,
    statuses: () => statuses,
    subscribeStatus: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    prompt: async (conversationId, text) => {
      prompts.push({ conversationId, text });
    },
    log: () => undefined,
  });
  followUp.start();
  const activityOf = (conversationId: ConversationId): ConversationActivity =>
    statuses.get(conversationId)?.activity ?? 'idle';
  return { workspace, projectId, login, docs, setItem, setActivity, runTurn, prompts, followUp, activityOf };
};

describe('turnEnded', () => {
  it('sees the end of a turn when a running or waiting agent goes idle', () => {
    expect(turnEnded('running', 'idle')).toBe(true);
    expect(turnEnded('waiting', 'idle')).toBe(true);
    expect(turnEnded('starting', 'idle')).toBe(false);
    expect(turnEnded(undefined, 'idle')).toBe(false);
    expect(turnEnded('running', 'waiting')).toBe(false);
  });
});

describe('followUpAfterTurn', () => {
  it('reports an agent that stops with items not done, without waiting for the others', async () => {
    const { workspace, activityOf, setActivity } = await setup();
    setActivity(DOCS, 'running');
    const followUp = followUpAfterTurn(workspace.state, LOGIN, activityOf);
    expect(followUp).toMatchObject({ kind: 'stopped', coordinatorId: COORDINATOR });
    expect(followUp?.kind === 'stopped' && followUp.report.agent.id).toBe(LOGIN);
  });

  it('waits while another agent still has items to do, or is still in its turn', async () => {
    const { workspace, activityOf, setActivity, setItem, login, docs } = await setup();
    await setItem(login, 'done');
    expect(followUpAfterTurn(workspace.state, LOGIN, activityOf)).toBeNull();
    await setItem(docs, 'done');
    setActivity(DOCS, 'running');
    expect(followUpAfterTurn(workspace.state, LOGIN, activityOf)).toBeNull();
    setActivity(DOCS, 'waiting');
    expect(followUpAfterTurn(workspace.state, LOGIN, activityOf)).toBeNull();
  });

  it('reports every agent once all have their items done and their turn ended, with the project action', async () => {
    const { workspace, projectId, activityOf, setItem, login, docs } = await setup();
    await workspace.execute('todo.setSettings', {
      projectId,
      settings: { whenAgentsFinish: '  Run task release  ' },
    });
    await setItem(login, 'done', 'Fixed the redirect');
    await setItem(docs, 'done');
    const followUp = followUpAfterTurn(workspace.state, DOCS, activityOf);
    expect(followUp).toMatchObject({ kind: 'allFinished', coordinatorId: COORDINATOR, action: 'Run task release' });
    expect(followUp?.kind === 'allFinished' && followUp.reports.map((report) => report.agent.id)).toEqual([
      LOGIN,
      DOCS,
    ]);
  });

  it('ignores the coordinator itself and conversations started by the user', async () => {
    const { workspace, activityOf } = await setup();
    expect(followUpAfterTurn(workspace.state, COORDINATOR, activityOf)).toBeNull();
  });
});

describe('AgentFollowUp', () => {
  it('warns the coordinator at once when an agent stops with unfinished items', async () => {
    const { runTurn, prompts, setItem, login } = await setup();
    await setItem(login, 'unclear', 'Which page?');
    runTurn(LOGIN);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.conversationId).toBe(COORDINATOR);
    expect(prompts[0]?.text).toContain('"TODO: Fix the login" (conversation agent-login) you started stopped');
    expect(prompts[0]?.text).toContain(`[${login}] Fix the login — unclear: Which page?`);
    expect(prompts[0]?.text).not.toContain('Every agent');
  });

  it('sends the summary and the action once every agent has finished, and only once', async () => {
    const { workspace, projectId, runTurn, prompts, setItem, login, docs } = await setup();
    await workspace.execute('todo.setSettings', { projectId, settings: { whenAgentsFinish: 'Run task release' } });
    await setItem(login, 'done', 'Fixed the redirect');
    runTurn(LOGIN);
    expect(prompts).toEqual([]);
    await setItem(docs, 'done');
    runTurn(DOCS);
    expect(prompts).toHaveLength(1);
    const text = prompts[0]?.text ?? '';
    expect(text).toContain('Every agent you started has finished.');
    expect(text).toContain(`[${login}] Fix the login — done: Fixed the redirect`);
    expect(text).toContain(`[${docs}] Write the docs — done`);
    expect(text).toContain('when every agent has finished: Run task release');
    runTurn(DOCS);
    expect(prompts).toHaveLength(1);
  });

  it('reports again after an agent that had finished stops with new unfinished work and then finishes', async () => {
    const { runTurn, prompts, setItem, login, docs } = await setup();
    await setItem(login, 'done');
    await setItem(docs, 'done');
    runTurn(DOCS);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.text).toContain('Report the result to the user.');
    await setItem(docs, 'inProgress');
    runTurn(DOCS);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]?.text).toContain('stopped before finishing');
    await setItem(docs, 'done');
    runTurn(DOCS);
    expect(prompts).toHaveLength(3);
    expect(prompts[2]?.text).toContain('Every agent you started has finished.');
  });

  it('holds the messages while the coordinator works, and sends them together once it is idle', async () => {
    const { setActivity, runTurn, prompts, setItem, login, docs } = await setup();
    setActivity(COORDINATOR, 'running');
    runTurn(LOGIN);
    await setItem(login, 'done');
    await setItem(docs, 'done');
    runTurn(DOCS);
    expect(prompts).toEqual([]);
    setActivity(COORDINATOR, 'waiting');
    expect(prompts).toEqual([]);
    setActivity(COORDINATOR, 'idle');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.conversationId).toBe(COORDINATOR);
    expect(prompts[0]?.text).toContain('stopped before finishing');
    expect(prompts[0]?.text).toContain('Every agent you started has finished.');
  });

  it('does nothing when a session goes idle without a turn, or after it is disposed', async () => {
    const { setActivity, runTurn, prompts, followUp } = await setup();
    setActivity(LOGIN, 'starting');
    setActivity(LOGIN, 'idle');
    expect(prompts).toEqual([]);
    followUp.dispose();
    runTurn(LOGIN);
    expect(prompts).toEqual([]);
  });
});
