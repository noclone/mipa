import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CoreClient, CoreRequestError } from '@mipa/client';
import { connectUnixSocket } from '@mipa/client/unix-socket';
import {
  type ConversationId,
  type ConversationItem,
  type ConversationUpdate,
  emptyWorkspace,
  type PaneId,
} from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from './conversations/fake-provider';
import { type ConversationClient, ConversationManager, type ConversationSnapshot } from './conversations/manager';
import { NO_TOKENS } from './conversations/token-meter';
import { FileManager } from './files';
import { GitManager } from './git';
import { type CoreServer, listen } from './server';
import type { TerminalService } from './terminals';
import { Workspace } from './workspace';
import { WorktreeService } from './worktrees/service';

const noTerminals: TerminalService = {
  inspect: () => {
    throw new Error('unused');
  },
  attach: () => {
    throw new Error('unused');
  },
  detach: () => undefined,
  detachAll: () => undefined,
  input: () => undefined,
  resize: () => undefined,
  screenText: () => '',
  commands: () => ({ reported: false, commands: [] }),
  statuses: () => new Map(),
  subscribeStatus: () => () => undefined,
};

let directory: string;
let server: CoreServer;
let workspace: Workspace;
let provider: FakeProvider;
let duringAttach: ((conversationId: ConversationId, client: ConversationClient) => void) | null;

class HookedManager extends ConversationManager {
  override async attach(conversationId: ConversationId, client: ConversationClient): Promise<ConversationSnapshot> {
    const snapshot = await super.attach(conversationId, client);
    duringAttach?.(conversationId, client);
    return snapshot;
  }
}

let manager: HookedManager;
const clients: CoreClient[] = [];

const connect = async (): Promise<CoreClient> => {
  const client = await CoreClient.connect(await connectUnixSocket(path.join(directory, 'core.sock')));
  clients.push(client);
  return client;
};

const waitFor = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const openConversation = async (): Promise<ConversationId> => {
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const tab = workspace.state.projects.find((project) => project.id === projectId)?.tabs[0];
  if (tab?.root.kind !== 'pane') {
    throw new Error('expected a single pane');
  }
  const { conversationId } = await workspace.execute('pane.openConversation', {
    paneId: tab.root.id as PaneId,
    conversationId: null,
  });
  return conversationId;
};

interface Seen {
  snapshot: ConversationItem[] | null;
  readonly updates: ConversationUpdate[];
}

const recorder = (): { seen: Seen; handlers: Parameters<CoreClient['attachConversation']>[1] } => {
  const seen: Seen = { snapshot: null, updates: [] };
  return {
    seen,
    handlers: {
      snapshot: (items) => {
        seen.snapshot = items;
      },
      update: (update) => {
        seen.updates.push(update);
      },
    },
  };
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-server-conversations-'));
  let counter = 0;
  const newId = (): string => `id-${++counter}`;
  workspace = new Workspace(emptyWorkspace(), { newId, isDirectory: async () => true, now: () => 0 });
  provider = new FakeProvider();
  manager = new HookedManager(workspace, { provider, newId, now: () => 0 });
  manager.start();
  duringAttach = null;
  server = await listen(
    path.join(directory, 'core.sock'),
    {
      workspace,
      terminals: noTerminals,
      conversations: manager,
      files: new FileManager(workspace),
      git: new GitManager(workspace),
      worktrees: new WorktreeService({ workspace, input: () => undefined, isBusy: () => false, newId: randomUUID }),
      agents: {
        workOnTodos: async () => {
          throw new Error('no agents in this test');
        },
      },
      todoImages: {
        attach: async () => {
          throw new Error('no TODO images in this test');
        },
        remove: async () => undefined,
        read: async () => {
          throw new Error('no TODO images in this test');
        },
      },
      externalTools: {
        list: () => ({ tools: [] }),
        call: async () => {
          throw new Error('no external tools in this test');
        },
      },
    },
    { onInternalError: () => undefined },
  );
});

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  manager.dispose();
  await server.close();
  await rm(directory, { recursive: true, force: true });
});

