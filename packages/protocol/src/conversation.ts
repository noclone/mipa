import { z } from 'zod';
import { ConversationId } from './layout';
import { EffortLevel } from './model';
import { AbsolutePath, ImageMediaType } from './primitives';

export { ImageMediaType };

export const MAX_TOOL_OUTPUT_LENGTH = 20_000;

const ParentToolUseId = z.string().min(1).nullable();

export const ToolImageInfo = z.object({ mediaType: ImageMediaType, bytes: z.number().int().nonnegative() });
export type ToolImageInfo = z.infer<typeof ToolImageInfo>;

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS_DATA_LENGTH = 12_000_000;

export const PromptAttachment = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('image'),
    name: z.string().min(1),
    mediaType: ImageMediaType,
    data: z
      .base64()
      .min(1)
      .max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
  }),
  z.object({ kind: z.literal('file'), path: AbsolutePath }),
]);
export type PromptAttachment = z.infer<typeof PromptAttachment>;

export const UserAttachment = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('image'),
    name: z.string().nullable(),
    mediaType: ImageMediaType,
    bytes: z.number().int().nonnegative(),
  }),
  z.object({ kind: z.literal('file'), path: z.string().min(1) }),
]);
export type UserAttachment = z.infer<typeof UserAttachment>;

export const QuestionOption = z.object({
  label: z.string().min(1),
  description: z.string(),
  preview: z.string().nullable(),
});
export type QuestionOption = z.infer<typeof QuestionOption>;

export const Question = z.object({
  question: z.string().min(1),
  header: z.string(),
  options: z.array(QuestionOption).min(1),
  multiSelect: z.boolean(),
});
export type Question = z.infer<typeof Question>;

export const QuestionAnswers = z.record(z.string(), z.string().trim().min(1));
export type QuestionAnswers = z.infer<typeof QuestionAnswers>;

const TokenCount = z.number().int().nonnegative();

export const TokenUsage = z.object({
  input: TokenCount,
  cacheCreation: TokenCount,
  cacheRead: TokenCount,
  output: TokenCount,
});
export type TokenUsage = z.infer<typeof TokenUsage>;

export const TurnOutcomeKind = z.enum(['completed', 'interrupted', 'failed']);
export type TurnOutcomeKind = z.infer<typeof TurnOutcomeKind>;

const Timestamp = z.number().int().nonnegative();

export const BackgroundRunStatus = z.enum(['running', 'completed', 'failed', 'stopped']);
export type BackgroundRunStatus = z.infer<typeof BackgroundRunStatus>;

export const BackgroundRun = z.object({
  status: BackgroundRunStatus,
  summary: z.string().nullable(),
});
export type BackgroundRun = z.infer<typeof BackgroundRun>;

export const BackgroundTaskKind = z.enum(['agent', 'command', 'other']);
export type BackgroundTaskKind = z.infer<typeof BackgroundTaskKind>;

export const BackgroundTask = z.object({
  id: z.string().min(1),
  kind: BackgroundTaskKind,
  label: z.string(),
  toolUseId: z.string().min(1).nullable(),
});
export type BackgroundTask = z.infer<typeof BackgroundTask>;

export const ClipboardEntry = z.object({
  id: z.string().regex(/^\d+-\d+$/),
  at: Timestamp,
  preview: z.string(),
  length: z.number().int().nonnegative(),
});
export type ClipboardEntry = z.infer<typeof ClipboardEntry>;

