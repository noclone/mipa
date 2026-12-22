import { type CanUseTool, type Options, type query, type SDKUserMessage, tool } from '@anthropic-ai/claude-agent-sdk';
import type {
  AgentSettings,
  BackgroundTask,
  ContextUsage,
  PermissionAnswer,
  QuestionAnswer,
  TokenUsage,
} from '@mipa/protocol';
import { describe, expect, it, vi } from 'vitest';
import { ClaudeProvider, MISSING_EXECUTABLE, mcpServerOf, missingDirectory } from './claude-provider';
import type {
  PermissionRequest,
  ProviderListener,
  ProviderUpdate,
  QuestionRequest,
  RateLimitWindow,
  TurnOutcome,
} from './provider';

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return { ...sdk, tool: vi.fn(sdk.tool) };
});

class Channel<T> {
  readonly #queue: T[] = [];
  #wake: (() => void) | null = null;
  #ended: { error: unknown } | null = null;

  push(value: T): void {
    this.#queue.push(value);
    this.#wake?.();
  }

  end(error: unknown = null): void {
    this.#ended = { error };
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    for (;;) {
      const next = this.#queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.#ended !== null) {
        if (this.#ended.error !== null) {
          throw this.#ended.error;
        }
        return;
      }
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      this.#wake = null;
    }
  }
}

interface CliState {
  model: string;
  effort: string | null;
  used: number;
}

interface FakeQuery {
  readonly options: Options;
  readonly prompts: SDKUserMessage[];
  readonly calls: string[];
  readonly output: Channel<unknown>;
  readonly cli: CliState;
}

const CLI_MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', supportsEffort: true },
  {
    value: 'opus',
    resolvedModel: 'claude-opus-5-5',
    displayName: 'Opus 5.5',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    value: 'haiku',
    resolvedModel: 'claude-haiku-5-5',
    displayName: 'Haiku 5.5',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high'],
  },
  { value: 'claude-opus-4-8', displayName: 'Opus 4.8', overflow: true, supportsEffort: true },
];