describe('conversation methods over the socket', () => {
  it('holds updates sent while an attach is answered until after its snapshot', async () => {
    const conversationId = await openConversation();
    duringAttach = (id, client) =>
      client.send(id, { type: 'item', item: { kind: 'assistant', id: 'during', parentToolUseId: null, text: 'x' } });
    const client = await connect();
    const { seen, handlers } = recorder();
    await client.attachConversation(conversationId, handlers);
    expect(seen.snapshot).toEqual([]);
    expect(seen.updates).toEqual([
      { type: 'item', item: { kind: 'assistant', id: 'during', parentToolUseId: null, text: 'x' } },
    ]);
  });

  it('streams a turn to attached clients and broadcasts statuses', async () => {
    const conversationId = await openConversation();
    const watcher = await connect();
    const client = await connect();
    const { seen, handlers } = recorder();
    await client.attachConversation(conversationId, handlers);
    await client.request('conversation.prompt', { conversationId, text: 'hello' });
    await waitFor(() => watcher.conversationStatuses.get(conversationId)?.activity === 'running');
    provider.last.listener.update({
      type: 'item',
      item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: 'Hi' },
    });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    await waitFor(() => watcher.conversationStatuses.get(conversationId)?.attention === true);
    expect(seen.updates.map((update) => (update.type === 'item' ? update.item.kind : update.type))).toEqual([
      'user',
      'assistant',
      'turn',
    ]);
    await client.request('conversation.markSeen', { conversationId });
    await waitFor(() => watcher.conversationStatuses.get(conversationId)?.attention === false);
    const late = await connect();
    expect(late.conversationStatuses.get(conversationId)).toEqual({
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
    });
  });

  it('previews and rewinds a conversation, resetting what attached clients show', async () => {
    const conversationId = await openConversation();
    const client = await connect();
    const { seen, handlers } = recorder();
    await client.attachConversation(conversationId, handlers);
    await client.request('conversation.prompt', { conversationId, text: 'first' });
    provider.last.listener.started({ sessionId: 'session-1', model: null });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    await client.request('conversation.prompt', { conversationId, text: 'second' });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    const second = provider.last.messageIds[1] ?? '';
    provider.forkPoint = async () => 'kept';
    expect(await client.request('conversation.rewindPreview', { conversationId, messageId: second })).toEqual({
      files: { available: true, filesChanged: ['/work/app/a.txt'], insertions: 1, deletions: 2 },
    });
    expect(
      await client.request('conversation.rewind', {
        conversationId,
        messageId: second,
        conversation: true,
        files: false,
      }),
    ).toEqual({ text: 'second' });
    await waitFor(() => seen.updates.at(-1)?.type === 'reset');
    const reset = seen.updates.at(-1);
    expect(reset?.type === 'reset' ? reset.items.map((item) => item.kind) : null).toEqual(['user', 'turn']);
    await expect(
      client.request('conversation.rewind', { conversationId, messageId: second, conversation: false, files: false }),
    ).rejects.toBeInstanceOf(CoreRequestError);
  });

  it('answers permission requests and reports unknown ones', async () => {
    const conversationId = await openConversation();
    const client = await connect();
    await client.request('conversation.prompt', { conversationId, text: 'list files' });
    const answer = provider.last.listener.permission(
      {
        requestId: 'r1',
        toolUseId: 't1',
        toolName: 'Bash',
        title: 'Run ls',
        description: null,
        canAlwaysAllow: false,
        defaultToNo: false,
      },
      new AbortController().signal,
    );
    await client.request('conversation.answerPermission', { conversationId, requestId: 'r1', answer: 'allow' });
    await expect(answer).resolves.toBe('allow');
    const error = await client
      .request('conversation.answerPermission', { conversationId, requestId: 'r1', answer: 'deny' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CoreRequestError);
    expect((error as CoreRequestError).code).toBe('not_found');
  });

  it('answers questions', async () => {
    const conversationId = await openConversation();
    const client = await connect();
    await client.request('conversation.prompt', { conversationId, text: 'ask me' });
    const answer = provider.last.listener.question(
      {
        requestId: 'q1',
        toolUseId: 't1',
        questions: [
          {
            question: 'Go?',
            header: '',
            options: [{ label: 'Yes', description: '', preview: null }],
            multiSelect: false,
          },
        ],
      },
      new AbortController().signal,
    );
    await client.request('conversation.answerQuestion', {
      conversationId,
      requestId: 'q1',
      answer: { kind: 'answered', answers: { 'Go?': 'Yes' } },
    });
    await expect(answer).resolves.toEqual({ kind: 'answered', answers: { 'Go?': 'Yes' } });
  });

  it('lists and imports Claude sessions started outside mipa', async () => {
    await openConversation();
    const projectId = workspace.state.projects[0]?.id;
    provider.listSessions = async () => [{ sessionId: 's1', title: 'Outside', lastActiveAt: 5 }];
    const client = await connect();
    expect(await client.request('conversation.listExternal', {})).toEqual({
      sessions: [{ projectId, sessionId: 's1', title: 'Outside', lastActiveAt: 5, worktree: null }],
    });
    const { conversationId } = await client.request('conversation.import', {
      projectId: projectId as never,
      sessionId: 's1',
    });
    expect(workspace.state.conversations.find((candidate) => candidate.id === conversationId)?.providerSessionId).toBe(
      's1',
    );
  });

  it('stops delivering updates after a detach', async () => {
    const conversationId = await openConversation();
    const client = await connect();
    const { seen, handlers } = recorder();
    const attachment = await client.attachConversation(conversationId, handlers);
    await attachment.detach();
    await client.request('conversation.prompt', { conversationId, text: 'hello' });
    provider.last.listener.update({
      type: 'item',
      item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: 'Hi' },
    });
    await client.request('conversation.markSeen', { conversationId });
    expect(seen.updates).toEqual([]);
    await client.attachConversation(conversationId, handlers);
    expect(seen.snapshot?.map((item) => item.id)).toEqual([expect.any(String), 'a1']);
  });
});
