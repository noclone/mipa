import {
  type Conversation,
  type ConversationId,
  ConversationId as ConversationIdSchema,
  type ConversationStatus,
  type PermissionAnswer,
  ProjectId,
  type QuestionAnswer,
  type RemoteControlStatus,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import type { Prompt } from '../conversations/provider';
import {
  type BridgeActivity,
  type BridgeCallbacks,
  type BridgeClient,
  type BridgeLink,
  BridgeLoginError,
  type BridgePermissionRequest,
  BridgeRejectedError,
  BridgeUnavailableError,
  type NewBridgeSession,
} from './bridge-client';
import type { PhoneFileDownload, PhoneFiles } from './phone-files';
import {
  DEFAULT_TITLE,
  permissionAnswer,
  questionAnswer,
  RemoteControl,
  type RemoteConversations,
  remotePrompt,
  retryDelay,
  withPhoneImages,
} from './remote-control';
import type { SequenceStore } from './sequence-store';

const CONVERSATION = ConversationIdSchema.parse('conversation-1');
const SESSION = 'cse_1';
const UUID = '0dddf877-63c9-49d2-9c2a-89624faa0a74';

class FakeLink implements BridgeLink {
  readonly written: unknown[] = [];
  readonly asked: BridgePermissionRequest[] = [];
  readonly cancelled: string[] = [];
  readonly activities: BridgeActivity[] = [];
  turns = 0;
  closed = false;
  sequence = 0;

  constructor(readonly callbacks: BridgeCallbacks) {}

  write(message: unknown): void {
    this.written.push(message);
  }
  turnEnded(): void {
    this.turns += 1;
  }
  askPermission(request: BridgePermissionRequest): void {
    this.asked.push(request);
  }
  cancelPermission(requestId: string): void {
    this.cancelled.push(requestId);
  }
  reportActivity(activity: BridgeActivity): void {
    this.activities.push(activity);
  }
  sequenceNum(): number {
    return this.sequence;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

class FakeClient implements BridgeClient {
  readonly created: NewBridgeSession[] = [];
  readonly attaches: { sessionId: string; sequenceNum: number | null }[] = [];
  readonly links: FakeLink[] = [];
  failures: Error[] = [];

  async create(session: NewBridgeSession): Promise<string> {
    this.created.push(session);
    return SESSION;
  }

  async attach(sessionId: string, sequenceNum: number | null, callbacks: BridgeCallbacks): Promise<BridgeLink> {
    this.attaches.push({ sessionId, sequenceNum });
    const failure = this.failures.shift();
    if (failure !== undefined) {
      throw failure;
    }
    const link = new FakeLink(callbacks);
    this.links.push(link);
    return link;
  }

  get last(): FakeLink {
    const link = this.links.at(-1);
    if (link === undefined) {
      throw new Error('no link');
    }
    return link;
  }
}

class MemorySequences implements SequenceStore {
  readonly values = new Map<string, number>();
  get(conversationId: string): number | null {
    return this.values.get(conversationId) ?? null;
  }
  set(conversationId: string, sequenceNum: number): void {
    this.values.set(conversationId, sequenceNum);
  }
  forget(conversationId: string): void {
    this.values.delete(conversationId);
  }
  async flush(): Promise<void> {}
}

class FakeConversations implements RemoteConversations {
  readonly prompts: { prompt: Prompt; messageId: string }[] = [];
  readonly permissions: [string, PermissionAnswer][] = [];
  readonly questions: [string, QuestionAnswer][] = [];
  readonly calls: string[] = [];
  readonly states: (RemoteControlStatus | null)[] = [];
  statusListener: ((conversationId: ConversationId, status: ConversationStatus | null) => void) | null = null;
  refuseAnswers = false;

  async promptFromRemote(_conversationId: ConversationId, prompt: Prompt, messageId: string): Promise<void> {
    this.prompts.push({ prompt, messageId });
  }
  async interrupt(): Promise<void> {
    this.calls.push('interrupt');
  }
  answerPermission(_conversationId: ConversationId, requestId: string, answer: PermissionAnswer): void {
    if (this.refuseAnswers) {
      throw new Error('already answered');
    }
    this.permissions.push([requestId, answer]);
  }
  answerQuestion(_conversationId: ConversationId, requestId: string, answer: QuestionAnswer): void {
    this.questions.push([requestId, answer]);
  }
  async setModel(_conversationId: ConversationId, model: string | null): Promise<void> {
    this.calls.push(`model:${model}`);
  }
  async setPermissionMode(_conversationId: ConversationId, mode: string): Promise<void> {
    this.calls.push(`mode:${mode}`);
  }
  async rename(_conversationId: ConversationId, name: string): Promise<void> {
    this.calls.push(`rename:${name}`);
  }
  remoteControlChanged(_conversationId: ConversationId, status: RemoteControlStatus | null): void {
    this.states.push(status);
  }
  subscribeStatus(listener: (conversationId: ConversationId, status: ConversationStatus | null) => void): () => void {
    this.statusListener = listener;
    return () => {
      this.statusListener = null;
    };
  }
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

class FakePhoneFiles implements PhoneFiles {
  readonly files = new Map<string, Buffer>();
  readonly requested: string[] = [];
  readonly #held = new Map<string, Promise<void>>();

  hold(fileUuid: string): () => void {
    let release = (): void => {};
    this.#held.set(
      fileUuid,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return release;
  }

  async download(fileUuid: string): Promise<PhoneFileDownload> {
    this.requested.push(fileUuid);
    await this.#held.get(fileUuid);
    const bytes = this.files.get(fileUuid);
    return bytes === undefined ? { kind: 'failed', reason: 'status 404' } : { kind: 'downloaded', bytes };
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const setup = (options: { transcript?: readonly unknown[] } = {}) => {
  const client = new FakeClient();
  const files = new FakePhoneFiles();
  const sequences = new MemorySequences();
  const conversations = new FakeConversations();
  const scheduled: { delay: number; run: () => void; cancelled: boolean }[] = [];
  let loginChanged: (() => void) | null = null;
  const logs: string[] = [];
  const transcripts: string[] = [];
  const remote = new RemoteControl({
    client,
    sequences,
    files,
    conversations: () => conversations,
    transcript: async ({ sessionId, directory }) => {
      transcripts.push(`${sessionId} in ${directory}`);
      return options.transcript ?? [];
    },
    watchLogin: (changed) => {
      loginChanged = changed;
      return () => {
        loginChanged = null;
      };
    },
    log: (message) => logs.push(message),
    schedule: (delay, run) => {
      const entry = { delay, run, cancelled: false };
      scheduled.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  });
  return {
    client,
    files,
    sequences,
    conversations,
    scheduled,
    logs,
    transcripts,
    remote,
    loginChanged: () => loginChanged?.(),
  };
};

const status = (activity: ConversationStatus['activity']): ConversationStatus => ({
  activity,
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

const permission = (requestId: string, toolName = 'Write'): BridgePermissionRequest => ({
  requestId,
  toolUseId: `tool-${requestId}`,
  toolName,
  input: { file_path: '/work/notes.txt' },
  suggestions: null,
  title: null,
  displayName: null,
  description: null,
});

describe('remotePrompt', () => {
  it('reads the text of a message typed on the phone', () => {
    expect(remotePrompt({ type: 'user', message: { role: 'user', content: 'hello' } })).toEqual({
      text: 'hello',
      attachments: [],
    });
  });

  it('keeps the photos the phone uploaded so the CLI can fetch them', () => {
    const attachments = [{ file_uuid: 'file-1' }];
    expect(
      remotePrompt({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'describe this' }] },
        file_attachments: attachments,
      }),
    ).toEqual({ text: 'describe this', attachments: [], remoteAttachments: attachments });
  });

  it('turns inline images into attachments', () => {
    const prompt = remotePrompt({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }],
      },
    });
    expect(prompt?.attachments).toEqual([
      { kind: 'image', name: 'phone-image-1', mediaType: 'image/png', data: 'aGVsbG8=' },
    ]);
  });

  it('ignores messages that are not prompts', () => {
    expect(remotePrompt({ type: 'assistant', message: { content: 'hi' } })).toBeNull();
    expect(remotePrompt({ type: 'user', message: { role: 'user', content: '   ' } })).toBeNull();
  });
});

describe('withPhoneImages', () => {
  const photo = (fileUuid: string, extra: Record<string, unknown> = {}) => ({
    file_uuid: fileUuid,
    file_name: `${fileUuid}.jpg`,
    ...extra,
  });

  it('downloads the phone photos and attaches them as images', async () => {
    const files = new FakePhoneFiles();
    files.files.set('f1', JPEG);
    files.files.set('f2', PNG);
    const prompt = await withPhoneImages(
      { text: 'look', attachments: [], remoteAttachments: [photo('f1'), photo('f2', { file_name: '' })] },
      files,
      () => {},
    );
    expect(prompt).toEqual({
      text: 'look',
      attachments: [
        { kind: 'image', name: 'f1.jpg', mediaType: 'image/jpeg', data: JPEG.toString('base64') },
        { kind: 'image', name: 'Phone photo', mediaType: 'image/png', data: PNG.toString('base64') },
      ],
    });
  });

  it('leaves to the agent the files it cannot download, that are not images or that are malformed', async () => {
    const files = new FakePhoneFiles();
    files.files.set('text', Buffer.from('plain text'));
    files.files.set('doc', JPEG);
    const logs: string[] = [];
    const remoteAttachments = [photo('missing'), photo('text'), photo('doc', { is_image: false }), { name: 'x' }];
    const prompt = await withPhoneImages({ text: '', attachments: [], remoteAttachments }, files, (message) =>
      logs.push(message),
    );
    expect(prompt).toEqual({ text: '', attachments: [], remoteAttachments });
    expect(files.requested).toEqual(['missing', 'text']);
    expect(logs).toEqual(['remote control: kept phone file missing for the agent: status 404']);
  });

  it('leaves to the agent the photos that would exceed the size of a prompt', async () => {
    const files = new FakePhoneFiles();
    files.files.set('f1', JPEG);
    const inline = {
      kind: 'image' as const,
      name: 'big',
      mediaType: 'image/png' as const,
      data: 'A'.repeat(11_999_996),
    };
    const prompt = await withPhoneImages(
      { text: '', attachments: [inline], remoteAttachments: [photo('f1')] },
      files,
      () => {},
    );
    expect(prompt).toEqual({ text: '', attachments: [inline], remoteAttachments: [photo('f1')] });
  });

  it('returns a prompt without phone files unchanged', async () => {
    const files = new FakePhoneFiles();
    const prompt = { text: 'hi', attachments: [] };
    await expect(withPhoneImages(prompt, files, () => {})).resolves.toBe(prompt);
    expect(files.requested).toEqual([]);
  });
});

describe('answers from the phone', () => {
  it('turns a verdict into a permission answer', () => {
    expect(permissionAnswer({ behavior: 'deny' })).toBe('deny');
    expect(permissionAnswer({ behavior: 'allow', updatedInput: null, alwaysAllow: false })).toBe('allow');
    expect(permissionAnswer({ behavior: 'allow', updatedInput: null, alwaysAllow: true })).toBe('allowAlways');
  });

  it('reads the answers to questions from the updated input', () => {
    expect(
      questionAnswer({ behavior: 'allow', updatedInput: { answers: { 'Colour?': 'Green' } }, alwaysAllow: false }),
    ).toEqual({ kind: 'answered', answers: { 'Colour?': 'Green' } });
    expect(questionAnswer({ behavior: 'allow', updatedInput: {}, alwaysAllow: false })).toEqual({ kind: 'declined' });
    expect(questionAnswer({ behavior: 'deny' })).toEqual({ kind: 'declined' });
  });

  it('waits longer between retries, up to a ceiling', () => {
    expect(retryDelay(0)).toBe(5_000);
    expect(retryDelay(1)).toBe(10_000);
    expect(retryDelay(20)).toBe(300_000);
  });
});

describe('RemoteControl', () => {
  it('creates the claude.ai session under the name of the conversation', async () => {
    const { remote, client } = setup();
    const conversation = {
      id: CONVERSATION,
      projectId: ProjectId.parse('project-1'),
      name: null,
      summary: 'Fix the build',
      cwd: '/work/app',
      providerSessionId: null,
      forkAt: null,
      model: 'sonnet',
      effort: null,
      permissionMode: 'default',
      lastActiveAt: 0,
      coordinatorId: null,
      remoteControlSessionId: null,
      clearedSessionIds: [],
    } satisfies Conversation;
    await expect(remote.create(conversation)).resolves.toBe(SESSION);
    await remote.create({ ...conversation, summary: null });
    expect(client.created).toEqual([
      { title: 'Fix the build', cwd: '/work/app', model: 'sonnet' },
      { title: DEFAULT_TITLE, cwd: '/work/app', model: 'sonnet' },
    ]);
  });

  it('attaches from the saved position, reports it online and replays the history once', async () => {
    const history = [
      {
        type: 'user',
        uuid: 'u1',
        session_id: 's',
        message: {},
        parent_tool_use_id: null,
        timestamp: 't',
        origin: {},
        parent_agent_id: null,
      },
    ];
    const { remote, client, sequences, conversations, transcripts } = setup({ transcript: history });
    sequences.set(CONVERSATION, 42);
    remote.connect(CONVERSATION, SESSION, { sessionId: 'sdk-1', directory: '/work/app' });
    await settle();
    expect(client.attaches).toEqual([{ sessionId: SESSION, sequenceNum: 42 }]);
    expect(conversations.states).toEqual([
      { state: 'connecting', error: null },
      { state: 'online', error: null },
    ]);
    expect(transcripts).toEqual(['sdk-1 in /work/app']);
    expect(client.last.written).toEqual([
      { type: 'user', uuid: 'u1', session_id: 's', message: {}, parent_tool_use_id: null },
    ]);
    expect(client.last.turns).toBe(1);
    expect(client.last.activities).toEqual(['idle']);
  });

  it('does not attach twice to a session that is already connecting or online', async () => {
    const { remote, client } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    expect(client.attaches).toHaveLength(1);
  });

  it('mirrors the session messages and ends the turn on a result', async () => {
    const { remote, client } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    const mirror = remote.mirror(CONVERSATION);
    mirror.message({ type: 'assistant', message: {} });
    mirror.message({ type: 'result', subtype: 'success' });
    expect(client.last.written).toEqual([
      { type: 'assistant', message: {} },
      { type: 'result', subtype: 'success' },
    ]);
    expect(client.last.turns).toBe(1);
  });

  it('writes the prompts typed in mipa to the phone', async () => {
    const { remote, client } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    remote.prompted(CONVERSATION, UUID, { text: 'from mipa', attachments: [] });
    expect(client.last.written).toEqual([
      {
        type: 'user',
        uuid: UUID,
        session_id: '',
        parent_tool_use_id: null,
        message: { role: 'user', content: 'from mipa' },
      },
    ]);
  });

  it('sends the phone prompts to the conversation with their id, and saves the stream position', async () => {
    const { remote, client, conversations, sequences } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    client.last.sequence = 7;
    client.last.callbacks.message({ type: 'user', uuid: UUID, message: { role: 'user', content: 'from the phone' } });
    client.last.callbacks.message({ type: 'user', uuid: 'not-a-uuid', message: { role: 'user', content: 'again' } });
    await settle();
    expect(conversations.prompts[0]).toEqual({ prompt: { text: 'from the phone', attachments: [] }, messageId: UUID });
    expect(conversations.prompts[1]?.messageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(conversations.prompts[1]?.messageId).not.toBe('not-a-uuid');
    expect(sequences.get(CONVERSATION)).toBe(7);
  });

  it('sends a phone photo as an image, keeping the prompts in the order they arrived', async () => {
    const { remote, client, conversations, files } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    files.files.set('f1', JPEG);
    const release = files.hold('f1');
    client.last.callbacks.message({
      type: 'user',
      uuid: UUID,
      message: { role: 'user', content: [] },
      file_attachments: [{ file_uuid: 'f1', file_name: 'photo.jpg', is_image: true }],
    });
    client.last.callbacks.message({ type: 'user', message: { role: 'user', content: 'and then' } });
    await settle();
    expect(conversations.prompts).toEqual([]);
    release();
    await settle();
    expect(conversations.prompts.map((entry) => entry.prompt)).toEqual([
      {
        text: '',
        attachments: [{ kind: 'image', name: 'photo.jpg', mediaType: 'image/jpeg', data: JPEG.toString('base64') }],
      },
      { text: 'and then', attachments: [] },
    ]);
    expect(conversations.prompts[0]?.messageId).toBe(UUID);
  });

  it('forwards permission requests and routes the phone answers to permissions or questions', async () => {
    const { remote, client, conversations } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    const mirror = remote.mirror(CONVERSATION);
    mirror.permission(permission('req-1'));
    mirror.permission(permission('req-2', 'AskUserQuestion'));
    expect(client.last.asked.map((request) => request.requestId)).toEqual(['req-1', 'req-2']);
    expect(
      client.last.callbacks.permissionAnswer('req-1', { behavior: 'allow', updatedInput: null, alwaysAllow: true }),
    ).toBe(true);
    expect(
      client.last.callbacks.permissionAnswer('req-2', {
        behavior: 'allow',
        updatedInput: { answers: { 'Colour?': 'Green' } },
        alwaysAllow: false,
      }),
    ).toBe(true);
    expect(conversations.permissions).toEqual([['req-1', 'allowAlways']]);
    expect(conversations.questions).toEqual([['req-2', { kind: 'answered', answers: { 'Colour?': 'Green' } }]]);
    expect(client.last.callbacks.permissionAnswer('req-1', { behavior: 'deny' })).toBe(false);
  });

  it('rejects a phone answer that mipa no longer waits for', async () => {
    const { remote, client, conversations } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    remote.mirror(CONVERSATION).permission(permission('req-1'));
    conversations.refuseAnswers = true;
    expect(client.last.callbacks.permissionAnswer('req-1', { behavior: 'deny' })).toBe(false);
  });

  it('withdraws the request from the phone once mipa settles it', async () => {
    const { remote, client } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    remote.mirror(CONVERSATION).permission(permission('req-1'));
    remote.settled(CONVERSATION, 'req-1');
    remote.settled(CONVERSATION, 'req-1');
    expect(client.last.cancelled).toEqual(['req-1']);
  });

  it('forwards interrupts, model and mode changes and renames from the phone', async () => {
    const { remote, client, conversations } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    client.last.callbacks.interrupt();
    await client.last.callbacks.setModel('opus');
    await client.last.callbacks.setPermissionMode('acceptEdits');
    client.last.callbacks.rename('New name');
    await settle();
    expect(conversations.calls).toEqual(['interrupt', 'model:opus', 'mode:acceptEdits', 'rename:New name']);
  });

  it('reports the activity of the conversation to the phone when it changes', async () => {
    const { remote, client, conversations } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    conversations.statusListener?.(CONVERSATION, status('running'));
    conversations.statusListener?.(CONVERSATION, status('running'));
    conversations.statusListener?.(CONVERSATION, status('waiting'));
    conversations.statusListener?.(CONVERSATION, null);
    expect(client.last.activities).toEqual(['idle', 'running', 'requires_action', 'idle']);
  });

  it('waits for a new login when claude.ai refuses the current one', async () => {
    const { remote, client, conversations, loginChanged } = setup();
    client.failures = [new BridgeLoginError('log in again')];
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    expect(conversations.states.at(-1)).toEqual({ state: 'needsLogin', error: 'log in again' });
    loginChanged();
    await settle();
    expect(client.attaches).toHaveLength(2);
    expect(conversations.states.at(-1)).toEqual({ state: 'online', error: null });
  });

  it('retries later with a growing delay when claude.ai cannot be reached', async () => {
    const { remote, client, conversations, scheduled } = setup();
    client.failures = [new BridgeUnavailableError('offline'), new BridgeUnavailableError('offline')];
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    expect(conversations.states.at(-1)).toEqual({ state: 'connecting', error: 'offline' });
    expect(scheduled.map((entry) => entry.delay)).toEqual([5_000]);
    scheduled[0]?.run();
    await settle();
    expect(scheduled.map((entry) => entry.delay)).toEqual([5_000, 10_000]);
    scheduled[1]?.run();
    await settle();
    expect(conversations.states.at(-1)).toEqual({ state: 'online', error: null });
  });

  it('gives up on a session claude.ai refuses', async () => {
    const { remote, client, conversations, scheduled } = setup();
    client.failures = [new BridgeRejectedError('gone')];
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    expect(conversations.states.at(-1)).toEqual({ state: 'failed', error: 'gone' });
    expect(scheduled).toEqual([]);
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    expect(client.attaches).toHaveLength(2);
  });

  it('reattaches from the saved position when the connection expires', async () => {
    const { remote, client, conversations, scheduled, sequences } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    client.last.sequence = 12;
    client.last.callbacks.lost({ kind: 'expired' });
    expect(sequences.get(CONVERSATION)).toBe(12);
    expect(conversations.states.at(-1)).toEqual({ state: 'connecting', error: 'The connection expired' });
    scheduled[0]?.run();
    await settle();
    expect(client.attaches.at(-1)).toEqual({ sessionId: SESSION, sequenceNum: 12 });
  });

  it('stops when another client takes the session over', async () => {
    const { remote, client, conversations, scheduled } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    client.last.callbacks.lost({ kind: 'replaced' });
    expect(conversations.states.at(-1)?.state).toBe('replaced');
    expect(scheduled).toEqual([]);
  });

  it('ignores the callbacks of a link it already replaced', async () => {
    const { remote, client, conversations } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    const first = client.last;
    first.callbacks.lost({ kind: 'replaced' });
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    first.callbacks.message({ type: 'user', uuid: UUID, message: { role: 'user', content: 'stale' } });
    first.callbacks.lost({ kind: 'expired' });
    await settle();
    expect(conversations.prompts).toEqual([]);
    expect(conversations.states.at(-1)).toEqual({ state: 'online', error: null });
  });

  it('closes the link, cancels retries and forgets the position on disconnect', async () => {
    const { remote, client, sequences, scheduled } = setup();
    client.failures = [new BridgeUnavailableError('offline')];
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    sequences.set(CONVERSATION, 3);
    await remote.disconnect(CONVERSATION);
    expect(scheduled[0]?.cancelled).toBe(true);
    expect(sequences.get(CONVERSATION)).toBeNull();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    await remote.disconnect(CONVERSATION);
    expect(client.last.closed).toBe(true);
  });

  it('saves the positions and closes every link on dispose', async () => {
    const { remote, client, sequences } = setup();
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    client.last.sequence = 9;
    await remote.dispose();
    expect(sequences.get(CONVERSATION)).toBe(9);
    expect(client.last.closed).toBe(true);
    remote.connect(CONVERSATION, SESSION, null);
    await settle();
    expect(client.attaches).toHaveLength(1);
  });
});