const fakeSdk = () => {
  const queries: FakeQuery[] = [];
  const fakeQuery = (({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    const output = new Channel<unknown>();
    const record: FakeQuery = {
      options,
      prompts: [],
      calls: [],
      output,
      cli: { model: 'claude-opus-5-5', effort: 'medium', used: 13_000 },
    };
    queries.push(record);
    void (async () => {
      for await (const message of prompt) {
        record.prompts.push(message);
      }
      record.calls.push('inbox closed');
    })();
    const iterator = output[Symbol.asyncIterator]();
    return Object.assign(iterator, {
      interrupt: async () => {
        record.calls.push('interrupt');
      },
      setModel: async (model?: string) => {
        record.calls.push(`model:${model}`);
      },
      initializationResult: async () => ({ models: CLI_MODELS }),
      getSettings: async () => ({ applied: { model: record.cli.model, effort: record.cli.effort } }),
      getContextUsage: async () => ({ model: record.cli.model, totalTokens: record.cli.used, maxTokens: 1_000_000 }),
      applyFlagSettings: async (settings: Record<string, unknown>) => {
        record.calls.push(`settings:${JSON.stringify(settings)}`);
      },
      setPermissionMode: async (mode: string) => {
        record.calls.push(`mode:${mode}`);
      },
      rewindFiles: async (messageId: string, options?: { dryRun?: boolean }) => {
        record.calls.push(`${options?.dryRun === true ? 'preview' : 'rewind'}:${messageId}`);
        return options?.dryRun === true
          ? { canRewind: true, filesChanged: ['/work/app/a.txt'], insertions: 1, deletions: 2 }
          : { canRewind: false, error: 'No file checkpoint found for this message.' };
      },
      close: () => {
        record.calls.push('close');
        output.end();
      },
    });
  }) as unknown as typeof query;
  return { queries, fakeQuery };
};

interface Recorded {
  readonly started: { sessionId: string; model: string | null }[];
  readonly updates: ProviderUpdate[];
  readonly permissions: PermissionRequest[];
  readonly questions: QuestionRequest[];
  readonly turns: TurnOutcome[];
  readonly tokens: TokenUsage[];
  readonly liveTokens: TokenUsage[];
  readonly contexts: ContextUsage[];
  readonly agents: AgentSettings[];
  readonly background: (readonly BackgroundTask[])[];
  readonly rateLimits: RateLimitWindow[];
  readonly reminders: string[];
  readonly suggestions: string[];
  readonly compacting: boolean[];
  resets: number;
  autoTurns: number;
  closed: string | null | undefined;
}

const recordingListener = (
  answer: PermissionAnswer = 'allow',
  questionAnswer: QuestionAnswer = { kind: 'declined' },
): { recorded: Recorded; listener: ProviderListener } => {
  const recorded: Recorded = {
    started: [],
    updates: [],
    permissions: [],
    questions: [],
    turns: [],
    tokens: [],
    liveTokens: [],
    contexts: [],
    agents: [],
    background: [],
    rateLimits: [],
    reminders: [],
    suggestions: [],
    compacting: [],
    resets: 0,
    autoTurns: 0,
    closed: undefined,
  };
  return {
    recorded,
    listener: {
      started: (info) => recorded.started.push(info),
      configured: (agent) => recorded.agents.push(agent),
      context: (usage) => recorded.contexts.push(usage),
      tokens: (usage) => recorded.liveTokens.push(usage),
      update: (update) => recorded.updates.push(update),
      permission: async (request) => {
        recorded.permissions.push(request);
        return answer;
      },
      question: async (request) => {
        recorded.questions.push(request);
        return questionAnswer;
      },
      backgroundTasks: (tasks) => recorded.background.push(tasks),
      turnStarted: () => {
        recorded.autoTurns += 1;
      },
      rateLimit: (window) => recorded.rateLimits.push(window),
      reminder: (text) => recorded.reminders.push(text),
      suggestion: (text) => recorded.suggestions.push(text),
      compacting: (active) => recorded.compacting.push(active),
      reset: () => {
        recorded.resets += 1;
      },
      turnEnded: (outcome, tokens) => {
        recorded.turns.push(outcome);
        recorded.tokens.push(tokens);
      },
      closed: (error) => {
        recorded.closed = error;
      },
    },
  };
};

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const setup = (executable: string | null = '/usr/bin/claude') => {
  const { queries, fakeQuery } = fakeSdk();
  let counter = 0;
  const placed: [string, string][] = [];
  const provider = new ClaudeProvider({
    executable: () => executable,
    env: { HOME: '/home/me' },
    newId: () => `gen-${++counter}`,
    query: fakeQuery,
    placeSession: (sessionId, directory) => placed.push([sessionId, directory]),
    directoryExists: (directory) => directory !== '/work/gone',
    now: () => 4242,
  });
  return { provider, queries, placed };
};

const MESSAGE_ID = '0b6e1d4a-8f0c-4d7e-9a51-2f3c4b5d6e7f';

const sessionOptions = {
  cwd: '/work/app',
  resume: null,
  forkAt: null,
  model: null,
  effort: null,
  permissionMode: 'default' as const,
  tools: [],
  env: {},
  instructions: null,
  allowedTools: [],
  deniedTools: [],
  mirror: null,
};

const hello = { text: 'hello', attachments: [] };

const lastQuery = (queries: FakeQuery[]): FakeQuery => {
  const found = queries.at(-1);
  if (found === undefined) {
    throw new Error('no query was started');
  }
  return found;
};

describe('ClaudeProvider', () => {
  it('starts the CLI with the session options and sends prompts as human messages', async () => {
    const { provider, queries, placed } = setup();
    const { listener } = recordingListener();
    const session = provider.open({ ...sessionOptions, resume: 'session-1', model: 'opus', effort: 'high' }, listener);
    session.prompt(hello, MESSAGE_ID, 'turn');
    await settle();
    expect(placed).toEqual([['session-1', '/work/app']]);
    const started = lastQuery(queries);
    expect(started.options).toMatchObject({
      cwd: '/work/app',
      resume: 'session-1',
      model: 'opus',
      effort: 'high',
      permissionMode: 'default',
      allowDangerouslySkipPermissions: true,
      includePartialMessages: true,
      promptSuggestions: true,
      settingSources: ['user', 'project', 'local'],
      extraArgs: { chrome: null },
      pathToClaudeCodeExecutable: '/usr/bin/claude',
      env: { HOME: '/home/me' },
      enableFileCheckpointing: true,
    });
    expect('forkSession' in started.options).toBe(false);
    expect(started.options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code' });
    expect(started.prompts).toEqual([
      {
        type: 'user',
        message: { role: 'user', content: 'hello' },
        parent_tool_use_id: null,
        origin: { kind: 'human' },
        uuid: MESSAGE_ID,
      },
    ]);
  });

  it('allows and denies the tools of the group', () => {
    const { provider, queries } = setup();
    provider.open(
      { ...sessionOptions, allowedTools: ['Bash(npm test:*)'], deniedTools: ['WebFetch'] },
      recordingListener().listener,
    );
    expect(lastQuery(queries).options).toMatchObject({
      allowedTools: ['Bash(npm test:*)'],
      disallowedTools: ['WebFetch'],
    });
    provider.open(sessionOptions, recordingListener().listener);
    expect('disallowedTools' in lastQuery(queries).options).toBe(false);
  });

  it('uses the Claude Code system prompt, with the group instructions after it', () => {
    const { provider, queries } = setup();
    provider.open({ ...sessionOptions, instructions: 'You may commit.' }, recordingListener().listener);
    expect(lastQuery(queries).options).toMatchObject({
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'You may commit.' },
    });
  });

  it('sends a steered message with the priority that folds it into the running turn at once', async () => {
    const { provider, queries } = setup();
    const session = provider.open(sessionOptions, recordingListener().listener);
    session.prompt(hello, MESSAGE_ID, 'turn');
    session.prompt(hello, '1b6e1d4a-8f0c-4d7e-9a51-2f3c4b5d6e7f', 'steer');
    await settle();
    const [plain, steered] = lastQuery(queries).prompts as unknown as Record<string, unknown>[];
    expect(plain && 'priority' in plain).toBe(false);
    expect(steered?.priority).toBe('now');
  });

  it('refuses a message id that is not a UUID, since the CLI keys its checkpoints by it', () => {
    const { provider } = setup();
    const session = provider.open(sessionOptions, recordingListener().listener);
    expect(() => session.prompt(hello, 'not-a-uuid', 'turn')).toThrow('not a UUID');
  });

  it('forks the resumed session at the kept message when the conversation was rewound', () => {
    const { provider, queries } = setup();
    provider.open({ ...sessionOptions, resume: 'session-1', forkAt: 'kept-1' }, recordingListener().listener);
    expect(lastQuery(queries).options).toMatchObject({
      resume: 'session-1',
      forkSession: true,
      resumeSessionAt: 'kept-1',
    });
    provider.open({ ...sessionOptions, forkAt: 'kept-1' }, recordingListener().listener);
    expect('forkSession' in lastQuery(queries).options).toBe(false);
  });

  it('previews and restores the files through the CLI checkpoints', async () => {
    const { provider, queries } = setup();
    const session = provider.open(sessionOptions, recordingListener().listener);
    expect(await session.rewindFiles(MESSAGE_ID, true)).toEqual({
      canRewind: true,
      error: null,
      filesChanged: ['/work/app/a.txt'],
      insertions: 1,
      deletions: 2,
    });
    expect(await session.rewindFiles(MESSAGE_ID, false)).toEqual({
      canRewind: false,
      error: 'No file checkpoint found for this message.',
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    });
    expect(lastQuery(queries).calls).toEqual([`preview:${MESSAGE_ID}`, `rewind:${MESSAGE_ID}`]);
  });

  it('counts the tokens of each API message once per turn, subagents included', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener);
    const { output } = lastQuery(queries);
    const assistant = (id: string, parent: string | null, usage: object) => ({
      type: 'assistant',
      parent_tool_use_id: parent,
      message: { id, content: [], usage },
    });
    output.push(assistant('m1', null, { input_tokens: 3, cache_read_input_tokens: 100, output_tokens: 5 }));
    output.push(
      assistant('m1', null, {
        input_tokens: 3,
        cache_creation_input_tokens: 7,
        cache_read_input_tokens: 100,
        output_tokens: 40,
      }),
    );
    output.push(assistant('m2', 'agent-call', { input_tokens: 10, output_tokens: 20 }));
    output.push({ type: 'result', subtype: 'success' });
    output.push(assistant('m3', null, { input_tokens: 1, output_tokens: 2 }));
    output.push({ type: 'result', subtype: 'success' });
    await settle();
    expect(recorded.tokens).toEqual([
      { input: 13, cacheCreation: 7, cacheRead: 100, output: 60 },
      { input: 1, cacheCreation: 0, cacheRead: 0, output: 2 },
    ]);
  });

  it('reports a conversation reset, then the new session, and drops the tokens counted before it', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener);
    const { output } = lastQuery(queries);
    output.push({ type: 'system', subtype: 'init', session_id: 'old', model: 'claude-opus-5-5' });
    output.push({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: 'm1', content: [], usage: { input_tokens: 4, output_tokens: 6 } },
    });
    output.push({
      type: 'conversation_reset',
      new_conversation_id: 'new',
      uuid: 'r1',
      session_id: 'old',
      trigger: 'clear',
    });
    output.push({ type: 'system', subtype: 'init', session_id: 'new', model: 'claude-opus-5-5' });
    output.push({ type: 'result', subtype: 'success' });
    await settle();
    expect(recorded.resets).toBe(1);
    expect(recorded.started.map((info) => info.sessionId)).toEqual(['old', 'new']);
    expect(recorded.tokens).toEqual([{ input: 0, cacheCreation: 0, cacheRead: 0, output: 0 }]);
    expect(recorded.liveTokens).toEqual([
      { input: 4, cacheCreation: 0, cacheRead: 0, output: 6 },
      { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 },
    ]);
    expect(recorded.updates).toEqual([]);
  });

  it('reports the tokens of the running turn as they stream, output included from message_delta', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener);
    const { output } = lastQuery(queries);
    const start = (id: string, parent: string | null, usage: object) => ({
      type: 'stream_event',
      parent_tool_use_id: parent,
      event: { type: 'message_start', message: { id, usage } },
    });
    const delta = (parent: string | null, usage: object) => ({
      type: 'stream_event',
      parent_tool_use_id: parent,
      event: { type: 'message_delta', delta: {}, usage },
    });
    const assistant = (id: string, usage: object) => ({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id, content: [], usage },
    });
    const opening = { input_tokens: 2, cache_creation_input_tokens: 14424, cache_read_input_tokens: 11354 };
    output.push(start('m1', null, { ...opening, output_tokens: 20 }));
    output.push(assistant('m1', { ...opening, output_tokens: 20 }));
    output.push(start('s1', 'agent-call', { input_tokens: 5, output_tokens: 1 }));
    output.push(delta(null, { ...opening, output_tokens: 144 }));
    output.push(delta('agent-call', { input_tokens: 5, output_tokens: 30 }));
    output.push({ type: 'result', subtype: 'success' });
    await settle();
    expect(recorded.liveTokens).toEqual([
      { input: 2, cacheCreation: 14424, cacheRead: 11354, output: 20 },
      { input: 7, cacheCreation: 14424, cacheRead: 11354, output: 21 },
      { input: 7, cacheCreation: 14424, cacheRead: 11354, output: 145 },
      { input: 7, cacheCreation: 14424, cacheRead: 11354, output: 174 },
    ]);
    expect(recorded.tokens).toEqual([{ input: 7, cacheCreation: 14424, cacheRead: 11354, output: 174 }]);
  });

  it('reports the model, the effort and the context as soon as the session opens, then after each turn and change', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    const session = provider.open(sessionOptions, listener);
    const query = lastQuery(queries);
    await settle();
    const opus = {
      model: 'claude-opus-5-5',
      label: 'Opus 5.5',
      effort: 'medium',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      models: [
        { value: 'opus', resolved: 'claude-opus-5-5', label: 'Opus 5.5' },
        { value: 'haiku', resolved: 'claude-haiku-5-5', label: 'Haiku 5.5' },
      ],
      commands: [],
    };
    expect(recorded.agents).toEqual([opus]);
    expect(recorded.contexts).toEqual([{ used: 13_000, window: 1_000_000 }]);
    query.cli.used = 40_000;
    query.output.push({ type: 'result', subtype: 'success' });
    await settle();
    expect(recorded.contexts.at(-1)).toEqual({ used: 40_000, window: 1_000_000 });
    query.cli.model = 'claude-haiku-5-5';
    query.cli.effort = 'low';
    await session.setModel('haiku');
    await settle();
    expect(recorded.agents.at(-1)).toEqual({
      ...opus,
      model: 'claude-haiku-5-5',
      label: 'Haiku 5.5',
      effort: 'low',
      efforts: ['low', 'medium', 'high'],
    });
    query.output.push({
      type: 'system',
      subtype: 'commands_changed',
      commands: [{ name: 'review', description: 'Review a pull request', argumentHint: '<pr>' }],
    });
    await settle();
    expect(recorded.agents.at(-1)?.commands).toEqual([
      { name: 'review', description: 'Review a pull request', argumentHint: '<pr>', aliases: [], builtin: false },
    ]);
  });

  it('reports the background tasks that are real work, leaving ambient watchers out', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener).prompt(hello, MESSAGE_ID, 'turn');
    await settle();
    lastQuery(queries).output.push({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [
        { task_id: 'b1', task_type: 'local_bash', description: 'npm test' },
        { task_id: 'w1', task_type: 'monitor', description: 'watch files', ambient: true },
      ],
    });
    await settle();
    expect(recorded.background).toEqual([[{ id: 'b1', kind: 'command', label: 'npm test', toolUseId: null }]]);
  });

  it('follows background tasks on their tool cards, opens a turn when one ends while idle, and stops them on exit', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener).prompt(hello, MESSAGE_ID, 'turn');
    await settle();
    const { output } = lastQuery(queries);
    output.push({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [
        { task_id: 'a1', task_type: 'local_agent', description: 'Mockups' },
        { task_id: 'b1', task_type: 'local_bash', description: 'npm test' },
      ],
    });
    output.push({
      type: 'system',
      subtype: 'task_started',
      task_id: 'a1',
      tool_use_id: 'tool-agent',
      is_backgrounded: true,
      task_type: 'local_agent',
      description: 'Mockups',
    });
    output.push({
      type: 'system',
      subtype: 'task_started',
      task_id: 'b1',
      tool_use_id: 'tool-bash',
      is_backgrounded: true,
      task_type: 'local_bash',
      description: 'npm test',
    });
    output.push({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        id: 'm1',
        content: [
          { type: 'tool_use', id: 'tool-bash', name: 'Bash', input: { command: 'npm test', run_in_background: true } },
          { type: 'tool_use', id: 'tool-agent', name: 'Agent', input: { prompt: 'Draw', run_in_background: true } },
        ],
      },
    });
    output.push({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tool-bash', content: 'Command running in background with ID: b1.' },
          { type: 'tool_result', tool_use_id: 'tool-agent', content: 'Async agent launched successfully.' },
        ],
      },
    });
    output.push({ type: 'result', subtype: 'success' });
    await settle();
    const expected: BackgroundTask[] = [
      { id: 'a1', kind: 'agent', label: 'Mockups', toolUseId: 'tool-agent' },
      { id: 'b1', kind: 'command', label: 'npm test', toolUseId: 'tool-bash' },
    ];
    expect(recorded.background.at(-1)).toEqual(expected);
    const toolState = (id: string) =>
      recorded.updates.findLast(
        (update) => update.type === 'item' && update.item.kind === 'tool' && update.item.id === id,
      );
    expect(toolState('tool-bash')).toMatchObject({
      item: { status: 'completed', background: { status: 'running', summary: null } },
    });
    expect(recorded.autoTurns).toBe(0);

    output.push({
      type: 'system',
      subtype: 'task_notification',
      uuid: 'note-1',
      task_id: 'b1',
      tool_use_id: 'tool-bash',
      status: 'completed',
      summary: 'Background command "npm test" completed (exit code 0)',
      output_file: '/tmp/b1.output',
    });
    output.push({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'a1', task_type: 'local_agent', description: 'Mockups' }],
    });
    output.push({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: 'm2', content: [{ type: 'text', text: 'Tests pass.' }] },
    });
    output.push({ type: 'result', subtype: 'success' });
    await settle();
    expect(toolState('tool-bash')).toMatchObject({
      item: { background: { status: 'completed', summary: 'Background command "npm test" completed (exit code 0)' } },
    });
    expect(recorded.updates).toContainEqual({
      type: 'item',
      item: {
        kind: 'task',
        id: 'note-1',
        toolUseId: 'tool-bash',
        status: 'completed',
        summary: 'Background command "npm test" completed (exit code 0)',
        at: 4242,
      },
    });
    expect(recorded.autoTurns).toBe(1);
    expect(recorded.turns).toHaveLength(2);

    output.push({
      type: 'system',
      subtype: 'task_notification',
      uuid: 'note-2',
      task_id: 'a1',
      tool_use_id: 'tool-agent',
      status: 'failed',
      summary: 'Could not draw',
      output_file: '/tmp/a1.output',
    });
    await settle();
    expect(toolState('tool-agent')).toMatchObject({
      item: { background: { status: 'failed', summary: 'Could not draw' } },
    });
    expect(recorded.updates.at(-1)).toMatchObject({ item: { kind: 'task', summary: 'Agent "Mockups" failed' } });

    output.end();
    await settle();
    expect(toolState('tool-agent')).toMatchObject({ item: { background: { status: 'failed' } } });
    expect(recorded.background.at(-1)).toEqual([]);
  });

  it('adds no turn opener for a background task that ends during a turn', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener).prompt(hello, MESSAGE_ID, 'turn');
    await settle();
    lastQuery(queries).output.push({
      type: 'system',
      subtype: 'task_notification',
      uuid: 'note-1',
      task_id: 'b1',
      tool_use_id: 'tool-bash',
      status: 'failed',
      summary: 'failed',
      output_file: '/tmp/b1.output',
    });
    await settle();
    expect(recorded.updates.some((update) => update.type === 'item' && update.item.kind === 'task')).toBe(false);
  });

  it('reports the session and weekly limits, as percentages with reset times in milliseconds', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider
      .open({ ...sessionOptions, env: { MIPA_CONVERSATION_ID: 'c1' } }, listener)
      .prompt(hello, MESSAGE_ID, 'turn');
    await settle();
    expect(lastQuery(queries).options.env).toMatchObject({ HOME: '/home/me', MIPA_CONVERSATION_ID: 'c1' });
    const output = lastQuery(queries).output;
    output.push({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4237, resetsAt: 1_800_000_000 },
    });
    output.push({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.1 },
    });
    output.push({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'overage', utilization: 0.5 },
    });
    output.push({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } });
    await settle();
    output.push({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed',
        unifiedWindows: {
          five_hour: { utilization: 0.5, resetsAt: 1_800_000_100 },
          seven_day: { utilization: 0.125 },
          other: { utilization: 0.9 },
        },
      },
    });
    await settle();
    expect(recorded.rateLimits).toEqual([
      { kind: 'session', usedPercent: 42.37, resetsAt: 1_800_000_000_000 },
      { kind: 'weekly', usedPercent: 10, resetsAt: null },
      { kind: 'session', usedPercent: 50, resetsAt: 1_800_000_100_000 },
      { kind: 'weekly', usedPercent: 12.5, resetsAt: null },
    ]);
  });

  it('shows the message of the SessionStart hooks to the user, and nothing else', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener);
    await settle();
    const output = lastQuery(queries).output;
    const hook = (hookEvent: string, stdout: string, outcome = 'success') => ({
      type: 'system',
      subtype: 'hook_response',
      hook_id: 'h',
      hook_name: `${hookEvent}:startup`,
      hook_event: hookEvent,
      output: stdout,
      stdout,
      stderr: '',
      outcome,
    });
    output.push(hook('SessionStart', '{}\n'));
    output.push(hook('SessionStart', 'not json'));
    output.push(hook('SessionStart', JSON.stringify({ systemMessage: '4 items to review (/review).' })));
    output.push(hook('SessionStart', JSON.stringify({ systemMessage: 'failed' }), 'error'));
    output.push(hook('PreToolUse', JSON.stringify({ systemMessage: 'tool' })));
    await settle();
    expect(recorded.reminders).toEqual(['4 items to review (/review).']);
  });

  it('tells when Claude Code compacts the conversation', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener).prompt(hello, MESSAGE_ID, 'turn');
    await settle();
    const output = lastQuery(queries).output;
    output.push({ type: 'system', subtype: 'status', status: 'compacting' });
    await settle();
    expect(recorded.compacting).toEqual([true]);
    output.push({ type: 'system', subtype: 'status', status: null, compact_result: 'success' });
    await settle();
    expect(recorded.compacting).toEqual([true, false]);
  });

  it('passes on the prompt suggested after a turn, and skips empty ones', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener);
    await settle();
    const output = lastQuery(queries).output;
    const suggestion = (text: string) => ({ type: 'prompt_suggestion', suggestion: text, uuid: 'u', session_id: 's' });
    output.push(suggestion('  run the tests\n'));
    output.push(suggestion('   '));
    await settle();
    expect(recorded.suggestions).toEqual(['run the tests']);
  });

  it('sends attached files as a list of paths and images as image blocks', async () => {
    const { provider, queries } = setup();
    const { listener } = recordingListener();
    provider.open(sessionOptions, listener).prompt(
      {
        text: 'look',
        attachments: [
          { kind: 'image', name: 'shot.png', mediaType: 'image/png', data: 'aGVsbG8=' },
          { kind: 'file', path: '/work/app/a.ts' },
        ],
      },
      MESSAGE_ID,
      'turn',
    );
    await settle();
    expect(lastQuery(queries).prompts[0]?.message.content).toEqual([
      { type: 'text', text: 'look' },
      { type: 'text', text: '<attached_files>\n/work/app/a.ts\n</attached_files>' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
    ]);
  });

  it('serves the agent tools from an in-process MCP server and allows the read-only ones', () => {
    const { provider, queries } = setup();
    const tools = [
      { name: 'look', description: 'Look', input: {}, readOnly: true, run: async () => '' },
      { name: 'touch', description: 'Touch', input: {}, readOnly: false, run: async () => '' },
    ];
    provider.open({ ...sessionOptions, tools }, recordingListener().listener);
    const { options } = lastQuery(queries);
    expect(Object.keys(options.mcpServers ?? {})).toEqual(['mipa']);
    expect(options.mcpServers?.mipa).toMatchObject({ type: 'sdk', name: 'mipa' });
    expect(options.allowedTools).toEqual(['mcp__mipa__look']);
  });

  it('keeps the tools marked to load always out of tool search', () => {
    const { provider } = setup();
    vi.mocked(tool).mockClear();
    const tools = [
      { name: 'look', description: 'Look', input: {}, readOnly: true, alwaysLoad: true, run: async () => '' },
      { name: 'touch', description: 'Touch', input: {}, readOnly: false, run: async () => '' },
    ];
    provider.open({ ...sessionOptions, tools }, recordingListener().listener);
    expect(vi.mocked(tool).mock.calls.map(([name, , , , extras]) => [name, extras?.alwaysLoad])).toEqual([
      ['look', true],
      ['touch', false],
    ]);
  });

  it('adds no MCP server without tools', () => {
    const { provider, queries } = setup();
    provider.open(sessionOptions, recordingListener().listener);
    expect(lastQuery(queries).options.mcpServers).toBeUndefined();
  });

  it('leaves resume and model out when there are none', () => {
    const { provider, queries } = setup();
    provider.open(sessionOptions, recordingListener().listener);
    const { options } = lastQuery(queries);
    expect('resume' in options).toBe(false);
    expect('model' in options).toBe(false);
  });

  it('reports the session start, transcript updates and turn outcomes', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    const session = provider.open(sessionOptions, listener);
    const { output, calls } = lastQuery(queries);
    output.push({ type: 'system', subtype: 'init', session_id: 'session-1', model: 'opus' });
    output.push({
      type: 'assistant',
      uuid: 'u1',
      parent_tool_use_id: null,
      message: { id: 'm1', content: [{ type: 'text', text: 'Hi' }] },
    });
    output.push({ type: 'result', subtype: 'success' });
    await settle();
    await session.interrupt();
    output.push({ type: 'result', subtype: 'error_during_execution', errors: [] });
    output.push({ type: 'result', subtype: 'error_during_execution', errors: ['overloaded', 'retry later'] });
    output.push({ type: 'result', subtype: 'error_max_turns', errors: [] });
    await settle();
    expect(recorded.started).toEqual([{ sessionId: 'session-1', model: 'opus' }]);
    expect(recorded.updates).toEqual([
      { type: 'item', item: { kind: 'assistant', id: 'm1:0', parentToolUseId: null, text: 'Hi' } },
    ]);
    expect(recorded.turns).toEqual([
      { kind: 'completed' },
      { kind: 'interrupted' },
      { kind: 'failed', message: 'overloaded\nretry later' },
      { kind: 'failed', message: 'error_max_turns' },
    ]);
    expect(calls).toEqual(['interrupt']);
    expect(recorded.closed).toBeUndefined();
  });

  it('closes the inbox and the query, then reports a clean close', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    const session = provider.open(sessionOptions, listener);
    await session.setModel(null);
    await session.setEffort('low');
    await session.setEffort(null);
    await session.setPermissionMode('plan');
    session.close();
    await settle();
    expect(lastQuery(queries).calls).toEqual([
      'model:undefined',
      'settings:{"effortLevel":"low"}',
      'settings:{"effortLevel":null}',
      'mode:plan',
      'close',
      'inbox closed',
    ]);
    expect(recorded.closed).toBeNull();
  });

  it('reports the error that ended the session', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener);
    lastQuery(queries).output.end(new Error('process exited with code 1'));
    await settle();
    expect(recorded.closed).toBe('process exited with code 1');
  });

  it('closes at once when the CLI cannot be found', async () => {
    const { provider, queries } = setup(null);
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener).prompt(hello, MESSAGE_ID, 'turn');
    await settle();
    expect(queries).toHaveLength(0);
    expect(recorded.closed).toBe(MISSING_EXECUTABLE);
  });

  it('closes at once when its folder no longer exists, instead of starting the CLI there', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open({ ...sessionOptions, cwd: '/work/gone' }, listener).prompt(hello, MESSAGE_ID, 'turn');
    await settle();
    expect(queries).toHaveLength(0);
    expect(recorded.closed).toBe(missingDirectory('/work/gone'));
  });

  it.each<[PermissionAnswer, unknown]>([
    ['allow', { behavior: 'allow', updatedInput: { command: 'ls' } }],
    [
      'allowAlways',
      {
        behavior: 'allow',
        updatedInput: { command: 'ls' },
        updatedPermissions: [
          { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'localSettings' },
        ],
      },
    ],
    ['deny', { behavior: 'deny', message: 'The user denied this action.' }],
  ])('maps a permission request and the %s answer', async (answer, expected) => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener(answer);
    provider.open(sessionOptions, listener);
    const canUseTool = lastQuery(queries).options.canUseTool as CanUseTool;
    const suggestions = [
      { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'localSettings' },
    ] as Parameters<CanUseTool>[2]['suggestions'];
    const result = await canUseTool('Bash', { command: 'ls' }, {
      signal: new AbortController().signal,
      toolUseID: 'tool-1',
      requestId: 'request-1',
      title: 'Run ls',
      decisionReason: 'not in the allow list',
      suggestions,
    } as Parameters<CanUseTool>[2]);
    expect(result).toEqual(expected);
    expect(recorded.permissions).toEqual([
      {
        requestId: 'request-1',
        toolUseId: 'tool-1',
        toolName: 'Bash',
        title: 'Run ls',
        description: 'not in the allow list',
        canAlwaysAllow: true,
        defaultToNo: false,
      },
    ]);
  });

  it('offers no always-allow when the CLI suppresses it or suggests nothing', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener();
    provider.open(sessionOptions, listener);
    const canUseTool = lastQuery(queries).options.canUseTool as CanUseTool;
    const base = { signal: new AbortController().signal, toolUseID: 'tool-1' };
    await canUseTool('Bash', {}, {
      ...base,
      suppressAlwaysAllowRule: true,
      defaultToNo: true,
    } as Parameters<CanUseTool>[2]);
    await canUseTool('Edit', {}, base as Parameters<CanUseTool>[2]);
    expect(recorded.permissions).toEqual([
      {
        requestId: 'tool-1',
        toolUseId: 'tool-1',
        toolName: 'Bash',
        title: 'Bash',
        description: null,
        canAlwaysAllow: false,
        defaultToNo: true,
      },
      {
        requestId: 'tool-1',
        toolUseId: 'tool-1',
        toolName: 'Edit',
        title: 'Edit',
        description: null,
        canAlwaysAllow: false,
        defaultToNo: false,
      },
    ]);
  });

  it('asks the user the questions of AskUserQuestion and passes the answers back', async () => {
    const { provider, queries } = setup();
    const answers = { 'Which colour?': 'Blue' };
    const { recorded, listener } = recordingListener('deny', { kind: 'answered', answers });
    provider.open(sessionOptions, listener);
    const canUseTool = lastQuery(queries).options.canUseTool as CanUseTool;
    const input = {
      questions: [
        {
          question: 'Which colour?',
          header: 'Colour',
          options: [{ label: 'Red', description: 'Warm', preview: '# Red' }, { label: 'Blue' }],
          multiSelect: false,
        },
      ],
    };
    const extra = { signal: new AbortController().signal, toolUseID: 'tool-1', requestId: 'request-1' };
    const result = await canUseTool('AskUserQuestion', input, extra as Parameters<CanUseTool>[2]);
    expect(result).toEqual({ behavior: 'allow', updatedInput: { ...input, answers } });
    expect(recorded.questions).toEqual([
      {
        requestId: 'request-1',
        toolUseId: 'tool-1',
        questions: [
          {
            question: 'Which colour?',
            header: 'Colour',
            options: [
              { label: 'Red', description: 'Warm', preview: '# Red' },
              { label: 'Blue', description: '', preview: null },
            ],
            multiSelect: false,
          },
        ],
      },
    ]);
    expect(recorded.permissions).toEqual([]);
  });

  it('denies AskUserQuestion when the user declines, and asks a plain permission for malformed questions', async () => {
    const { provider, queries } = setup();
    const { recorded, listener } = recordingListener('allow', { kind: 'declined' });
    provider.open(sessionOptions, listener);
    const canUseTool = lastQuery(queries).options.canUseTool as CanUseTool;
    const extra = { signal: new AbortController().signal, toolUseID: 'tool-1' } as Parameters<CanUseTool>[2];
    const valid = { questions: [{ question: 'Go?', options: [{ label: 'Yes' }] }] };
    expect(await canUseTool('AskUserQuestion', valid, extra)).toEqual({
      behavior: 'deny',
      message: 'The user declined to answer these questions.',
    });
    expect(await canUseTool('AskUserQuestion', { questions: [] }, extra)).toEqual({
      behavior: 'allow',
      updatedInput: { questions: [] },
    });
    expect(recorded.questions).toHaveLength(1);
    expect(recorded.permissions).toMatchObject([{ toolName: 'AskUserQuestion' }]);
  });

  const transcriptProvider = (messages: unknown[], requested: unknown[] = []) =>
    new ClaudeProvider({
      executable: () => null,
      env: {},
      newId: () => 'gen',
      transcripts: {
        sessions: async () => [],
        sessionsIn: async () => [],
        session: async () => null,
        messages: async (sessionId, directory) => {
          requested.push(['messages', sessionId, directory]);
          return messages;
        },
        notifications: async (sessionId, directory) => {
          requested.push(['notifications', sessionId, directory]);
          return [];
        },
        subagents: async (sessionId, directory) => {
          requested.push(['subagents', sessionId, directory]);
          return [
            {
              toolUseId: 'agent-call',
              depth: 1,
              messages: [
                {
                  type: 'assistant',
                  uuid: 's2',
                  parent_tool_use_id: 'agent-call',
                  message: { id: 'm2', content: [{ type: 'text', text: 'Found it' }] },
                },
              ],
            },
          ];
        },
      },
    });

  const sessionMessages = [
    {
      type: 'user',
      uuid: 'u1',
      parent_tool_use_id: null,
      timestamp: '2026-12-05T10:00:00.000Z',
      message: { role: 'user', content: 'hello' },
    },
    {
      type: 'assistant',
      uuid: 'u2',
      parent_tool_use_id: null,
      timestamp: '2026-12-05T10:00:03.000Z',
      message: { id: 'm1', content: [{ type: 'tool_use', id: 'agent-call', name: 'Agent', input: {} }] },
    },
    {
      type: 'user',
      uuid: 'u3',
      parent_tool_use_id: null,
      timestamp: '2026-12-05T10:01:00.000Z',
      message: { role: 'user', content: 'again' },
    },
  ];

  it('rebuilds the history of a session and its subagents, cut at the fork point', async () => {
    const requested: unknown[] = [];
    const provider = transcriptProvider(sessionMessages, requested);
    expect((await provider.history('session-1', '/work/app', 'u2')).items).toEqual([
      { kind: 'user', id: 'u1', text: 'hello', at: Date.parse('2026-12-05T10:00:00.000Z'), attachments: [] },
      {
        kind: 'tool',
        id: 'agent-call',
        parentToolUseId: null,
        name: 'Agent',
        input: {},
        status: 'running',
        output: null,
        images: [],
        background: null,
      },
      {
        kind: 'turn',
        id: 'turn:u1',
        outcome: 'completed',
        startedAt: Date.parse('2026-12-05T10:00:00.000Z'),
        endedAt: Date.parse('2026-12-05T10:00:03.000Z'),
        tokens: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 },
      },
      { kind: 'assistant', id: 'm2:0', parentToolUseId: 'agent-call', text: 'Found it' },
    ]);
    expect(requested).toEqual([
      ['messages', 'session-1', '/work/app'],
      ['subagents', 'session-1', '/work/app'],
      ['notifications', 'session-1', '/work/app'],
    ]);
  });

  it('finds the message a rewind keeps: the one before the rewound message', async () => {
    const provider = transcriptProvider(sessionMessages);
    expect(await provider.forkPoint('session-1', '/work/app', 'u3')).toBe('u2');
    expect(await provider.forkPoint('session-1', '/work/app', 'u1')).toBeNull();
    await expect(provider.forkPoint('session-1', '/work/app', 'missing')).rejects.toThrow('not in this session');
  });

  it('forks from the last answer of a session, and has nothing to fork before one', async () => {
    const provider = transcriptProvider([
      { type: 'user', uuid: 'u1' },
      { type: 'assistant', uuid: 'a1' },
      { type: 'user', uuid: 'u2' },
    ]);
    expect(await provider.latestForkPoint('session-1', '/work/app')).toBe('a1');
    expect(
      await transcriptProvider([{ type: 'user', uuid: 'u1' }]).latestForkPoint('session-1', '/work/app'),
    ).toBeNull();
  });

  it('lists the sessions of a directory and reads one session through its transcript files', async () => {
    const provider = new ClaudeProvider({
      executable: () => null,
      env: {},
      newId: () => 'gen',
      transcripts: {
        sessions: async (directory) => [{ sessionId: directory, title: 'Title', lastActiveAt: 1 }],
        sessionsIn: async (folder) => [
          { sessionId: 'gone', title: 'Gone', lastActiveAt: 2, directory: `${folder}/krill` },
        ],
        session: async (sessionId, directory) =>
          sessionId === 'cleared' ? { sessionId, title: directory, lastActiveAt: 3 } : null,
        messages: async () => [],
        subagents: async () => [],
        notifications: async () => [],
      },
    });
    expect(await provider.listSessions('/work/app')).toEqual([
      { sessionId: '/work/app', title: 'Title', lastActiveAt: 1 },
    ]);
    expect(await provider.listSessionsIn('/work/trees/app')).toEqual([
      { sessionId: 'gone', title: 'Gone', lastActiveAt: 2, directory: '/work/trees/app/krill' },
    ]);
    expect(await provider.sessionInfo('cleared', '/work/app')).toEqual({
      sessionId: 'cleared',
      title: '/work/app',
      lastActiveAt: 3,
    });
    expect(await provider.sessionInfo('other', '/work/app')).toBeNull();
  });
});

