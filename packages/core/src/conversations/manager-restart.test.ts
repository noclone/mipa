import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type ConversationId, type ConversationItem, emptyWorkspace, type PaneId } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Workspace } from '../workspace';
import { FakeProvider } from './fake-provider';
import { CONTINUED, continuationPrompt } from './interruption-texts';
import { InterruptionLog } from './interruptions';
import { ConversationManager } from './manager';
import { NO_TOKENS } from './token-meter';

let directory: string;
let counter: number;
let clock: number;

const newId = (): string => `id-${++counter}`;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

const opened: InterruptionLog[] = [];

const openLog = async (): Promise<InterruptionLog> => {
  const log = new InterruptionLog(path.join(directory, 'interruptions.json'), {
    clock: { now: () => clock, bootTime: () => 0 },
    newId,
    onError: (error) => {
      throw error;
    },
  });
  await log.open();
  opened.push(log);
  return log;
};

const managerFor = (workspace: Workspace, provider: FakeProvider, interruptions: InterruptionLog) =>
  new ConversationManager(workspace, {
    provider,
    newId,
    now: () => clock,
    interruptions,
    machine: 'Local Linux',
    maxConcurrentResumes: 2,
  });

const setup = async () => {
  const workspace = new Workspace(emptyWorkspace(), { newId, isDirectory: async () => true, now: () => clock });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
  const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
  const { conversationId } = await workspace.execute('pane.openConversation', {
    paneId: tab?.root.id as PaneId,
    conversationId: null,
  });
  return { workspace, conversationId };
};

const kinds = (items: readonly ConversationItem[]): string[] =>
  items.map((item) => {
    switch (item.kind) {
      case 'user':
        return `user:${item.text.slice(0, 20)}`;
      case 'notice':
        return `notice:${item.level}:${item.text}`;
      case 'interrupted':
        return `interrupted:${item.continuable}:${item.text}`;
      default:
        return item.kind;
    }
  });

const stopWhileWorking = async (
  workspace: Workspace,
  conversationId: ConversationId,
  work: (provider: FakeProvider) => void = () => undefined,
): Promise<void> => {
  const provider = new FakeProvider();
  const log = await openLog();
  const manager = managerFor(workspace, provider, log);
  manager.start();
  await manager.prompt(conversationId, { text: 'Refactor the parser', attachments: [] });
  provider.last.listener.started({ sessionId: 'session-1', model: null });
  work(provider);
  await settle();
  await log.close();
  manager.dispose();
  clock += 60_000;
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-restart-'));
  counter = 0;
  clock = 1_000_000;
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((log) => log.close()));
  await rm(directory, { recursive: true, force: true });
});