export const ConversationItem = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('user'),
    id: z.string().min(1),
    text: z.string(),
    at: Timestamp.nullable(),
    attachments: z.array(UserAttachment),
  }),
  z.object({
    kind: z.literal('assistant'),
    id: z.string().min(1),
    parentToolUseId: ParentToolUseId,
    text: z.string(),
  }),
  z.object({
    kind: z.literal('thinking'),
    id: z.string().min(1),
    parentToolUseId: ParentToolUseId,
    text: z.string(),
  }),
  z.object({
    kind: z.literal('tool'),
    id: z.string().min(1),
    parentToolUseId: ParentToolUseId,
    name: z.string().min(1),
    input: z.unknown(),
    status: z.enum(['running', 'completed', 'failed']),
    output: z.string().max(MAX_TOOL_OUTPUT_LENGTH).nullable(),
    images: z.array(ToolImageInfo),
    background: BackgroundRun.nullable(),
  }),
  z.object({
    kind: z.literal('permission'),
    id: z.string().min(1),
    toolUseId: z.string().min(1),
    toolName: z.string().min(1),
    title: z.string(),
    description: z.string().nullable(),
    canAlwaysAllow: z.boolean(),
    defaultToNo: z.boolean(),
    decision: z.enum(['allow', 'allowAlways', 'deny', 'cancelled']).nullable(),
  }),
  z.object({
    kind: z.literal('question'),
    id: z.string().min(1),
    toolUseId: z.string().min(1),
    questions: z.array(Question).min(1),
    answers: QuestionAnswers.nullable(),
    decision: z.enum(['answered', 'declined', 'cancelled']).nullable(),
  }),
  z.object({ kind: z.literal('compaction'), id: z.string().min(1) }),
  z.object({
    kind: z.literal('task'),
    id: z.string().min(1),
    toolUseId: z.string().min(1).nullable(),
    status: BackgroundRunStatus.exclude(['running']),
    summary: z.string(),
    at: Timestamp.nullable(),
  }),
  z.object({
    kind: z.literal('notice'),
    id: z.string().min(1),
    level: z.enum(['info', 'status', 'error']),
    text: z.string(),
  }),
  z.object({ kind: z.literal('interrupted'), id: z.string().min(1), text: z.string(), continuable: z.boolean() }),
  z.object({
    kind: z.literal('clipboard'),
    id: z.string().min(1),
    entryId: z.string().regex(/^\d+-\d+$/),
    at: Timestamp,
    preview: z.string(),
    length: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal('turn'),
    id: z.string().min(1),
    outcome: TurnOutcomeKind,
    startedAt: Timestamp.nullable(),
    endedAt: Timestamp.nullable(),
    tokens: TokenUsage,
  }),
]);
export type ConversationItem = z.infer<typeof ConversationItem>;

export const QueuedMessage = z.object({
  id: z.string().min(1),
  text: z.string(),
  attachments: z.array(UserAttachment),
  at: Timestamp,
});
export type QueuedMessage = z.infer<typeof QueuedMessage>;

export const QueuePause = z.enum(['stopped', 'failed', 'restarted']);
export type QueuePause = z.infer<typeof QueuePause>;

export const MessageQueue = z.object({
  messages: z.array(QueuedMessage),
  pause: QueuePause.nullable(),
  editing: z.string().min(1).nullable(),
});
export type MessageQueue = z.infer<typeof MessageQueue>;

export const EMPTY_QUEUE: MessageQueue = { messages: [], pause: null, editing: null };

export const ConversationUpdate = z.discriminatedUnion('type', [
  z.object({ type: z.literal('item'), item: ConversationItem }),
  z.object({ type: z.literal('queue'), queue: MessageQueue }),
  z.object({ type: z.literal('textDelta'), itemId: z.string().min(1), text: z.string() }),
  z.object({ type: z.literal('reset'), items: z.array(ConversationItem) }),
]);
export type ConversationUpdate = z.infer<typeof ConversationUpdate>;

export const ConversationActivity = z.enum(['idle', 'starting', 'running', 'waiting']);
export type ConversationActivity = z.infer<typeof ConversationActivity>;

export const ContextUsage = z.object({
  used: z.number().int().nonnegative(),
  window: z.number().int().positive(),
});
export type ContextUsage = z.infer<typeof ContextUsage>;

export const ModelChoice = z.object({
  value: z.string().min(1),
  resolved: z.string().min(1),
  label: z.string().min(1),
});
export type ModelChoice = z.infer<typeof ModelChoice>;

export const McpServerState = z.enum(['connected', 'failed', 'needsAuth', 'pending', 'disabled']);
export type McpServerState = z.infer<typeof McpServerState>;