describe('mcpServerOf', () => {
  it('maps the SDK server status to the protocol', () => {
    expect(
      mcpServerOf({ name: 'docs', status: 'needs-auth', scope: 'user', tools: [{ name: 'a' }, { name: 'b' }] }),
    ).toEqual({ name: 'docs', state: 'needsAuth', error: null, toolCount: 2, source: 'user' });
    expect(mcpServerOf({ name: 'db', status: 'failed', error: 'boom', source: 'plugin' })).toEqual({
      name: 'db',
      state: 'failed',
      error: 'boom',
      toolCount: 0,
      source: 'plugin',
    });
  });
  it('mirrors every session message and permission request to the remote session', async () => {
    const { provider, queries } = setup();
    const { listener } = recordingListener('allow');
    const messages: unknown[] = [];
    const permissions: unknown[] = [];
    provider.open(
      { ...sessionOptions, mirror: { message: (m) => messages.push(m), permission: (r) => permissions.push(r) } },
      listener,
    );
    const { output, options } = lastQuery(queries);
    output.push({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5' });
    output.push({ type: 'result', subtype: 'success' });
    await settle();
    expect(messages).toEqual([
      { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5' },
      { type: 'result', subtype: 'success' },
    ]);
    const canUseTool = options.canUseTool as CanUseTool;
    await canUseTool('Write', { file_path: '/work/app/a.txt' }, {
      signal: new AbortController().signal,
      toolUseID: 'tool-1',
      requestId: 'request-1',
      title: 'Write a.txt',
    } as Parameters<CanUseTool>[2]);
    expect(permissions).toEqual([
      {
        requestId: 'request-1',
        toolUseId: 'tool-1',
        toolName: 'Write',
        input: { file_path: '/work/app/a.txt' },
        suggestions: null,
        title: 'Write a.txt',
        displayName: null,
        description: null,
      },
    ]);
  });

  it('passes the photos uploaded from the phone to the CLI', async () => {
    const { provider, queries } = setup();
    const { listener } = recordingListener();
    const session = provider.open(sessionOptions, listener);
    session.prompt(
      { text: 'describe this', attachments: [], remoteAttachments: [{ file_uuid: 'f1' }] },
      MESSAGE_ID,
      'turn',
    );
    session.prompt(hello, '1b6e1d4a-8f0c-4d7e-9a51-2f3c4b5d6e7f', 'turn');
    await settle();
    const [withPhoto, plain] = lastQuery(queries).prompts as unknown as Record<string, unknown>[];
    expect(withPhoto?.file_attachments).toEqual([{ file_uuid: 'f1' }]);
    expect(plain && 'file_attachments' in plain).toBe(false);
  });
});
