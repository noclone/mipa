import {
  type ConversationId,
  type ConversationItem,
  type ConversationStatus,
  type ConversationUpdate,
  DEFAULT_GROUP_AGENT,
  DEFAULT_TODO_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type PaneId,
  type PermissionAnswer,
  type ProjectId,
  ProjectId as ProjectIdSchema,
  type QuestionAnswer,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { CommandError } from '../errors';
import { newTab } from '../tabs';
import { Workspace } from '../workspace';
import { FakeProvider } from './fake-provider';
import { ConversationManager, type ConversationManagerOptions, SUMMARY_LENGTH, summaryOf } from './manager';
import type { PermissionRequest, Prompt, QuestionRequest } from './provider';
import { NO_TOKENS } from './token-meter';

class RecordingClient {
  readonly updates: ConversationUpdate[] = [];
  send(_conversationId: ConversationId, update: ConversationUpdate): void {
    this.updates.push(update);
  }
}

const textPrompt = (text: string): Prompt => ({ text, attachments: [] });

const permissionRequest = (requestId: string): PermissionRequest => ({
  requestId,
  toolUseId: `tool-${requestId}`,
  toolName: 'Bash',
  title: 'Run ls',
  description: null,
  canAlwaysAllow: true,
  defaultToNo: false,
});

const questionRequest = (requestId: string): QuestionRequest => ({
  requestId,
  toolUseId: `tool-${requestId}`,
  questions: [
    {
      question: 'Which colour?',
      header: 'Colour',
      options: [
        { label: 'Red', description: '', preview: null },
        { label: 'Blue', description: '', preview: null },
      ],
      multiSelect: false,
    },
    {
      question: 'Which fruits?',
      header: 'Fruits',
      options: [
        { label: 'Apple', description: '', preview: null },
        { label: 'Plum', description: '', preview: null },
      ],
      multiSelect: true,
    },
  ],
});

const setup = async (options: Pick<ConversationManagerOptions, 'worktreesFolder'> = {}) => {
  let counter = 0;
  let clock = 1000;
  const newId = (): string => `id-${++counter}`;
  const workspace = new Workspace(emptyWorkspace(), {
    newId,
    isDirectory: async () => true,
    now: () => clock,
  });
  const provider = new FakeProvider();
  const manager = new ConversationManager(workspace, {
    provider,
    newId,
    now: () => clock,
    tools: (conversationId) => [
      { name: `tool-of-${conversationId}`, description: '', input: {}, readOnly: true, run: async () => '' },
    ],
    ...options,
  });
  manager.start();
  const statuses: [ConversationId, ConversationStatus | null][] = [];
  manager.subscribeStatus((conversationId, status) => statuses.push([conversationId, status]));
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const { projectId: otherProjectId } = await workspace.execute('project.add', { rootPath: '/work/elsewhere' });
  const paneOf = (id: ProjectId): PaneId => {
    const project = workspace.state.projects.find((candidate) => candidate.id === id);
    const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
    if (tab?.root.kind !== 'pane') {
      throw new Error('expected a single pane');
    }
    return tab.root.id;
  };
  const { conversationId } = await workspace.execute('pane.openConversation', {
    paneId: paneOf(projectId),
    conversationId: null,
  });
  const conversation = () => workspace.state.conversations.find((candidate) => candidate.id === conversationId);
  return {
    workspace,
    provider,
    manager,
    statuses,
    projectId,
    otherProjectId,
    conversationId,
    conversation,
    tick: (ms: number) => {
      clock += ms;
    },
  };
};

const expectNotFound = async (promise: Promise<unknown>): Promise<void> => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(CommandError);
  expect((error as CommandError).code).toBe('not_found');
};

describe('summaryOf', () => {
  it('keeps the first non-empty line', () => {
    expect(summaryOf('\n  fix the build  \nthen deploy')).toBe('fix the build');
  });

  it('truncates long lines', () => {
    const summary = summaryOf('x'.repeat(500));
    expect(summary).toHaveLength(SUMMARY_LENGTH);
    expect(summary?.endsWith('…')).toBe(true);
  });

  it('returns null for blank text', () => {
    expect(summaryOf('   ')).toBeNull();
  });
});