export const McpServer = z.object({
  name: z.string().min(1),
  state: McpServerState,
  error: z.string().nullable(),
  toolCount: z.number().int().nonnegative(),
  source: z.string().nullable(),
});
export type McpServer = z.infer<typeof McpServer>;

export const ForkPlacement = z.enum(['tab', 'right']);
export type ForkPlacement = z.infer<typeof ForkPlacement>;

export const AgentCommand = z.object({
  name: z.string().min(1),
  description: z.string(),
  argumentHint: z.string(),
  aliases: z.array(z.string().min(1)),
  builtin: z.boolean(),
});
export type AgentCommand = z.infer<typeof AgentCommand>;

export const AgentSettings = z.object({
  model: z.string().min(1),
  label: z.string().min(1),
  effort: EffortLevel.nullable(),
  efforts: z.array(EffortLevel),
  models: z.array(ModelChoice),
  commands: z.array(AgentCommand),
});
export type AgentSettings = z.infer<typeof AgentSettings>;

export const SessionReminder = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
});
export type SessionReminder = z.infer<typeof SessionReminder>;

export const RemoteControlState = z.enum(['connecting', 'online', 'needsLogin', 'replaced', 'failed']);
export type RemoteControlState = z.infer<typeof RemoteControlState>;

export const RemoteControlStatus = z.object({
  state: RemoteControlState,
  error: z.string().min(1).nullable(),
});
export type RemoteControlStatus = z.infer<typeof RemoteControlStatus>;

export const ConversationStatus = z.object({
  activity: ConversationActivity,
  attention: z.boolean(),
  headline: z.string().nullable(),
  context: ContextUsage.nullable(),
  agent: AgentSettings.nullable(),
  clipboard: ClipboardEntry.nullable(),
  reminder: SessionReminder.nullable(),
  suggestion: z.string().min(1).nullable(),
  tokens: TokenUsage.nullable(),
  background: z.array(BackgroundTask),
  remoteControl: RemoteControlStatus.nullable(),
  compactingSince: Timestamp.nullable(),
});
export type ConversationStatus = z.infer<typeof ConversationStatus>;

export const PermissionAnswer = z.enum(['allow', 'allowAlways', 'deny']);
export type PermissionAnswer = z.infer<typeof PermissionAnswer>;

export const QuestionAnswer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('answered'), answers: QuestionAnswers }),
  z.object({ kind: z.literal('declined') }),
]);
export type QuestionAnswer = z.infer<typeof QuestionAnswer>;

export const RewindFilesPreview = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    filesChanged: z.array(z.string()),
    insertions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
  }),
  z.object({ available: z.literal(false), reason: z.string() }),
]);
export type RewindFilesPreview = z.infer<typeof RewindFilesPreview>;

export const RestartAgentState = z.enum(['stopped', 'resuming', 'resumed', 'needsYou', 'failed']);
export type RestartAgentState = z.infer<typeof RestartAgentState>;

export const RestartAgent = z.object({
  conversationId: ConversationId,
  name: z.string(),
  cause: z.enum(['quit', 'crash', 'reboot']),
  stoppedAt: Timestamp,
  state: RestartAgentState,
  activity: z.array(z.string()),
  failure: z.string().nullable(),
});
export type RestartAgent = z.infer<typeof RestartAgent>;

export const RestartReport = z.object({
  automatic: z.boolean(),
  agents: z.array(RestartAgent),
});
export type RestartReport = z.infer<typeof RestartReport>;

export const EMPTY_RESTART_REPORT: RestartReport = { automatic: false, agents: [] };

export const UsageWindowKind = z.enum(['session', 'weekly']);
export type UsageWindowKind = z.infer<typeof UsageWindowKind>;

export const UsageWindow = z.object({
  kind: UsageWindowKind,
  usedPercent: z.number().min(0).max(100),
  resetsAt: Timestamp.nullable(),
  updatedAt: Timestamp,
});
export type UsageWindow = z.infer<typeof UsageWindow>;

export const ClaudeUsage = z.object({ windows: z.array(UsageWindow) });
export type ClaudeUsage = z.infer<typeof ClaudeUsage>;

export const EMPTY_USAGE: ClaudeUsage = { windows: [] };
