import type { UUID } from 'node:crypto';
import { statSync } from 'node:fs';
import {
  type CanUseTool,
  createSdkMcpServer,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  type McpServerConfig,
  type McpServerStatus,
  type PermissionResult,
  query,
  type SDKRateLimitInfo,
  type SDKUserMessage,
  tool,
} from '@anthropic-ai/claude-agent-sdk';
import type { EffortLevel, McpServer, McpServerState, PermissionAnswer, Question } from '@mipa/protocol';
import { z } from 'zod';
import type { AgentTool } from './agent-tools';
import { agentSettingsOf, contextUsageOf } from './claude-agent-settings';
import { ClaudeBackground } from './claude-background';
import { ClaudeCompaction } from './claude-compaction';
import {
  claudeConfigDir,
  fullHistoryStore,
  placeSessionIn,
  readSubagentTranscripts,
  readTaskNotifications,
  sessionDirectoriesIn,
} from './claude-files';
import { buildHistory, ForkPointMissingError, type SubagentTranscript } from './claude-history';
import { ClaudeTranscript } from './claude-transcript';
import { startMcpSignIn } from './mcp-sign-in';
import { promptContent } from './prompt-content';
import type {
  AgentProvider,
  FileRewind,
  FolderSessionInfo,
  Prompt,
  PromptDelivery,
  ProviderHistory,
  ProviderListener,
  ProviderSession,
  ProviderSessionInfo,
  ProviderSessionOptions,
  RateLimitWindow,
} from './provider';
import type { TaskNotification } from './task-notifications';
import { TokenMeter } from './token-meter';

export interface ClaudeProviderOptions {
  executable(): string | null;
  readonly env: Record<string, string>;
  newId(): string;
  readonly query?: typeof query;
  readonly transcripts?: TranscriptFiles;
  readonly placeSession?: (sessionId: string, directory: string) => void;
  readonly directoryExists?: (directory: string) => boolean;
  now?(): number;
}

export interface TranscriptFiles {
  sessions(directory: string): Promise<ProviderSessionInfo[]>;
  sessionsIn(folder: string): Promise<FolderSessionInfo[]>;
  session(sessionId: string, directory: string): Promise<ProviderSessionInfo | null>;
  messages(sessionId: string, directory: string): Promise<unknown[]>;
  subagents(sessionId: string, directory: string): Promise<SubagentTranscript[]>;
  notifications(sessionId: string, directory: string): Promise<TaskNotification[]>;
}

const sessionsOf = async (directory: string, includeProgrammatic: boolean): Promise<FolderSessionInfo[]> =>
  (await listSessions({ dir: directory, includeWorktrees: false, includeProgrammatic }))
    .filter((session) => session.archived !== true)
    .map((session) => ({
      sessionId: session.sessionId,
      title: session.summary,
      lastActiveAt: session.lastModified,
      directory,
    }));

const sdkTranscriptFiles = (configDir: string): TranscriptFiles => {
  return {
    sessions: async (directory) =>
      (await sessionsOf(directory, false)).map(({ directory: _directory, ...session }) => session),
    sessionsIn: async (folder) =>
      (
        await Promise.all(
          (await sessionDirectoriesIn(configDir, folder)).map((directory) => sessionsOf(directory, true)),
        )
      ).flat(),
    session: async (sessionId, directory) => {
      const session = await getSessionInfo(sessionId, { dir: directory });
      return session === undefined
        ? null
        : { sessionId: session.sessionId, title: session.summary, lastActiveAt: session.lastModified };
    },
    messages: (sessionId, directory) =>
      getSessionMessages(sessionId, { sessionStore: fullHistoryStore(configDir, directory) }),
    subagents: (sessionId, directory) => readSubagentTranscripts(configDir, sessionId, directory),
    notifications: (sessionId, directory) => readTaskNotifications(configDir, sessionId, directory),
  };
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (value: string): value is UUID => UUID_PATTERN.test(value);

const MCP_STATES: Record<McpServerStatus['status'], McpServerState> = {
  connected: 'connected',
  failed: 'failed',
  'needs-auth': 'needsAuth',
  pending: 'pending',
  disabled: 'disabled',
};

export const mcpServerOf = (status: McpServerStatus): McpServer => ({
  name: status.name,
  state: MCP_STATES[status.status],
  error: status.error ?? null,
  toolCount: status.tools?.length ?? 0,
  source: status.source ?? status.scope ?? null,
});

const uuidOf = (message: unknown): string | null =>
  typeof message === 'object' && message !== null && 'uuid' in message && typeof message.uuid === 'string'
    ? message.uuid
    : null;

const DENIED = 'The user denied this action.';
const DECLINED = 'The user declined to answer these questions.';

export const ASK_USER_QUESTION = 'AskUserQuestion';

const AskUserQuestionInput = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().min(1),
        header: z.string().default(''),
        options: z
          .array(
            z.object({
              label: z.string().min(1),
              description: z.string().default(''),
              preview: z.string().optional(),
            }),
          )
          .min(1),
        multiSelect: z.boolean().default(false),
      }),
    )
    .min(1),
});