describe('ConversationManager', () => {
  it('attaches a new conversation without history or session', async () => {
    const { manager, provider, conversationId } = await setup();
    const snapshot = await manager.attach(conversationId, new RecordingClient());
    expect(snapshot).toEqual({
      items: [],
      status: {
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
      },
      queue: { messages: [], pause: null, editing: null },
    });
    expect(provider.sessions).toHaveLength(0);
  });

  it('loads the history of a resumed conversation once', async () => {
    const { manager, provider, workspace, conversationId, conversation } = await setup();
    const current = conversation();
    if (current === undefined) {
      throw new Error('missing conversation');
    }
    await workspace.update(() => [
      { type: 'conversation.updated', conversation: { ...current, providerSessionId: 'session-1' } },
    ]);
    const history: ConversationItem[] = [{ kind: 'user', id: 'u1', text: 'hello', at: null, attachments: [] }];
    let loads = 0;
    provider.history = async (sessionId, directory, upTo) => {
      loads++;
      expect(sessionId).toBe('session-1');
      expect(directory).toBe('/work/app');
      expect(upTo).toBeNull();
      return { items: history, images: new Map() };
    };
    const [first, second] = await Promise.all([
      manager.attach(conversationId, new RecordingClient()),
      manager.attach(conversationId, new RecordingClient()),
    ]);
    expect(first.items).toEqual(history);
    expect(second.items).toEqual(history);
    expect(loads).toBe(1);
  });

  it('shows a notice when the history cannot be loaded', async () => {
    const { manager, provider, workspace, conversationId, conversation } = await setup();
    const current = conversation();
    if (current === undefined) {
      throw new Error('missing conversation');
    }
    await workspace.update(() => [
      { type: 'conversation.updated', conversation: { ...current, providerSessionId: 'session-1' } },
    ]);
    provider.history = async () => {
      throw new Error('file missing');
    };
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items).toEqual([
      {
        kind: 'notice',
        id: expect.any(String),
        level: 'error',
        text: 'The earlier messages could not be loaded: file missing',
      },
    ]);
  });

  it('starts sessions with the instructions and variables of the project group', async () => {
    const { manager, provider, workspace, projectId, conversationId } = await setup();
    const { groupId } = await workspace.execute('group.create', { name: 'perso' });
    await workspace.execute('project.move', { projectId, groupId });
    await workspace.execute('group.setAgent', {
      groupId,
      agent: {
        ...DEFAULT_GROUP_AGENT,
        systemPrompt: 'You may commit.',
        env: { APP_MODE: 'review' },
        allowedTools: ['Bash(npm test:*)'],
        deniedTools: ['WebFetch'],
      },
    });
    await manager.prompt(conversationId, textPrompt('hello'));
    expect(provider.last.options).toMatchObject({
      env: { APP_MODE: 'review' },
      instructions: 'You may commit.',
      allowedTools: ['Bash(npm test:*)'],
      deniedTools: ['WebFetch'],
    });
  });

  it('gives new conversations the permission mode and model of their group, and refuses variables mipa sets', async () => {
    const { workspace, otherProjectId: projectId } = await setup();
    const { groupId } = await workspace.execute('group.create', { name: 'pro' });
    await workspace.execute('project.move', { projectId, groupId });
    await expect(
      workspace.execute('group.setAgent', {
        groupId,
        agent: { ...DEFAULT_GROUP_AGENT, env: { PATH: '/bin' } },
      }),
    ).rejects.toThrow(/PATH/);
    await workspace.execute('group.setAgent', {
      groupId,
      agent: { ...DEFAULT_GROUP_AGENT, permissionMode: 'plan', model: 'haiku' },
    });
    const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
    const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
    if (tab?.root.kind !== 'pane') {
      throw new Error('expected a single pane');
    }
    const { conversationId } = await workspace.execute('pane.openConversation', {
      paneId: tab.root.id,
      conversationId: null,
    });
    expect(workspace.state.conversations.find((candidate) => candidate.id === conversationId)).toMatchObject({
      permissionMode: 'plan',
      model: 'haiku',
    });
  });

  it('opens a session on the first prompt and reuses it afterwards', async () => {
    const { manager, provider, conversationId, conversation, statuses, tick } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    tick(500);
    await manager.prompt(conversationId, textPrompt('fix the build\nplease'));
    expect(provider.sessions).toHaveLength(1);
    expect(provider.last.options).toEqual({
      cwd: '/work/app',
      resume: null,
      forkAt: null,
      model: null,
      effort: null,
      permissionMode: 'default',
      tools: [expect.objectContaining({ name: `tool-of-${conversationId}` })],
      env: {},
      instructions: null,
      allowedTools: [],
      deniedTools: [],
      mirror: null,
    });
    expect(provider.last.prompts).toEqual([textPrompt('fix the build\nplease')]);
    expect(client.updates).toEqual([
      {
        type: 'item',
        item: {
          kind: 'user',
          id: provider.last.messageIds[0],
          text: 'fix the build\nplease',
          at: 1500,
          attachments: [],
        },
      },
    ]);
    expect(conversation()?.summary).toBe('fix the build');
    expect(conversation()?.lastActiveAt).toBe(1500);
    expect(statuses.at(-1)).toEqual([
      conversationId,
      {
        activity: 'starting',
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
      },
    ]);

    provider.last.listener.started({ sessionId: 'session-1', model: 'opus' });
    await Promise.resolve();
    expect(statuses.at(-1)).toEqual([
      conversationId,
      {
        activity: 'running',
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
      },
    ]);
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    await manager.prompt(conversationId, textPrompt('and the tests'));
    expect(provider.sessions).toHaveLength(1);
    expect(provider.last.prompts).toEqual([textPrompt('fix the build\nplease'), textPrompt('and the tests')]);
    expect(conversation()?.summary).toBe('fix the build');
    expect(conversation()?.providerSessionId).toBe('session-1');
  });

  it('forwards provider updates to attached clients and the snapshot', async () => {
    const { manager, provider, conversationId } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    await manager.prompt(conversationId, textPrompt('hi'));
    const { listener } = provider.last;
    listener.update({ type: 'item', item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: '' } });
    listener.update({ type: 'textDelta', itemId: 'a1', text: 'Hel' });
    listener.update({ type: 'textDelta', itemId: 'a1', text: 'lo' });
    expect(client.updates.slice(1)).toEqual([
      { type: 'item', item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: '' } },
      { type: 'textDelta', itemId: 'a1', text: 'Hel' },
      { type: 'textDelta', itemId: 'a1', text: 'lo' },
    ]);
    const late = await manager.attach(conversationId, new RecordingClient());
    expect(late.items.at(-1)).toEqual({ kind: 'assistant', id: 'a1', parentToolUseId: null, text: 'Hello' });
  });

  it('keeps the images of tool results for clients that ask, without sending them along', async () => {
    const { manager, provider, conversationId } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    await manager.prompt(conversationId, textPrompt('hi'));
    const image = { mediaType: 'image/png', data: 'aGVsbG8=' } as const;
    provider.last.listener.update({ type: 'images', itemId: 't1', images: [image] });
    expect(client.updates).toHaveLength(1);
    expect(manager.image(conversationId, 't1', 0)).toEqual(image);
    await expectNotFound(Promise.resolve().then(() => manager.image(conversationId, 't1', 1)));
    await expectNotFound(Promise.resolve().then(() => manager.image(conversationId, 'other', 0)));
  });

  it('shows the attachments of a prompt and keeps its images for clients that ask', async () => {
    const { manager, provider, conversationId } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    const prompt = {
      text: '',
      attachments: [
        { kind: 'image', name: 'shot.png', mediaType: 'image/png', data: 'aGVsbG8=' },
        { kind: 'file', path: '/work/app/a.ts' },
      ],
    } as const;
    await manager.prompt(conversationId, prompt);
    expect(provider.last.prompts).toEqual([prompt]);
    const messageId = provider.last.messageIds[0] ?? '';
    expect(client.updates).toEqual([
      {
        type: 'item',
        item: {
          kind: 'user',
          id: messageId,
          text: '',
          at: expect.any(Number),
          attachments: [
            { kind: 'file', path: '/work/app/a.ts' },
            { kind: 'image', name: 'shot.png', mediaType: 'image/png', bytes: 5 },
          ],
        },
      },
    ]);
    expect(manager.image(conversationId, messageId, 0)).toEqual({ mediaType: 'image/png', data: 'aGVsbG8=' });
  });

  it('reports the agent settings and the context the session reads, and forgets the context on a rewind', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.attach(conversationId, new RecordingClient());
    await manager.prompt(conversationId, textPrompt('hi'));
    const agent = {
      model: 'claude-opus-5-5',
      label: 'Opus 5.5',
      effort: 'medium' as const,
      efforts: ['low' as const, 'medium' as const],
      models: [{ value: 'opus', resolved: 'claude-opus-5-5', label: 'Opus 5.5' }],
      commands: [],
    };
    provider.last.listener.configured(agent);
    provider.last.listener.context({ used: 1000, window: 200_000 });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(manager.statuses().get(conversationId)).toEqual({
      activity: 'idle',
      attention: true,
      headline: null,
      context: { used: 1000, window: 200_000 },
      agent,
      clipboard: null,
      reminder: null,
      suggestion: null,
      tokens: null,
      background: [],
      remoteControl: null,
      compactingSince: null,
    });
    const [first = ''] = provider.last.messageIds;
    await manager.rewind(conversationId, first, { conversation: true, files: false });
    expect(manager.statuses().get(conversationId)).toMatchObject({ context: null, agent });
  });

  it('reports the tokens of the running turn until it ends or the session closes', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    const usage = { input: 2, cacheCreation: 10, cacheRead: 100, output: 40 };
    provider.last.listener.tokens(usage);
    expect(manager.statuses().get(conversationId)?.tokens).toEqual(usage);
    provider.last.listener.turnEnded({ kind: 'completed' }, usage);
    expect(manager.statuses().get(conversationId)?.tokens).toBeNull();
    await manager.prompt(conversationId, textPrompt('again'));
    provider.last.listener.tokens(usage);
    provider.last.listener.closed('boom');
    expect(manager.statuses().get(conversationId)?.tokens).toBeNull();
  });

  it('stores the effort of a conversation and applies it to the running session', async () => {
    const { manager, provider, conversationId, conversation } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    await manager.setEffort(conversationId, 'max');
    expect(conversation()?.effort).toBe('max');
    expect(provider.last.calls).toEqual(['effort:max']);
    provider.last.listener.closed(null);
    await manager.prompt(conversationId, textPrompt('again'));
    expect(provider.last.options.effort).toBe('max');
  });

  it('stops sending updates to a detached client', async () => {
    const { manager, provider, conversationId } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    await manager.prompt(conversationId, textPrompt('hi'));
    manager.detach(conversationId, client);
    provider.last.listener.update({
      type: 'item',
      item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: 'x' },
    });
    expect(client.updates).toHaveLength(1);
  });

  it('heads the attention with the last answer of the turn, or the error of a failed one, until seen', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    provider.last.listener.update({
      type: 'item',
      item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: 'Done.\n\nI wait for the mockups.' },
    });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(manager.statuses().get(conversationId)?.headline).toBe('I wait for the mockups.');
    manager.markSeen(conversationId);
    expect(manager.statuses().get(conversationId)?.headline).toBeNull();
    await manager.prompt(conversationId, textPrompt('again'));
    expect(manager.statuses().get(conversationId)?.headline).toBeNull();
    provider.last.listener.turnEnded({ kind: 'failed', message: 'overloaded' }, NO_TOKENS);
    expect(manager.statuses().get(conversationId)?.headline).toBe('overloaded');
  });

  it('asks for attention when a turn ends and clears it when seen', async () => {
    const { manager, provider, conversationId, statuses } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(manager.statuses().get(conversationId)).toEqual({
      activity: 'idle',
      attention: true,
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
    manager.markSeen(conversationId);
    expect(statuses.at(-1)).toEqual([
      conversationId,
      {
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
      },
    ]);
  });

  it('closes each turn with its outcome, duration and tokens, and explains a failure in a notice', async () => {
    const { manager, provider, conversationId, tick } = await setup();
    const tokens = { input: 10, cacheCreation: 20, cacheRead: 300, output: 40 };
    await manager.prompt(conversationId, textPrompt('hi'));
    tick(200);
    await manager.prompt(conversationId, textPrompt('and more'), true);
    const [first, second] = provider.last.messageIds;
    await manager.interrupt(conversationId);
    expect(provider.last.calls).toEqual(['interrupt']);
    tick(1000);
    provider.last.listener.turnEnded({ kind: 'interrupted' }, tokens);
    await manager.prompt(conversationId, textPrompt('again'));
    const third = provider.last.messageIds[2];
    tick(3000);
    provider.last.listener.turnEnded({ kind: 'failed', message: 'rate limited' }, NO_TOKENS);
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items.map((item) => item.kind)).toEqual(['user', 'user', 'turn', 'user', 'notice', 'turn']);
    expect(items.filter((item) => item.kind !== 'user')).toEqual([
      { kind: 'turn', id: `turn:${first}`, outcome: 'interrupted', startedAt: 1000, endedAt: 2200, tokens },
      { kind: 'notice', id: expect.any(String), level: 'error', text: 'rate limited' },
      { kind: 'turn', id: `turn:${third}`, outcome: 'failed', startedAt: 2200, endedAt: 5200, tokens: NO_TOKENS },
    ]);
    expect(second).toBeDefined();
  });

  it('empties the chat when the agent starts a fresh context, without a turn row for the command', async () => {
    const { manager, provider, conversationId, conversation } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    await manager.prompt(conversationId, textPrompt('hi'));
    provider.last.listener.started({ sessionId: 'old', model: null });
    provider.last.listener.update({
      type: 'item',
      item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: 'hello' },
    });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    manager.markSeen(conversationId);
    await manager.prompt(conversationId, textPrompt('/clear'));
    provider.last.listener.reset();
    provider.last.listener.started({ sessionId: 'new', model: null });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(client.updates.at(-1)).toEqual({ type: 'reset', items: [] });
    expect((await manager.attach(conversationId, new RecordingClient())).items).toEqual([]);
    expect(manager.statuses().get(conversationId)).toMatchObject({ activity: 'idle', attention: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(conversation()?.providerSessionId).toBe('new');
    await manager.prompt(conversationId, textPrompt('next'));
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items.map((item) => item.kind)).toEqual(['user', 'turn']);
  });

  it('keeps the sessions a fresh context leaves, and only those', async () => {
    const { manager, provider, conversationId, conversation } = await setup();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    await manager.prompt(conversationId, textPrompt('hi'));
    provider.last.listener.started({ sessionId: 'first', model: null });
    await settle();
    provider.last.listener.started({ sessionId: 'forked', model: null });
    await settle();
    expect(conversation()?.clearedSessionIds).toEqual([]);
    provider.last.listener.reset();
    provider.last.listener.started({ sessionId: 'second', model: null });
    await settle();
    provider.last.listener.started({ sessionId: 'second', model: null });
    provider.last.listener.reset();
    provider.last.listener.started({ sessionId: 'third', model: null });
    await settle();
    expect(conversation()).toMatchObject({ providerSessionId: 'third', clearedSessionIds: ['forked', 'second'] });
  });

  it('keeps the turn row when the agent goes on working after a fresh context', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('implement the plan'));
    provider.last.listener.reset();
    provider.last.listener.update({
      type: 'item',
      item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: 'Implementing' },
    });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items.map((item) => item.kind)).toEqual(['assistant', 'turn']);
    expect(manager.statuses().get(conversationId)).toMatchObject({ attention: true });
  });

  it('waits for the user to answer a permission request', async () => {
    const { manager, provider, conversationId } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    await manager.prompt(conversationId, textPrompt('list files'));
    const answer = provider.last.listener.permission(permissionRequest('r1'), new AbortController().signal);
    expect(manager.statuses().get(conversationId)).toEqual({
      activity: 'waiting',
      attention: true,
      headline: 'Run ls',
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
    expect(client.updates.at(-1)).toEqual({
      type: 'item',
      item: {
        kind: 'permission',
        id: 'r1',
        toolUseId: 'tool-r1',
        toolName: 'Bash',
        title: 'Run ls',
        description: null,
        canAlwaysAllow: true,
        defaultToNo: false,
        decision: null,
      },
    });
    manager.answerPermission(conversationId, 'r1', 'allowAlways');
    await expect(answer).resolves.toBe<PermissionAnswer>('allowAlways');
    expect(client.updates.at(-1)).toMatchObject({ type: 'item', item: { id: 'r1', decision: 'allowAlways' } });
    expect(manager.statuses().get(conversationId)).toEqual({
      activity: 'running',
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
    expect(() => manager.answerPermission(conversationId, 'r1', 'deny')).toThrow(CommandError);
  });

  it('cancels a permission request the provider aborts', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('list files'));
    const abort = new AbortController();
    const answer = provider.last.listener.permission(permissionRequest('r1'), abort.signal);
    abort.abort();
    await expect(answer).resolves.toBe('deny');
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items.at(-1)).toMatchObject({ kind: 'permission', decision: 'cancelled' });
  });

  it('cancels pending permissions when the turn ends', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('list files'));
    const answer = provider.last.listener.permission(permissionRequest('r1'), new AbortController().signal);
    provider.last.listener.turnEnded({ kind: 'interrupted' }, NO_TOKENS);
    await expect(answer).resolves.toBe('deny');
  });

  it('waits for the user to answer questions and checks that every question is answered', async () => {
    const { manager, provider, conversationId } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    await manager.prompt(conversationId, textPrompt('ask me'));
    const answer = provider.last.listener.question(questionRequest('q1'), new AbortController().signal);
    expect(manager.statuses().get(conversationId)).toEqual({
      activity: 'waiting',
      attention: true,
      headline: 'Which colour?',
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
    expect(client.updates.at(-1)).toEqual({
      type: 'item',
      item: {
        kind: 'question',
        id: 'q1',
        toolUseId: 'tool-q1',
        questions: questionRequest('q1').questions,
        answers: null,
        decision: null,
      },
    });
    expect(() =>
      manager.answerQuestion(conversationId, 'q1', { kind: 'answered', answers: { 'Which colour?': 'Blue' } }),
    ).toThrow(CommandError);
    expect(() =>
      manager.answerQuestion(conversationId, 'q1', {
        kind: 'answered',
        answers: { 'Which colour?': 'Blue', 'Which fruits?': 'Plum', 'Which car?': 'None' },
      }),
    ).toThrow(CommandError);
    expect(() => manager.answerPermission(conversationId, 'q1', 'allow')).toThrow(CommandError);
    const answers = { 'Which colour?': 'Navy', 'Which fruits?': 'Apple, Plum' };
    manager.answerQuestion(conversationId, 'q1', { kind: 'answered', answers });
    await expect(answer).resolves.toEqual<QuestionAnswer>({ kind: 'answered', answers });
    expect(client.updates.at(-1)).toMatchObject({ item: { id: 'q1', decision: 'answered', answers } });
    expect(manager.statuses().get(conversationId)).toEqual({
      activity: 'running',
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
    expect(() => manager.answerQuestion(conversationId, 'q1', { kind: 'declined' })).toThrow(CommandError);
  });

  it('lets the user decline questions', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('ask me'));
    const answer = provider.last.listener.question(questionRequest('q1'), new AbortController().signal);
    manager.answerQuestion(conversationId, 'q1', { kind: 'declined' });
    await expect(answer).resolves.toEqual({ kind: 'declined' });
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items.at(-1)).toMatchObject({ kind: 'question', decision: 'declined', answers: null });
  });

  it('cancels questions the provider aborts or the turn leaves unanswered', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('ask me'));
    const abort = new AbortController();
    const aborted = provider.last.listener.question(questionRequest('q1'), abort.signal);
    abort.abort();
    await expect(aborted).resolves.toEqual({ kind: 'declined' });
    const unanswered = provider.last.listener.question(questionRequest('q2'), new AbortController().signal);
    provider.last.listener.turnEnded({ kind: 'interrupted' }, NO_TOKENS);
    await expect(unanswered).resolves.toEqual({ kind: 'declined' });
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items.filter((item) => item.kind === 'question')).toMatchObject([
      { id: 'q1', decision: 'cancelled' },
      { id: 'q2', decision: 'cancelled' },
    ]);
  });

  it('persists the model and permission mode and applies them live', async () => {
    const { manager, provider, conversationId, conversation } = await setup();
    await manager.setModel(conversationId, 'sonnet');
    expect(conversation()?.model).toBe('sonnet');
    await manager.prompt(conversationId, textPrompt('hi'));
    expect(provider.last.options.model).toBe('sonnet');
    await manager.setPermissionMode(conversationId, 'acceptEdits');
    await manager.setModel(conversationId, null);
    expect(conversation()?.permissionMode).toBe('acceptEdits');
    expect(provider.last.calls).toEqual(['mode:acceptEdits', 'model:null']);
  });

  it('resumes the persisted session after the previous one closed', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    provider.last.listener.started({ sessionId: 'session-1', model: null });
    await Promise.resolve();
    provider.last.listener.closed('process exited');
    expect(manager.statuses().get(conversationId)?.activity).toBe('idle');
    await manager.prompt(conversationId, textPrompt('again'));
    expect(provider.sessions).toHaveLength(2);
    expect(provider.last.options.resume).toBe('session-1');
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items).toContainEqual({
      kind: 'notice',
      id: expect.any(String),
      level: 'error',
      text: 'The agent stopped: process exited',
    });
  });

  it('ignores events from a session that was replaced', async () => {
    const { manager, provider, conversationId, workspace } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    const first = provider.last;
    const tab = workspace.state.projects[0]?.tabs[0];
    if (tab === undefined) {
      throw new Error('missing tab');
    }
    await workspace.execute('tab.close', { tabId: tab.id });
    expect(first.closed).toBe(true);
    await manager.prompt(conversationId, textPrompt('again'));
    expect(provider.sessions).toHaveLength(2);
    first.listener.closed(null);
    first.listener.update({ type: 'item', item: { kind: 'assistant', id: 'stale', parentToolUseId: null, text: 'x' } });
    const { items, status } = await manager.attach(conversationId, new RecordingClient());
    expect(items.some((item) => item.id === 'stale')).toBe(false);
    expect(status.activity).toBe('starting');
  });

  it('closes the session of a conversation no longer shown once its turn ends', async () => {
    const { manager, provider, conversationId, workspace } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    const tab = workspace.state.projects[0]?.tabs[0];
    if (tab === undefined) {
      throw new Error('missing tab');
    }
    await workspace.execute('tab.close', { tabId: tab.id });
    expect(provider.last.closed).toBe(false);
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(provider.last.closed).toBe(true);
    provider.last.listener.closed(null);
    expect(manager.statuses().get(conversationId)).toEqual({
      activity: 'idle',
      attention: true,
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
    manager.markSeen(conversationId);
    expect(manager.statuses().has(conversationId)).toBe(false);
  });

  it('waits on background tasks after its turn: no attention, and its session stays open while hidden', async () => {
    const { manager, provider, conversationId, workspace } = await setup();
    const statuses: (string | null)[] = [];
    manager.subscribeStatus((id, status) => {
      if (id === conversationId) {
        statuses.push(status === null ? null : `${status.activity}:${status.attention}:${status.background.length}`);
      }
    });
    await manager.prompt(conversationId, textPrompt('build it'));
    const session = provider.last;
    const build = { id: 'b1', kind: 'command' as const, label: 'npm run build', toolUseId: 'tool-1' };
    session.listener.backgroundTasks([build]);
    const tab = workspace.state.projects[0]?.tabs[0];
    if (tab === undefined) {
      throw new Error('missing tab');
    }
    await workspace.execute('tab.close', { tabId: tab.id });
    session.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(session.closed).toBe(false);
    expect(manager.statuses().get(conversationId)).toMatchObject({
      activity: 'idle',
      attention: false,
      background: [build],
    });

    session.listener.update({
      type: 'item',
      item: { kind: 'task', id: 'k1', toolUseId: 'tool-1', status: 'completed', summary: 'built', at: 9_000 },
    });
    session.listener.backgroundTasks([]);
    session.listener.turnStarted();
    expect(manager.statuses().get(conversationId)?.activity).toBe('running');
    session.listener.update({
      type: 'item',
      item: { kind: 'assistant', id: 'a2', parentToolUseId: null, text: 'Built.' },
    });
    session.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(session.closed).toBe(true);
    expect(manager.statuses().get(conversationId)).toMatchObject({ activity: 'idle', attention: true, background: [] });
    expect(statuses).toEqual([
      'starting:false:0',
      'starting:false:1',
      'idle:false:1',
      'idle:false:0',
      'running:false:0',
      'idle:true:0',
    ]);
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items.at(-1)).toMatchObject({ kind: 'turn', id: 'turn:k1', startedAt: 9_000 });
  });

  it('forgets the background tasks of a session that closed', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('build it'));
    provider.last.listener.backgroundTasks([{ id: 'b1', kind: 'agent', label: 'Mockups', toolUseId: null }]);
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    provider.last.listener.closed('process exited');
    expect(manager.statuses().get(conversationId)).toMatchObject({ activity: 'idle', background: [] });
  });

  it('reopens the session in the new directory once a moved conversation is idle', async () => {
    const { manager, provider, workspace, conversationId, conversation } = await setup();
    const { projectId: otherId } = await workspace.execute('project.add', { rootPath: '/work/other' });
    await manager.prompt(conversationId, textPrompt('hi'));
    const first = provider.last;
    first.listener.started({ sessionId: 'session-1', model: null });
    await workspace.execute('conversation.move', { conversationId, projectId: otherId });
    expect(conversation()?.cwd).toBe('/work/other');
    expect(first.closed).toBe(false);
    first.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(first.closed).toBe(true);
    first.listener.closed(null);
    await manager.prompt(conversationId, textPrompt('again'));
    expect(provider.last.options).toMatchObject({ cwd: '/work/other', resume: 'session-1' });
  });

  it('closes the idle session of a conversation moved between turns', async () => {
    const { manager, provider, workspace, conversationId } = await setup();
    const { projectId: otherId } = await workspace.execute('project.add', { rootPath: '/work/other' });
    await manager.prompt(conversationId, textPrompt('hi'));
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(provider.last.closed).toBe(false);
    await workspace.execute('conversation.move', { conversationId, projectId: otherId });
    expect(provider.last.closed).toBe(true);
  });

  it('lists the Claude sessions of each project that are not conversations yet, newest first', async () => {
    const { manager, provider, workspace, projectId, conversation } = await setup();
    const { projectId: otherId } = await workspace.execute('project.add', { rootPath: '/work/other' });
    const current = conversation();
    if (current === undefined) {
      throw new Error('missing conversation');
    }
    await workspace.update(() => [
      { type: 'conversation.updated', conversation: { ...current, providerSessionId: 'known' } },
    ]);
    provider.listSessions = async (directory) =>
      directory === '/work/app'
        ? [
            { sessionId: 'known', title: 'Already here', lastActiveAt: 50 },
            { sessionId: 's1', title: 'Fix the build', lastActiveAt: 10 },
          ]
        : directory === '/work/other'
          ? [{ sessionId: 's2', title: 'Write docs', lastActiveAt: 20 }]
          : [];
    expect(await manager.listExternal()).toEqual([
      { projectId: otherId, sessionId: 's2', title: 'Write docs', lastActiveAt: 20, worktree: null },
      { projectId, sessionId: 's1', title: 'Fix the build', lastActiveAt: 10, worktree: null },
    ]);
  });

  it('lists the sessions its conversations left with a fresh context under their project, and imports them', async () => {
    const { manager, provider, workspace, projectId, conversation } = await setup();
    const current = conversation();
    if (current === undefined) {
      throw new Error('missing conversation');
    }
    await workspace.update(() => [
      {
        type: 'conversation.updated',
        conversation: { ...current, providerSessionId: 'now', clearedSessionIds: ['before', 'listed', 'lost'] },
      },
    ]);
    const asked: string[] = [];
    provider.sessionInfo = async (sessionId, directory) => {
      asked.push(`${sessionId} ${directory}`);
      return sessionId === 'before' ? { sessionId, title: 'Before the clear', lastActiveAt: 30 } : null;
    };
    provider.listSessions = async (directory) =>
      directory === '/work/app' ? [{ sessionId: 'listed', title: 'Outside mipa', lastActiveAt: 10 }] : [];
    expect(await manager.listExternal()).toEqual([
      { projectId, sessionId: 'before', title: 'Before the clear', lastActiveAt: 30, worktree: null },
      { projectId, sessionId: 'listed', title: 'Outside mipa', lastActiveAt: 10, worktree: null },
    ]);
    expect(asked).toEqual(['before /work/app', 'lost /work/app']);
    const { conversationId } = await manager.importSession(projectId, 'before');
    expect(workspace.state.conversations.find((candidate) => candidate.id === conversationId)).toMatchObject({
      projectId,
      providerSessionId: 'before',
      summary: 'Before the clear',
    });
    expect((await manager.listExternal()).map((session) => session.sessionId)).toEqual(['listed']);
  });

  it('lists the Claude sessions of the deleted worktrees of a project under that project', async () => {
    const { manager, provider, workspace, projectId } = await setup({
      worktreesFolder: async (id) => (id === projectId ? '/trees/app' : null),
    });
    const worktreeId = ProjectIdSchema.parse('wt-live');
    const tab = newTab({ newId: () => 'wt-node' }, null);
    await workspace.update(() => [
      {
        type: 'project.worktreeAdded',
        project: {
          id: worktreeId,
          name: 'Krill',
          rootPath: '/trees/app/krill',
          tabs: [tab],
          activeTabId: tab.id,
          baseRef: null,
          worktree: { parentId: projectId, note: '', preserveBranch: false, createdAt: 1 },
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: DEFAULT_TODO_SETTINGS,
        },
      },
    ]);
    const folders: string[] = [];
    provider.listSessionsIn = async (folder) => {
      folders.push(folder);
      return [
        { sessionId: 'gone', title: 'Old work', lastActiveAt: 30, directory: '/trees/app/capelin' },
        { sessionId: 'live', title: 'Current work', lastActiveAt: 40, directory: '/trees/app/krill' },
      ];
    };
    provider.listSessions = async (directory) =>
      directory === '/trees/app/krill' ? [{ sessionId: 'live', title: 'Current work', lastActiveAt: 40 }] : [];
    expect(await manager.listExternal()).toEqual([
      { projectId: worktreeId, sessionId: 'live', title: 'Current work', lastActiveAt: 40, worktree: null },
      { projectId, sessionId: 'gone', title: 'Old work', lastActiveAt: 30, worktree: 'capelin' },
    ]);
    expect(folders).toEqual(['/trees/app']);
    const { conversationId } = await manager.importSession(projectId, 'gone');
    expect(workspace.state.conversations.find((candidate) => candidate.id === conversationId)).toMatchObject({
      projectId,
      cwd: '/work/app',
      providerSessionId: 'gone',
    });
  });

  it('imports a Claude session as a conversation and shows it, once', async () => {
    const { manager, provider, workspace, projectId } = await setup();
    provider.listSessions = async () => [{ sessionId: 's1', title: 'Fix the build\nnow', lastActiveAt: 10 }];
    const { conversationId, paneId } = await manager.importSession(projectId, 's1');
    expect(workspace.state.conversations.find((candidate) => candidate.id === conversationId)).toEqual({
      id: conversationId,
      projectId,
      name: null,
      summary: 'Fix the build',
      cwd: '/work/app',
      providerSessionId: 's1',
      forkAt: null,
      model: null,
      effort: null,
      permissionMode: 'default',
      lastActiveAt: 10,
      coordinatorId: null,
      remoteControlSessionId: null,
      clearedSessionIds: [],
    });
    const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
    const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
    expect(tab?.root).toEqual({ kind: 'pane', id: paneId, content: { kind: 'conversation', conversationId } });
    expect(await manager.importSession(projectId, 's1')).toEqual({ conversationId, paneId });
    expect(workspace.state.conversations).toHaveLength(2);
    await expectNotFound(manager.importSession(projectId, 'ghost'));
    await expectNotFound(manager.importSession('ghost' as ProjectId, 's1'));
  });

  it('drops the runtime of a removed conversation', async () => {
    const { manager, provider, conversationId, workspace, projectId, statuses } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    const answer = provider.last.listener.permission(permissionRequest('r1'), new AbortController().signal);
    await workspace.execute('project.remove', { projectId });
    expect(provider.last.closed).toBe(true);
    await expect(answer).resolves.toBe('deny');
    provider.last.listener.closed(null);
    expect(manager.statuses().has(conversationId)).toBe(false);
    expect(statuses.at(-1)).toEqual([conversationId, null]);
    await expectNotFound(manager.attach(conversationId, new RecordingClient()));
  });

  it('rejects unknown conversations', async () => {
    const { manager } = await setup();
    const unknown = 'nope' as ConversationId;
    await expectNotFound(manager.attach(unknown, new RecordingClient()));
    await expectNotFound(manager.prompt(unknown, textPrompt('hi')));
    await expectNotFound(manager.setModel(unknown, null));
    expect(() => manager.answerPermission(unknown, 'r1', 'allow')).toThrow(CommandError);
  });

  it('closes every session on dispose', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    manager.dispose();
    expect(provider.last.closed).toBe(true);
  });
});

