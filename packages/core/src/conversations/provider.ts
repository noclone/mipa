import type {
  AgentSettings,
  BackgroundTask,
  ContextUsage,
  ConversationItem,
  ConversationUpdate,
  EffortLevel,
  ImageMediaType,
  McpServer,
  PermissionAnswer,
  PermissionMode,
  PromptAttachment,
  Question,
  QuestionAnswer,
  TokenUsage,
} from '@mipa/protocol';
import type { AgentTool } from './agent-tools';

export interface PermissionRequest {
  readonly requestId: string;
  readonly toolUseId: string;
  readonly toolName: string;
  readonly title: string;
  readonly description: string | null;
  readonly canAlwaysAllow: boolean;
  readonly defaultToNo: boolean;
}

export interface QuestionRequest {
  readonly requestId: string;
  readonly toolUseId: string;
  readonly questions: readonly Question[];
}

export interface ProviderSessionInfo {
  readonly sessionId: string;
  readonly title: string;
  readonly lastActiveAt: number;
}

export interface FolderSessionInfo extends ProviderSessionInfo {
  readonly directory: string;
}

export type TurnOutcome =
  | { readonly kind: 'completed' }
  | { readonly kind: 'interrupted' }
  | { readonly kind: 'failed'; readonly message: string };

export interface ItemImage {
  readonly mediaType: ImageMediaType;
  readonly data: string;
}

export type ProviderUpdate =
  | ConversationUpdate
  | { readonly type: 'images'; readonly itemId: string; readonly images: readonly ItemImage[] };

export interface ProviderHistory {
  readonly items: readonly ConversationItem[];
  readonly images: ReadonlyMap<string, readonly ItemImage[]>;
}

export interface Prompt {
  readonly text: string;
  readonly attachments: readonly PromptAttachment[];
  readonly remoteAttachments?: readonly unknown[];
}

export type PromptDelivery = 'turn' | 'steer';

export interface MirroredPermission {
  readonly requestId: string;
  readonly toolUseId: string;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly suggestions: readonly unknown[] | null;
  readonly title: string | null;
  readonly displayName: string | null;
  readonly description: string | null;
}

export interface SessionMirror {
  message(message: unknown): void;
  permission(request: MirroredPermission): void;
}

export interface ProviderListener {
  started(info: { readonly sessionId: string; readonly model: string | null }): void;
  update(update: ProviderUpdate): void;
  permission(request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
  question(request: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer>;
  configured(settings: AgentSettings): void;
  context(usage: ContextUsage): void;
  tokens(usage: TokenUsage): void;
  turnEnded(outcome: TurnOutcome, tokens: TokenUsage): void;
  reset(): void;
  backgroundTasks(tasks: readonly BackgroundTask[]): void;
  turnStarted(): void;
  rateLimit(window: RateLimitWindow): void;
  reminder(text: string): void;
  suggestion(text: string): void;
  compacting(active: boolean): void;
  closed(error: string | null): void;
}

export interface ProviderSessionOptions {
  readonly cwd: string;
  readonly resume: string | null;
  readonly forkAt: string | null;
  readonly model: string | null;
  readonly effort: EffortLevel | null;
  readonly permissionMode: PermissionMode;
  readonly tools: readonly AgentTool[];
  readonly env: Readonly<Record<string, string>>;
  readonly instructions: string | null;
  readonly allowedTools: readonly string[];
  readonly deniedTools: readonly string[];
  readonly mirror: SessionMirror | null;
}

export interface RateLimitWindow {
  readonly kind: 'session' | 'weekly';
  readonly usedPercent: number;
  readonly resetsAt: number | null;
}

export interface FileRewind {
  readonly canRewind: boolean;
  readonly error: string | null;
  readonly filesChanged: readonly string[];
  readonly insertions: number;
  readonly deletions: number;
}

export interface ProviderSession {
  prompt(prompt: Prompt, messageId: string, delivery: PromptDelivery): void;
  rewindFiles(messageId: string, dryRun: boolean): Promise<FileRewind>;
  interrupt(): Promise<void>;
  setModel(model: string | null): Promise<void>;
  setEffort(effort: EffortLevel | null): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  mcpServers(): Promise<McpServer[]>;
  toggleMcp(name: string, enabled: boolean): Promise<void>;
  reconnectMcp(name: string): Promise<void>;
  signInMcp(name: string): Promise<string | null>;
  close(): void;
}

export interface AgentProvider {
  open(options: ProviderSessionOptions, listener: ProviderListener): ProviderSession;
  history(sessionId: string, directory: string, upTo: string | null): Promise<ProviderHistory>;
  forkPoint(sessionId: string, directory: string, messageId: string): Promise<string | null>;
  latestForkPoint(sessionId: string, directory: string): Promise<string | null>;
  listSessions(directory: string): Promise<ProviderSessionInfo[]>;
  listSessionsIn(folder: string): Promise<FolderSessionInfo[]>;
  sessionInfo(sessionId: string, directory: string): Promise<ProviderSessionInfo | null>;
}