export const parseQuestions = (input: unknown): Question[] | null => {
  const parsed = AskUserQuestionInput.safeParse(input);
  if (!parsed.success) {
    return null;
  }
  return parsed.data.questions.map((question) => ({
    ...question,
    options: question.options.map((option) => ({ ...option, preview: option.preview ?? null })),
  }));
};

export const MCP_SERVER_NAME = 'mipa';

export const mcpToolName = (name: string): string => `mcp__${MCP_SERVER_NAME}__${name}`;

const toolServers = (tools: readonly AgentTool[]): { mcpServers?: Record<string, McpServerConfig> } =>
  tools.length === 0
    ? {}
    : {
        mcpServers: {
          [MCP_SERVER_NAME]: createSdkMcpServer({
            name: MCP_SERVER_NAME,
            tools: tools.map((agentTool) =>
              tool(
                agentTool.name,
                agentTool.description,
                agentTool.input,
                async (args) => {
                  try {
                    return { content: [{ type: 'text', text: await agentTool.run(args) }] };
                  } catch (error) {
                    return { content: [{ type: 'text', text: messageOf(error) }], isError: true };
                  }
                },
                { annotations: { readOnlyHint: agentTool.readOnly }, alwaysLoad: agentTool.alwaysLoad === true },
              ),
            ),
          }),
        },
      };

export const MISSING_EXECUTABLE = 'the claude CLI was not found on PATH';

export const missingDirectory = (directory: string): string => `the folder ${directory} no longer exists`;

const isDirectory = (directory: string): boolean =>
  statSync(directory, { throwIfNoEntry: false })?.isDirectory() ?? false;

const closedSession = (listener: ProviderListener, error: string): ProviderSession => {
  queueMicrotask(() => listener.closed(error));
  return {
    prompt: () => undefined,
    rewindFiles: async () => ({ canRewind: false, error, filesChanged: [], insertions: 0, deletions: 0 }),
    interrupt: async () => undefined,
    setModel: async () => undefined,
    setEffort: async () => undefined,
    setPermissionMode: async () => undefined,
    mcpServers: async () => [],
    toggleMcp: async () => undefined,
    reconnectMcp: async () => undefined,
    signInMcp: async () => {
      throw new Error(error);
    },
    close: () => undefined,
  };
};

class Inbox implements AsyncIterable<SDKUserMessage> {
  readonly #queue: SDKUserMessage[] = [];
  #wake: (() => void) | null = null;
  #closed = false;

  push(prompt: Prompt, uuid: UUID, delivery: PromptDelivery): void {
    const remoteAttachments = prompt.remoteAttachments ?? [];
    this.#queue.push({
      type: 'user',
      message: { role: 'user', content: promptContent(prompt) },
      parent_tool_use_id: null,
      origin: { kind: 'human' },
      uuid,
      ...(delivery === 'steer' ? { priority: 'now' as const } : {}),
      ...(remoteAttachments.length === 0 ? {} : { file_attachments: [...remoteAttachments] }),
    });
    this.#wake?.();
  }

  close(): void {
    this.#closed = true;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      const next = this.#queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.#closed) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      this.#wake = null;
    }
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const readSettings = async (session: object): Promise<unknown> =>
  'getSettings' in session && typeof session.getSettings === 'function' ? session.getSettings() : null;