describe('ConversationManager rewind', () => {
  const twoTurns = async () => {
    const context = await setup();
    const { manager, provider, conversationId } = context;
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    await manager.prompt(conversationId, textPrompt('fix the build'));
    provider.last.listener.started({ sessionId: 'session-1', model: null });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    await manager.prompt(conversationId, textPrompt('now the tests'));
    provider.last.listener.update({
      type: 'item',
      item: { kind: 'assistant', id: 'a2', parentToolUseId: null, text: 'Done' },
    });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    await Promise.resolve();
    const [first = '', second = ''] = provider.last.messageIds;
    return { ...context, client, first, second };
  };

  const expectCode = async (promise: Promise<unknown>, code: string): Promise<void> => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe(code);
  };

  it('forks the session before a later message, drops what followed and gives the message back', async () => {
    const { manager, provider, conversationId, conversation, client, second } = await twoTurns();
    const forkPoints: [string, string, string][] = [];
    provider.forkPoint = async (sessionId, directory, messageId) => {
      forkPoints.push([sessionId, directory, messageId]);
      return 'kept-entry';
    };
    const live = provider.last;
    expect(await manager.rewind(conversationId, second, { conversation: true, files: false })).toEqual({
      text: 'now the tests',
    });
    expect(forkPoints).toEqual([['session-1', '/work/app', second]]);
    expect(live.closed).toBe(true);
    expect(live.calls).toEqual([]);
    expect(conversation()).toMatchObject({
      providerSessionId: 'session-1',
      forkAt: 'kept-entry',
      summary: 'fix the build',
    });
    const reset = client.updates.at(-1);
    expect(reset?.type).toBe('reset');
    expect(reset?.type === 'reset' ? reset.items.map((item) => item.kind) : null).toEqual(['user', 'turn']);

    live.listener.closed(null);
    await manager.prompt(conversationId, textPrompt('the lint instead'));
    expect(provider.last).not.toBe(live);
    expect(provider.last.options).toMatchObject({ resume: 'session-1', forkAt: 'kept-entry' });
    provider.last.listener.started({ sessionId: 'session-2', model: null });
    await Promise.resolve();
    expect(conversation()).toMatchObject({ providerSessionId: 'session-2', forkAt: null });
  });

  it('starts over without a session when rewinding to the first message', async () => {
    const { manager, provider, conversationId, conversation, first } = await twoTurns();
    provider.forkPoint = async () => {
      throw new Error('not needed');
    };
    expect(await manager.rewind(conversationId, first, { conversation: true, files: false })).toEqual({
      text: 'fix the build',
    });
    expect(conversation()).toMatchObject({ providerSessionId: null, forkAt: null, summary: null });
    const { items } = await manager.attach(conversationId, new RecordingClient());
    expect(items).toEqual([]);
  });

  it('restores the files alone through the live session and says so', async () => {
    const { manager, provider, conversationId, conversation, client, first } = await twoTurns();
    const before = client.updates.length;
    expect(await manager.rewind(conversationId, first, { conversation: false, files: true })).toEqual({ text: null });
    expect(provider.last.calls).toEqual([`rewind:${first}`]);
    expect(provider.last.closed).toBe(false);
    expect(conversation()).toMatchObject({ providerSessionId: 'session-1', forkAt: null });
    expect(client.updates.slice(before)).toEqual([
      {
        type: 'item',
        item: {
          kind: 'notice',
          id: expect.any(String),
          level: 'info',
          text: 'Restored the files to how they were before that message.',
        },
      },
    ]);
  });

  it('opens a short-lived session to reach the checkpoints when none is running', async () => {
    const { manager, provider, conversationId, first } = await twoTurns();
    provider.last.listener.closed(null);
    const sessions = provider.sessions.length;
    expect(await manager.rewindPreview(conversationId, first)).toEqual({
      available: true,
      filesChanged: ['/work/app/a.txt'],
      insertions: 1,
      deletions: 2,
    });
    expect(provider.sessions).toHaveLength(sessions + 1);
    expect(provider.last.options).toMatchObject({ resume: 'session-1', forkAt: null, tools: [] });
    expect(provider.last.calls).toEqual([`preview:${first}`]);
    expect(provider.last.prompts).toEqual([]);
    expect(provider.last.closed).toBe(true);
    expect(manager.statuses().get(conversationId)?.activity).toBe('idle');
  });

  it('reports files it cannot restore and leaves the conversation as it was', async () => {
    const { manager, provider, conversationId, conversation, second } = await twoTurns();
    provider.fileRewind = {
      canRewind: false,
      error: 'No file checkpoint found for this message.',
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    };
    expect(await manager.rewindPreview(conversationId, second)).toEqual({
      available: false,
      reason: 'No file checkpoint found for this message.',
    });
    await expectCode(manager.rewind(conversationId, second, { conversation: true, files: true }), 'conflict');
    expect(conversation()).toMatchObject({ forkAt: null });
    expect((await manager.attach(conversationId, new RecordingClient())).items).toHaveLength(5);
  });

  it('has no files to restore before the conversation has a session', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.prompt(conversationId, textPrompt('hi'));
    const messageId = provider.last.messageIds[0] ?? '';
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    expect(await manager.rewindPreview(conversationId, messageId)).toEqual({
      available: false,
      reason: 'This conversation has no saved session yet.',
    });
  });

  it('says since when the conversation is being compacted, until it ends or the session closes', async () => {
    const { manager, provider, conversationId, statuses, tick } = await setup();
    await manager.prompt(conversationId, textPrompt('/compact'));
    const since = () => statuses.at(-1)?.[1]?.compactingSince;
    tick(500);
    provider.last.listener.compacting(true);
    expect(since()).toBe(1500);
    tick(500);
    provider.last.listener.compacting(false);
    expect(since()).toBeNull();
    provider.last.listener.compacting(true);
    expect(since()).toBe(2000);
    provider.last.listener.closed('gone');
    expect(since()).toBeNull();
  });

  it('refuses to rewind to a message from before a compaction', async () => {
    const { manager, provider, conversationId } = await setup();
    await manager.attach(conversationId, new RecordingClient());
    await manager.prompt(conversationId, textPrompt('fix the build'));
    provider.last.listener.started({ sessionId: 'session-1', model: null });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    provider.last.listener.update({ type: 'item', item: { kind: 'compaction', id: 'c1' } });
    await manager.prompt(conversationId, textPrompt('now the tests'));
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    await Promise.resolve();
    const [first = '', second = ''] = provider.last.messageIds;
    provider.forkPoint = async () => 'kept-entry';
    await expectCode(manager.rewindPreview(conversationId, first), 'conflict');
    await expectCode(manager.rewind(conversationId, first, { conversation: true, files: false }), 'conflict');
    expect(provider.last.calls).toEqual([]);
    expect(await manager.rewind(conversationId, second, { conversation: true, files: false })).toEqual({
      text: 'now the tests',
    });
  });

  it('refuses to rewind while the agent works, or to a message that is not a prompt', async () => {
    const { manager, provider, conversationId, second } = await twoTurns();
    await expectCode(manager.rewind(conversationId, 'a2', { conversation: true, files: false }), 'not_found');
    await expectCode(manager.rewind(conversationId, 'ghost', { conversation: true, files: false }), 'not_found');
    await manager.prompt(conversationId, textPrompt('one more'));
    await expectCode(manager.rewind(conversationId, second, { conversation: true, files: false }), 'conflict');
    expect(provider.last.calls).toEqual([]);
  });

  it('loads a rewound conversation up to the kept message until the fork happens', async () => {
    const { manager, provider, workspace, conversationId, conversation } = await setup();
    const current = conversation();
    if (current === undefined) {
      throw new Error('missing conversation');
    }
    await workspace.update(() => [
      { type: 'conversation.updated', conversation: { ...current, providerSessionId: 'session-1', forkAt: 'kept' } },
    ]);
    const loads: [string, string, string | null][] = [];
    provider.history = async (sessionId, directory, upTo) => {
      loads.push([sessionId, directory, upTo]);
      return { items: [], images: new Map() };
    };
    await manager.attach(conversationId, new RecordingClient());
    expect(loads).toEqual([['session-1', '/work/app', 'kept']]);
  });
});

