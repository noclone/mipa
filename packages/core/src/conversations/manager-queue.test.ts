import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type ConversationId,
  type ConversationUpdate,
  emptyWorkspace,
  type MessageQueue,
  type PaneId,
} from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandError } from '../errors';
import { Workspace } from '../workspace';
import { FakeProvider } from './fake-provider';
import {
  ConversationManager,
  combinedQueue,
  QUEUED_COMMAND_WAITS,
  SEND_ALL_COMMAND,
  SEND_ALL_EDITING,
  SEND_ALL_WORKING,
} from './manager';
import type { Prompt } from './provider';
import { QueuedMessageStore } from './queued-messages';
import { NO_TOKENS } from './token-meter';

class RecordingClient {
  readonly updates: ConversationUpdate[] = [];
  send(_conversationId: ConversationId, update: ConversationUpdate): void {
    this.updates.push(update);
  }

  get queue(): MessageQueue | null {
    const update = this.updates.findLast((candidate) => candidate.type === 'queue');
    return update?.type === 'queue' ? update.queue : null;
  }
}

const text = (value: string): Prompt => ({ text: value, attachments: [] });

let directory: string;
let counter: number;

const newId = (): string => `id-${++counter}`;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
const stores: QueuedMessageStore[] = [];

const openStore = async (): Promise<QueuedMessageStore> => {
  const store = new QueuedMessageStore(path.join(directory, 'queued-messages.json'), {
    onError: (error) => {
      throw error;
    },
  });
  await store.open();
  stores.push(store);
  return store;
};

const setup = async (workspace?: Workspace, existing?: ConversationId) => {
  const state = workspace ?? new Workspace(emptyWorkspace(), { newId, isDirectory: async () => true, now: () => 0 });
  let conversationId = existing;
  if (conversationId === undefined) {
    const { projectId } = await state.execute('project.add', { rootPath: '/work/app' });
    const project = state.state.projects.find((candidate) => candidate.id === projectId);
    const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
    conversationId = (
      await state.execute('pane.openConversation', { paneId: tab?.root.id as PaneId, conversationId: null })
    ).conversationId;
  }
  const provider = new FakeProvider();
  const store = await openStore();
  const manager = new ConversationManager(state, { provider, newId, now: () => 5000, queue: store });
  manager.start();
  const client = new RecordingClient();
  const snapshot = await manager.attach(conversationId, client);
  return { workspace: state, conversationId, provider, manager, client, snapshot, store };
};

const texts = (queue: MessageQueue | null): string[] => queue?.messages.map((message) => message.text) ?? [];

const working = async () => {
  const context = await setup();
  await context.manager.prompt(context.conversationId, text('first'));
  return context;
};

const rejection = async (promise: Promise<unknown>): Promise<CommandError> => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof CommandError)) {
    throw new Error(`expected a command error, got ${String(error)}`);
  }
  return error;
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-queue-'));
  counter = 0;
});

afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.close();
  }
  await rm(directory, { recursive: true, force: true });
});