const permissionResult = (
  answer: PermissionAnswer,
  input: Record<string, unknown>,
  suggestions: Parameters<CanUseTool>[2]['suggestions'],
): PermissionResult => {
  if (answer === 'deny') {
    return { behavior: 'deny', message: DENIED };
  }
  return {
    behavior: 'allow',
    updatedInput: input,
    ...(answer === 'allowAlways' && suggestions !== undefined ? { updatedPermissions: suggestions } : {}),
  };
};

const RATE_LIMIT_KINDS: Readonly<Record<string, RateLimitWindow['kind']>> = {
  five_hour: 'session',
  seven_day: 'weekly',
};

const UnifiedWindow = z.object({ utilization: z.number(), resetsAt: z.number().optional() });
const UnifiedWindows = z.object({ unifiedWindows: z.record(z.string(), z.unknown()) });

const windowOf = (
  kind: RateLimitWindow['kind'],
  utilization: number,
  resetsAt: number | undefined,
): RateLimitWindow => ({
  kind,
  usedPercent: Math.min(100, Math.max(0, Math.round(utilization * 10_000) / 100)),
  resetsAt: resetsAt === undefined ? null : resetsAt * 1000,
});

export const rateLimitWindows = (info: SDKRateLimitInfo): RateLimitWindow[] => {
  const unified = UnifiedWindows.safeParse(info);
  return Object.entries(RATE_LIMIT_KINDS).flatMap(([type, kind]) => {
    const fromUnified = unified.success ? UnifiedWindow.safeParse(unified.data.unifiedWindows[type]) : null;
    if (fromUnified?.success === true) {
      return [windowOf(kind, fromUnified.data.utilization, fromUnified.data.resetsAt)];
    }
    return info.rateLimitType === type && info.utilization !== undefined
      ? [windowOf(kind, info.utilization, info.resetsAt)]
      : [];
  });
};

const HookOutput = z.object({ systemMessage: z.string() });

export const hookSystemMessage = (stdout: string): string | null => {
  try {
    const parsed = HookOutput.safeParse(JSON.parse(stdout));
    const text = parsed.success ? parsed.data.systemMessage.trim() : '';
    return text === '' ? null : text;
  } catch {
    return null;
  }
};

export class ClaudeProvider implements AgentProvider {
  readonly #options: ClaudeProviderOptions;
  readonly #query: typeof query;
  readonly #transcripts: TranscriptFiles;
  readonly #placeSession: (sessionId: string, directory: string) => void;

  constructor(options: ClaudeProviderOptions) {
    this.#options = options;
    this.#query = options.query ?? query;
    this.#transcripts = options.transcripts ?? sdkTranscriptFiles(claudeConfigDir(options.env));
    const configDir = claudeConfigDir(options.env);
    this.#placeSession =
      options.placeSession ??
      ((sessionId, directory) => {
        try {
          placeSessionIn(configDir, sessionId, directory);
        } catch {
          return;
        }
      });
  }