describe('ConversationManager sessions opened ahead', () => {
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it('opens a session for the conversation in view, which the first prompt then uses', async () => {
    const { manager, provider, workspace, projectId, conversationId, statuses } = await setup();
    expect(provider.sessions).toHaveLength(0);
    await workspace.execute('project.activate', { projectId });
    await settled();
    expect(provider.sessions).toHaveLength(1);
    expect(provider.last.options).toMatchObject({ cwd: '/work/app', resume: null });
    expect(statuses.filter(([id]) => id === conversationId).map(([, status]) => status?.activity)).toEqual([]);
    await manager.prompt(conversationId, textPrompt('hi'));
    expect(provider.sessions).toHaveLength(1);
    expect(provider.last.prompts).toEqual([textPrompt('hi')]);
    expect(manager.statuses().get(conversationId)?.activity).toBe('running');
  });

  it('drops a session opened ahead that fails without a notice, and reports the failure of a prompted one', async () => {
    const { manager, provider, workspace, projectId, conversationId } = await setup();
    const client = new RecordingClient();
    await manager.attach(conversationId, client);
    await workspace.execute('project.activate', { projectId });
    await settled();
    provider.last.listener.closed('the claude CLI was not found on PATH');
    await settled();
    expect(provider.sessions).toHaveLength(1);
    expect(client.updates).toEqual([]);
    await manager.prompt(conversationId, textPrompt('hi'));
    expect(provider.sessions).toHaveLength(2);
    provider.last.listener.closed('the claude CLI was not found on PATH');
    expect(client.updates.at(-1)).toMatchObject({
      type: 'item',
      item: { kind: 'notice', level: 'error', text: 'The agent stopped: the claude CLI was not found on PATH' },
    });
  });

  it('opens a new session after a rewind closes the one in view, and none for a conversation out of view', async () => {
    const { manager, provider, workspace, projectId, otherProjectId, conversationId } = await setup();
    await workspace.execute('project.activate', { projectId });
    await settled();
    await manager.prompt(conversationId, textPrompt('first'));
    provider.last.listener.started({ sessionId: 'session-1', model: null });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    await manager.prompt(conversationId, textPrompt('second'));
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    const second = provider.last.messageIds[1] ?? '';
    provider.forkPoint = async () => 'kept';
    await manager.rewind(conversationId, second, { conversation: true, files: false });
    const rewound = provider.last;
    expect(rewound.closed).toBe(true);
    rewound.listener.closed(null);
    await settled();
    expect(provider.sessions).toHaveLength(2);
    expect(provider.last.options).toMatchObject({ resume: 'session-1', forkAt: 'kept' });
    await workspace.execute('project.activate', { projectId: otherProjectId });
    provider.last.listener.closed('crashed');
    await settled();
    expect(provider.sessions).toHaveLength(2);
  });
});