describe('ConversationManager after a restart', () => {
  it('tells the conversation it was cut and asks the agent to continue on its own', async () => {
    const { workspace, conversationId } = await setup();
    await stopWhileWorking(workspace, conversationId);

    const provider = new FakeProvider();
    const manager = managerFor(workspace, provider, await openLog());
    manager.start();
    await settle();
    expect(provider.last.options.resume).toBe('session-1');
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual([continuationPrompt(null)]);
    const { items } = await manager.attach(conversationId, { send: () => undefined });
    expect(kinds(items)).toEqual([
      'interrupted:false:mipa on Local Linux was closed while this response was in progress.',
      `user:${continuationPrompt(null).slice(0, 20)}`,
      `notice:status:${CONTINUED}`,
    ]);
    manager.dispose();
  });

  it('only offers to continue when the agent was waiting for the user, mentioning the unanswered question', async () => {
    const { workspace, conversationId } = await setup();
    await stopWhileWorking(workspace, conversationId, (provider) => {
      void provider.last.listener.question(
        {
          requestId: 'q1',
          toolUseId: 't1',
          questions: [{ question: 'Which?', header: 'Which', options: [], multiSelect: false }],
        },
        new AbortController().signal,
      );
    });

    const provider = new FakeProvider();
    const manager = managerFor(workspace, provider, await openLog());
    manager.start();
    await settle();
    expect(provider.sessions.every((session) => session.prompts.length === 0)).toBe(true);
    const { items } = await manager.attach(conversationId, { send: () => undefined });
    expect(kinds(items)).toEqual([
      'interrupted:true:mipa on Local Linux was closed while this response was in progress.',
    ]);

    await manager.continueInterrupted(conversationId);
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual([
      continuationPrompt({ kind: 'question', label: 'Which?' }),
    ]);
    const after = await manager.attach(conversationId, { send: () => undefined });
    expect(after.items[0]).toMatchObject({ kind: 'interrupted', continuable: false });
    await expect(manager.continueInterrupted(conversationId)).rejects.toThrow(
      'This chat has nothing left to continue.',
    );
    manager.dispose();
  });

  it('drops the interruption when the user sends their own message instead', async () => {
    const { workspace, conversationId } = await setup();
    await workspace.execute('settings.update', {
      settings: { ...workspace.state.settings, resumeAfterRestart: false },
    });
    await stopWhileWorking(workspace, conversationId);

    const provider = new FakeProvider();
    const log = await openLog();
    const manager = managerFor(workspace, provider, log);
    manager.start();
    await settle();
    expect(provider.sessions.every((session) => session.prompts.length === 0)).toBe(true);
    await manager.prompt(conversationId, { text: 'Never mind, do this', attachments: [] });
    expect(log.entry(conversationId)).toBeUndefined();
    const { items } = await manager.attach(conversationId, { send: () => undefined });
    expect(items[0]).toMatchObject({ kind: 'interrupted', continuable: false });
    manager.dispose();
  });

  it('resumes a conversation whose turn had ended while a background task was still running', async () => {
    const { workspace, conversationId } = await setup();
    await stopWhileWorking(workspace, conversationId, (provider) => {
      provider.last.listener.backgroundTasks([{ id: 'b1', kind: 'command', label: 'npm test', toolUseId: null }]);
      provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    });
    const provider = new FakeProvider();
    const manager = managerFor(workspace, provider, await openLog());
    manager.start();
    await settle();
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual([continuationPrompt(null)]);
    manager.dispose();
  });

  it('reports the cut agents and how their resume goes', async () => {
    const { workspace, conversationId } = await setup();
    await stopWhileWorking(workspace, conversationId, (provider) => {
      provider.last.listener.backgroundTasks([{ id: 'b1', kind: 'command', label: 'npm test', toolUseId: null }]);
    });
    const provider = new FakeProvider();
    const manager = managerFor(workspace, provider, await openLog());
    const reports: string[][] = [];
    manager.subscribeRestart((report) => reports.push(report.agents.map((agent) => agent.state)));
    manager.start();
    expect(manager.restartReport()).toMatchObject({
      automatic: true,
      agents: [
        {
          conversationId,
          name: 'Refactor the parser',
          cause: 'quit',
          state: 'resuming',
          activity: ['Was mid-reply', 'Monitoring: npm test'],
        },
      ],
    });
    await settle();
    expect(reports).toEqual([['resumed']]);
    manager.dismissRestart([conversationId]);
    expect(manager.restartReport().agents).toEqual([]);
    manager.dispose();
  });

  it('lists an agent waiting for the user as needing them, and resumes it on request', async () => {
    const { workspace, conversationId } = await setup();
    await stopWhileWorking(workspace, conversationId, (provider) => {
      void provider.last.listener.permission(
        {
          requestId: 'p1',
          toolUseId: 't1',
          toolName: 'Bash',
          title: 'Run rm -rf build',
          description: null,
          canAlwaysAllow: false,
          defaultToNo: false,
        },
        new AbortController().signal,
      );
    });
    const provider = new FakeProvider();
    const manager = managerFor(workspace, provider, await openLog());
    manager.start();
    expect(manager.restartReport().agents.map((agent) => [agent.state, agent.activity])).toEqual([
      ['needsYou', ['Was mid-reply', 'Waiting for your approval: Run rm -rf build']],
    ]);
    await manager.resumeAfterRestart([conversationId]);
    expect(manager.restartReport().agents.map((agent) => agent.state)).toEqual(['resumed']);
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual([continuationPrompt(null)]);
    manager.dispose();
  });

  it('does not count a turn that ended normally as interrupted', async () => {
    const { workspace, conversationId } = await setup();
    await stopWhileWorking(workspace, conversationId, (provider) => {
      provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    });
    const log = await openLog();
    expect(log.interrupted()).toEqual([]);
  });
});
