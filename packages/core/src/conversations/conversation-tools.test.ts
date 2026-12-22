import {
  type ConversationId,
  type ConversationItem,
  type ConversationStatus,
  EMPTY_QUEUE,
  emptyWorkspace,
  type ProjectId,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { Workspace } from '../workspace';
import { createConversationTools, MAX_MESSAGE_LENGTH } from './conversation-tools';
import type { ConversationClient } from './manager';

const IDLE: ConversationStatus = {
  activity: 'idle',
  attention: false,
  headline: null,
  context: null,
  agent: null,
  clipboard: null,
  reminder: null,
  suggestion: null,
  tokens: null,
  background: [],
  remoteControl: null,
  compactingSince: null,
};

const setup = async () => {
  let counter = 0;
  let clock = 0;
  const workspace = new Workspace(emptyWorkspace(), {
    newId: () => `id-${++counter}`,
    isDirectory: async () => true,
    now: () => ++clock,
  });
  const open = async (projectId: ProjectId): Promise<ConversationId> => {
    const { paneId } = await workspace.execute('tab.create', { projectId });
    return (await workspace.execute('pane.openConversation', { paneId, conversationId: null })).conversationId;
  };
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const { projectId: otherId } = await workspace.execute('project.add', { rootPath: '/work/other' });
  const first = await open(projectId);
  const second = await open(projectId);
  const third = await open(otherId);
  const statuses = new Map<ConversationId, ConversationStatus>();
  const attached = new Set<ConversationClient>();
  let items: ConversationItem[] = [];
  const tools = createConversationTools({
    workspace,
    conversations: () => ({
      statuses: () => statuses,
      attach: async (conversationId, client) => {
        attached.add(client);
        return { items, status: statuses.get(conversationId) ?? IDLE, queue: EMPTY_QUEUE };
      },
      detach: (_conversationId, client) => {
        attached.delete(client);
      },
    }),
  });
  const run = async (name: string, input: unknown) => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      throw new Error(`no tool ${name}`);
    }
    return JSON.parse(await tool.run(input));
  };
  const setItems = (next: ConversationItem[]): void => {
    items = next;
  };
  return { projectId, otherId, first, second, third, statuses, attached, run, setItems };
};

const ids = (result: { conversations: { conversationId: string }[] }): string[] =>
  result.conversations.map((conversation) => conversation.conversationId);

describe('conversation_status', () => {
  it('puts the conversations that are active or need attention first, then the most recent', async () => {
    const { first, second, third, statuses, run } = await setup();
    expect(ids(await run('conversation_status', {}))).toEqual([third, second, first]);
    statuses.set(first, { ...IDLE, activity: 'waiting', attention: true, headline: 'Run npm test?' });
    const result = await run('conversation_status', {});
    expect(ids(result)).toEqual([first, third, second]);
    expect(result.conversations[0]).toMatchObject({
      projectName: 'app',
      activity: 'waiting',
      needsAttention: true,
      headline: 'Run npm test?',
    });
    expect(result.conversations[1]).toMatchObject({ activity: 'idle', needsAttention: false });
  });

  it('narrows to a project or a conversation, and says how many it leaves out', async () => {
    const { projectId, first, second, run } = await setup();
    expect(ids(await run('conversation_status', { projectId }))).toEqual([second, first]);
    expect(ids(await run('conversation_status', { conversationId: first }))).toEqual([first]);
    expect(await run('conversation_status', { limit: 1 })).toMatchObject({ leftOut: 2 });
    await expect(run('conversation_status', { conversationId: 'ghost' })).rejects.toThrow('ghost');
  });
});

describe('conversation_read', () => {
  it('gives the last messages without tool calls and subagents, and lets go of the conversation', async () => {
    const { first, attached, run, setItems } = await setup();
    setItems([
      { kind: 'user', id: 'u1', text: 'old question', at: 0, attachments: [] },
      { kind: 'user', id: 'u2', text: 'fix it', at: 1000, attachments: [] },
      { kind: 'assistant', id: 'a1', parentToolUseId: 'agent', text: 'from a subagent' },
      {
        kind: 'tool',
        id: 't1',
        parentToolUseId: null,
        name: 'Bash',
        input: {},
        status: 'running',
        output: null,
        images: [],
        background: null,
      },
      { kind: 'assistant', id: 'a2', parentToolUseId: null, text: 'done' },
    ]);
    const result = await run('conversation_read', { conversationId: first, messages: 2 });
    expect(result.messages).toEqual([
      { from: 'user', at: '1970-01-01T00:00:01.000Z', text: 'fix it' },
      { from: 'agent', text: 'done' },
    ]);
    expect(result).toMatchObject({ earlierMessages: 1, runningTools: ['Bash'], waitingFor: [], queuedMessages: 0 });
    expect(attached.size).toBe(0);
  });

  it('cuts a long message and says so', async () => {
    const { first, run, setItems } = await setup();
    setItems([{ kind: 'assistant', id: 'a', parentToolUseId: null, text: 'x'.repeat(MAX_MESSAGE_LENGTH + 5) }]);
    const { messages } = await run('conversation_read', { conversationId: first });
    expect(messages[0].text).toMatch(/x\n\(5 more characters left out\)$/);
  });

  it('gives only the permission and the question still waiting', async () => {
    const { first, run, setItems } = await setup();
    const permission = {
      kind: 'permission',
      toolUseId: 't',
      toolName: 'Bash',
      title: 'Run npm test?',
      description: null,
      canAlwaysAllow: true,
      defaultToNo: false,
    } as const;
    setItems([
      { ...permission, id: 'p1', decision: 'allow' },
      { ...permission, id: 'p2', decision: null },
      {
        kind: 'question',
        id: 'q',
        toolUseId: 't2',
        questions: [
          {
            question: 'Which one?',
            header: 'Pick',
            multiSelect: false,
            options: [{ label: 'Red', description: '', preview: null }],
          },
        ],
        answers: null,
        decision: null,
      },
    ]);
    const { waitingFor } = await run('conversation_read', { conversationId: first });
    expect(waitingFor).toEqual([
      { kind: 'permission', toolName: 'Bash', title: 'Run npm test?', description: null },
      { kind: 'question', questions: [{ question: 'Which one?', options: ['Red'] }] },
    ]);
  });
});