describe('the queue of messages sent while the agent works', () => {
  it('holds a message sent during a turn and sends it as the next turn once the turn ends', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('second'));
    await manager.prompt(conversationId, text('third'));
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first']);
    expect(texts(client.queue)).toEqual(['second', 'third']);
    expect(client.queue?.messages[0]).toEqual({ id: expect.any(String), text: 'second', attachments: [], at: 5000 });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'second']);
    expect(provider.last.deliveries).toEqual(['turn', 'turn']);
    expect(texts(client.queue)).toEqual(['third']);
    expect(manager.statuses().get(conversationId)).toMatchObject({ activity: 'running', attention: false });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'second', 'third']);
    expect(texts(client.queue)).toEqual([]);
  });

  it('keeps the queued id as the id of the message once sent', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('second'));
    const queuedId = client.queue?.messages[0]?.id;
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(provider.last.messageIds.at(-1)).toBe(queuedId);
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items.findLast((item) => item.kind === 'user')).toMatchObject({ id: queuedId, text: 'second' });
  });

  it('steers a message into the running turn instead of queueing it', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('look at b.ts too'), true);
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'look at b.ts too']);
    expect(provider.last.deliveries).toEqual(['turn', 'steer']);
    expect(client.queue).toBeNull();
  });

  it('queues a slash command even when asked to steer it', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('/compact'), true);
    expect(provider.last.prompts).toHaveLength(1);
    expect(texts(client.queue)).toEqual(['/compact']);
    const messageId = client.queue?.messages[0]?.id ?? '';
    expect((await rejection(manager.queueSend(conversationId, messageId))).message).toBe(QUEUED_COMMAND_WAITS);
  });

  it('steers one queued card with Steer, and sends it as a turn when the agent is idle', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('second'));
    await manager.prompt(conversationId, text('third'));
    const [second, third] = client.queue?.messages ?? [];
    await manager.queueSend(conversationId, third?.id ?? '');
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'third']);
    expect(provider.last.deliveries).toEqual(['turn', 'steer']);
    expect(texts(client.queue)).toEqual(['second']);
    await manager.interrupt(conversationId);
    provider.last.listener.turnEnded({ kind: 'interrupted' }, NO_TOKENS);
    expect(client.queue?.pause).toBe('stopped');
    await manager.queueSend(conversationId, second?.id ?? '');
    expect(provider.last.deliveries).toEqual(['turn', 'steer', 'turn']);
    expect(client.queue).toEqual({ messages: [], pause: null, editing: null });
  });

  it('pauses the queue after a Stop or a failure until Resume', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('second'));
    provider.last.listener.turnEnded({ kind: 'interrupted' }, NO_TOKENS);
    expect(client.queue?.pause).toBe('stopped');
    expect(provider.last.prompts).toHaveLength(1);
    expect(manager.statuses().get(conversationId)).toMatchObject({ activity: 'idle', attention: true });
    await manager.queueResume(conversationId);
    expect(client.queue).toEqual({ messages: [], pause: null, editing: null });
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'second']);
    await manager.prompt(conversationId, text('third'));
    provider.last.listener.turnEnded({ kind: 'failed', message: 'overloaded' }, NO_TOKENS);
    expect(client.queue?.pause).toBe('failed');
    expect(provider.last.prompts).toHaveLength(2);
  });

  it('lifts the pause when the person starts a new turn, and sends the rest after it', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('second'));
    provider.last.listener.turnEnded({ kind: 'interrupted' }, NO_TOKENS);
    await manager.prompt(conversationId, text('new idea'));
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'new idea']);
    expect(client.queue?.pause).toBeNull();
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'new idea', 'second']);
  });

  it('pauses the queue when the agent stops in the middle of a turn', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('second'));
    provider.last.listener.closed('the process exited');
    expect(client.queue?.pause).toBe('failed');
    expect(provider.sessions).toHaveLength(1);
  });

  it('edits, deletes, moves and clears queued messages', async () => {
    const { manager, conversationId, client } = await working();
    for (const value of ['a', 'b', 'c']) {
      await manager.prompt(conversationId, text(value));
    }
    const [a, b, c] = client.queue?.messages ?? [];
    await manager.queueEdit(conversationId, b?.id ?? '', 'b2');
    expect(texts(client.queue)).toEqual(['a', 'b2', 'c']);
    await manager.queueMove(conversationId, c?.id ?? '', a?.id ?? '');
    expect(texts(client.queue)).toEqual(['c', 'a', 'b2']);
    await manager.queueMove(conversationId, c?.id ?? '', null);
    expect(texts(client.queue)).toEqual(['a', 'b2', 'c']);
    await manager.queueDelete(conversationId, a?.id ?? '');
    expect(texts(client.queue)).toEqual(['b2', 'c']);
    expect((await rejection(manager.queueDelete(conversationId, a?.id ?? ''))).code).toBe('not_found');
    await expect(manager.queueEdit(conversationId, b?.id ?? '', '  ')).rejects.toThrow('the message is empty');
    await manager.queueClear(conversationId);
    expect(client.queue).toEqual({ messages: [], pause: null, editing: null });
  });

  it('holds the next card while it is being edited, and sends it once the edit ends', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('second'));
    const messageId = client.queue?.messages[0]?.id ?? '';
    await manager.queueEditing(conversationId, messageId, client);
    expect(client.queue?.editing).toBe(messageId);
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(provider.last.prompts).toHaveLength(1);
    expect(manager.statuses().get(conversationId)).toMatchObject({ activity: 'idle', attention: true });
    await manager.queueEdit(conversationId, messageId, 'second, reworded');
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'second, reworded']);
  });

  it('ends an edit when the editing client goes away', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('second'));
    const watcher = new RecordingClient();
    await manager.attach(conversationId, watcher);
    await manager.queueEditing(conversationId, client.queue?.messages[0]?.id ?? '', client);
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    manager.detach(conversationId, client);
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'second']);
    expect(watcher.queue).toEqual({ messages: [], pause: null, editing: null });
  });

  it('sends the whole queue as one message once the agent is idle', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.prompt(conversationId, text('one'));
    await manager.prompt(conversationId, text('two'));
    expect((await rejection(manager.queueSendAll(conversationId))).message).toBe(SEND_ALL_WORKING);
    provider.last.listener.turnEnded({ kind: 'interrupted' }, NO_TOKENS);
    await manager.queueEditing(conversationId, client.queue?.messages[1]?.id ?? '', client);
    expect((await rejection(manager.queueSendAll(conversationId))).message).toBe(SEND_ALL_EDITING);
    await manager.queueEditing(conversationId, null, client);
    await manager.queueSendAll(conversationId);
    expect(provider.last.prompts.at(-1)?.text).toBe('Queued #1\n\none\n\n---\n\nQueued #2\n\ntwo');
    expect(client.queue).toEqual({ messages: [], pause: null, editing: null });
  });

  it('refuses to send a slash command with the rest of the queue', async () => {
    const { manager, provider, conversationId } = await working();
    await manager.prompt(conversationId, text('one'));
    await manager.prompt(conversationId, text('/compact'));
    provider.last.listener.turnEnded({ kind: 'interrupted' }, NO_TOKENS);
    expect((await rejection(manager.queueSendAll(conversationId))).message).toBe(SEND_ALL_COMMAND);
  });

  it('numbers the images of the merged messages one after the other', () => {
    const image = { kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'aGVsbG8=' } as const;
    const merged = combinedQueue([
      { id: '1', text: 'see [Image #1] and [Image #2]', attachments: [image, image], at: 0 },
      { id: '2', text: 'and [Image #1]', attachments: [image], at: 0 },
    ]);
    expect(merged.text).toBe('Queued #1\n\nsee [Image #1] and [Image #2]\n\n---\n\nQueued #2\n\nand [Image #3]');
    expect(merged.attachments).toHaveLength(3);
  });

  it('keeps the queue across a restart of the core, paused until Resume', async () => {
    const first = await working();
    const image = { kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'aGVsbG8=' } as const;
    await first.manager.prompt(first.conversationId, { text: 'with [Image #1]', attachments: [image] });
    first.manager.dispose();
    await settle();
    const saved = JSON.parse(await readFile(path.join(directory, 'queued-messages.json'), 'utf8'));
    expect(saved).toMatchObject({ format: 'mipa-queued-messages', version: 1 });
    const second = await setup(first.workspace, first.conversationId);
    expect(second.snapshot.queue).toEqual({
      messages: [
        {
          id: expect.any(String),
          text: 'with [Image #1]',
          attachments: [{ kind: 'image', name: 'a.png', mediaType: 'image/png', bytes: 5 }],
          at: 5000,
        },
      ],
      pause: 'restarted',
      editing: null,
    });
    await second.manager.queueResume(second.conversationId);
    expect(second.provider.last.prompts).toEqual([{ text: 'with [Image #1]', attachments: [image] }]);
  });

  it('forgets the queue of a deleted conversation', async () => {
    const { manager, workspace, conversationId, store } = await working();
    await manager.prompt(conversationId, text('second'));
    const projectId = workspace.state.projects[0]?.id;
    if (projectId === undefined) {
      throw new Error('expected a project');
    }
    await workspace.execute('project.remove', { projectId });
    expect(store.messages(conversationId)).toEqual([]);
  });

  it('sends a message from the phone at once, as the phone already shows it', async () => {
    const { manager, provider, conversationId, client } = await working();
    await manager.promptFromRemote(conversationId, text('from the phone'), '1b6e1d4a-8f0c-4d7e-9a51-2f3c4b5d6e7f');
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['first', 'from the phone']);
    expect(client.queue).toBeNull();
  });
});