describe('ConversationManager fork', () => {
  const answered = async () => {
    const context = await setup();
    const { manager, provider, conversationId } = context;
    await manager.prompt(conversationId, textPrompt('fix the build'));
    provider.last.listener.started({ sessionId: 'session-1', model: null });
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    await Promise.resolve();
    return context;
  };

  const errorOf = async (promise: Promise<unknown>): Promise<CommandError> => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(CommandError);
    return error as CommandError;
  };

  it('refuses a chat that has no response yet', async () => {
    const { manager, conversationId } = await setup();
    expect((await errorOf(manager.fork(conversationId, 'tab', null))).message).toBe('There’s no response to fork yet.');
  });

  it('forks from the latest response into a new tab right after the chat', async () => {
    const { workspace, manager, provider, projectId, conversationId } = await answered();
    provider.latestForkPoint = async () => 'last-answer';
    const { conversationId: forked } = await manager.fork(conversationId, 'tab', null);
    const conversation = workspace.state.conversations.find((candidate) => candidate.id === forked);
    expect(conversation).toMatchObject({
      name: 'Fork · fix the build',
      providerSessionId: 'session-1',
      forkAt: 'last-answer',
      projectId,
    });
    const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
    const tab = project?.tabs[1];
    expect(project?.activeTabId).toBe(tab?.id);
    expect(tab?.root).toMatchObject({ kind: 'pane', content: { kind: 'conversation', conversationId: forked } });
  });

  it('opens a side chat to the right and asks its question in the fork', async () => {
    const { workspace, manager, provider, projectId, conversationId } = await answered();
    provider.latestForkPoint = async () => 'last-answer';
    const { conversationId: forked } = await manager.fork(conversationId, 'right', 'why does it fail?');
    const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
    const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
    expect(tab?.root).toMatchObject({ kind: 'split', direction: 'row' });
    expect(provider.last.options).toMatchObject({ resume: 'session-1', forkAt: 'last-answer' });
    expect(provider.last.prompts.map((prompt) => prompt.text)).toEqual(['why does it fail?']);
    expect(workspace.state.conversations.find((candidate) => candidate.id === forked)?.name).toBe(
      'Fork · fix the build',
    );
  });

  it('forks from the previous response while the agent replies, and refuses when there is none', async () => {
    const { manager, provider, conversationId } = await answered();
    await manager.prompt(conversationId, textPrompt('now the tests'));
    const points: string[] = [];
    provider.forkPoint = async (_sessionId, _directory, messageId) => {
      points.push(messageId);
      return 'before-the-reply';
    };
    const { conversationId: forked } = await manager.fork(conversationId, 'tab', null);
    expect(points).toEqual([provider.last.messageIds.at(-1)]);
    expect(forked).toBeDefined();
    provider.forkPoint = async () => null;
    expect((await errorOf(manager.fork(conversationId, 'tab', null))).message).toBe(
      'Can’t fork while Claude is replying. Run /fork again when it finishes.',
    );
  });

  it('lists, toggles, reconnects and signs in to the MCP servers of the live session only', async () => {
    const { manager, provider, conversationId } = await setup();
    expect(await manager.mcpServers(conversationId)).toBeNull();
    expect((await errorOf(manager.mcpToggle(conversationId, 'docs', false))).message).toBe(
      'Connect when you send your next message',
    );
    expect((await errorOf(manager.mcpSignIn(conversationId, 'docs'))).message).toBe(
      'Connect when you send your next message',
    );
    await manager.prompt(conversationId, textPrompt('hello'));
    provider.mcp = [{ name: 'docs', state: 'connected', error: null, toolCount: 3, source: 'user' }];
    expect(await manager.mcpServers(conversationId)).toEqual(provider.mcp);
    await manager.mcpToggle(conversationId, 'docs', false);
    await manager.mcpReconnect(conversationId, 'docs');
    expect(await manager.mcpSignIn(conversationId, 'docs')).toBe('https://auth.example.com/authorize');
    expect(provider.last.calls).toEqual(['mcp:docs:off', 'mcp:docs:reconnect', 'mcp:docs:signIn']);
  });
});