  open(options: ProviderSessionOptions, listener: ProviderListener): ProviderSession {
    const executable = this.#options.executable();
    if (executable === null) {
      return closedSession(listener, MISSING_EXECUTABLE);
    }
    if (!(this.#options.directoryExists ?? isDirectory)(options.cwd)) {
      return closedSession(listener, missingDirectory(options.cwd));
    }
    if (options.resume !== null) {
      this.#placeSession(options.resume, options.cwd);
    }
    const inbox = new Inbox();
    const meter = new TokenMeter();
    let interrupting = false;
    const transcript = new ClaudeTranscript((update) => listener.update(update), {
      source: 'live',
      newId: this.#options.newId,
    });
    const compaction = new ClaudeCompaction(listener, this.#options.newId);
    const background = new ClaudeBackground(transcript, listener, () => (this.#options.now ?? Date.now)());
    const canUseTool: CanUseTool = async (toolName, input, extra) => {
      options.mirror?.permission({
        requestId: extra.requestId ?? extra.toolUseID,
        toolUseId: extra.toolUseID,
        toolName,
        input,
        suggestions: extra.suggestions ?? null,
        title: extra.title ?? null,
        displayName: extra.displayName ?? null,
        description: extra.description ?? null,
      });
      const questions = toolName === ASK_USER_QUESTION ? parseQuestions(input) : null;
      if (questions !== null) {
        const answer = await listener.question(
          { requestId: extra.requestId ?? extra.toolUseID, toolUseId: extra.toolUseID, questions },
          extra.signal,
        );
        return answer.kind === 'declined'
          ? { behavior: 'deny', message: DECLINED }
          : { behavior: 'allow', updatedInput: { ...input, answers: answer.answers } };
      }
      const answer = await listener.permission(
        {
          requestId: extra.requestId ?? extra.toolUseID,
          toolUseId: extra.toolUseID,
          toolName,
          title: extra.title ?? toolName,
          description: extra.description ?? extra.decisionReason ?? null,
          canAlwaysAllow: extra.suppressAlwaysAllowRule !== true && (extra.suggestions?.length ?? 0) > 0,
          defaultToNo: extra.defaultToNo === true,
        },
        extra.signal,
      );
      return permissionResult(answer, input, extra.suggestions);
    };
    let session: ReturnType<typeof query>;
    try {
      session = this.#query({
        prompt: inbox,
        options: {
          cwd: options.cwd,
          ...(options.resume === null ? {} : { resume: options.resume }),
          ...(options.resume !== null && options.forkAt !== null
            ? { forkSession: true, resumeSessionAt: options.forkAt }
            : {}),
          enableFileCheckpointing: true,
          ...(options.model === null ? {} : { model: options.model }),
          ...(options.effort === null ? {} : { effort: options.effort }),
          permissionMode: options.permissionMode,
          allowDangerouslySkipPermissions: true,
          includePartialMessages: true,
          promptSuggestions: true,
          settingSources: ['user', 'project', 'local'],
          extraArgs: { chrome: null },
          systemPrompt:
            options.instructions === null
              ? { type: 'preset', preset: 'claude_code' }
              : { type: 'preset', preset: 'claude_code', append: options.instructions },
          pathToClaudeCodeExecutable: executable,
          env: { ...this.#options.env, ...options.env },
          canUseTool,
          ...toolServers(options.tools),
          allowedTools: [
            ...options.tools.filter((agentTool) => agentTool.readOnly).map((agentTool) => mcpToolName(agentTool.name)),
            ...options.allowedTools,
          ],
          ...(options.deniedTools.length === 0 ? {} : { disallowedTools: [...options.deniedTools] }),
        },
      });
    } catch (error) {
      return closedSession(listener, messageOf(error));
    }

    let changedCommands: unknown = null;
    const refresh = (): void => {
      void Promise.all([
        session.initializationResult(),
        readSettings(session),
        session.getContextUsage({ detail: 'summary' }),
      ]).then(
        ([initialization, settings, contextUsage]) => {
          const agent = agentSettingsOf({
            initialization:
              changedCommands === null ? initialization : { ...initialization, commands: changedCommands },
            settings,
            contextUsage,
          });
          const usage = contextUsageOf(contextUsage);
          if (agent !== null) {
            listener.configured(agent);
          }
          if (usage !== null) {
            listener.context(usage);
          }
        },
        () => undefined,
      );
    };
    refresh();

    const run = async (): Promise<void> => {
      for await (const message of session) {
        options.mirror?.message(message);
        compaction.consume(message, interrupting);
        if (background.consume(message)) {
          continue;
        }
        if (message.type === 'system' && message.subtype === 'init') {
          listener.started({ sessionId: message.session_id, model: message.model ?? null });
        } else if (message.type === 'system' && message.subtype === 'commands_changed') {
          changedCommands = message.commands;
          refresh();
        } else if (message.type === 'conversation_reset') {
          meter.clear();
          listener.tokens(meter.total());
          listener.reset();
        } else if (message.type === 'rate_limit_event') {
          for (const window of rateLimitWindows(message.rate_limit_info)) {
            listener.rateLimit(window);
          }
        } else if (
          message.type === 'system' &&
          message.subtype === 'hook_response' &&
          message.hook_event === 'SessionStart' &&
          message.outcome === 'success'
        ) {
          const reminder = hookSystemMessage(message.stdout);
          if (reminder !== null) {
            listener.reminder(reminder);
          }
        } else if (message.type === 'prompt_suggestion') {
          const suggestion = message.suggestion.trim();
          if (suggestion !== '') {
            listener.suggestion(suggestion);
          }
        } else if (message.type === 'result') {
          background.turnEnded();
          const tokens = meter.total();
          meter.clear();
          if (message.subtype === 'success') {
            listener.turnEnded({ kind: 'completed' }, tokens);
          } else if (interrupting) {
            listener.turnEnded({ kind: 'interrupted' }, tokens);
          } else {
            listener.turnEnded(
              {
                kind: 'failed',
                message: 'errors' in message && message.errors.length > 0 ? message.errors.join('\n') : message.subtype,
              },
              tokens,
            );
          }
          interrupting = false;
          refresh();
        } else {
          if (meter.add(message)) {
            listener.tokens(meter.total());
          }
          transcript.consume(message);
        }
      }
    };
    void run().then(
      () => {
        background.closed();
        listener.closed(null);
      },
      (error: unknown) => {
        background.closed();
        listener.closed(messageOf(error));
      },
    );

    return {
      prompt: (prompt, messageId, delivery) => {
        if (!isUuid(messageId)) {
          throw new Error(`the message id ${messageId} is not a UUID`);
        }
        background.prompted();
        inbox.push(prompt, messageId, delivery);
      },
      rewindFiles: async (messageId, dryRun): Promise<FileRewind> => {
        const result = await session.rewindFiles(messageId, { dryRun });
        return {
          canRewind: result.canRewind,
          error: result.error ?? null,
          filesChanged: result.filesChanged ?? [],
          insertions: result.insertions ?? 0,
          deletions: result.deletions ?? 0,
        };
      },
      interrupt: async () => {
        interrupting = true;
        await session.interrupt();
      },
      setModel: async (model) => {
        await session.setModel(model ?? undefined);
        refresh();
      },
      setEffort: async (effort: EffortLevel | null) => {
        await session.applyFlagSettings({ effortLevel: effort });
        refresh();
      },
      setPermissionMode: async (mode) => {
        await session.setPermissionMode(mode);
      },
      mcpServers: async () => (await session.mcpServerStatus()).map(mcpServerOf),
      toggleMcp: async (name, enabled) => {
        await session.toggleMcpServer(name, enabled);
      },
      reconnectMcp: async (name) => {
        await session.reconnectMcpServer(name);
      },
      signInMcp: (name) => startMcpSignIn(session, name),
      close: () => {
        inbox.close();
        session.close();
      },
    };
  }

  listSessions(directory: string): Promise<ProviderSessionInfo[]> {
    return this.#transcripts.sessions(directory);
  }

  listSessionsIn(folder: string): Promise<FolderSessionInfo[]> {
    return this.#transcripts.sessionsIn(folder);
  }

  sessionInfo(sessionId: string, directory: string): Promise<ProviderSessionInfo | null> {
    return this.#transcripts.session(sessionId, directory);
  }

  async history(sessionId: string, directory: string, upTo: string | null): Promise<ProviderHistory> {
    const [messages, subagents, notifications] = await Promise.all([
      this.#transcripts.messages(sessionId, directory),
      this.#transcripts.subagents(sessionId, directory),
      this.#transcripts.notifications(sessionId, directory),
    ]);
    return buildHistory(messages, subagents, { upTo, newId: this.#options.newId, notifications });
  }

  async latestForkPoint(sessionId: string, directory: string): Promise<string | null> {
    const messages = await this.#transcripts.messages(sessionId, directory);
    const last = messages.findLast(
      (message) => typeof message === 'object' && message !== null && 'type' in message && message.type === 'assistant',
    );
    return last === undefined ? null : uuidOf(last);
  }

  async forkPoint(sessionId: string, directory: string, messageId: string): Promise<string | null> {
    const messages = await this.#transcripts.messages(sessionId, directory);
    const position = messages.findIndex((message) => uuidOf(message) === messageId);
    if (position === -1) {
      throw new ForkPointMissingError(`the message ${messageId} is not in this session`);
    }
    return position === 0 ? null : uuidOf(messages[position - 1]);
  }
}
