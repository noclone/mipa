import { availableParallelism } from 'node:os';
import path from 'node:path';
import {
  agentOfProject,
  type ClaudeUsage,
  type ClipboardEntry,
  type Conversation,
  type ConversationId,
  ConversationId as ConversationIdSchema,
  type ConversationItem,
  type ConversationStatus,
  type ConversationUpdate,
  type EffortLevel,
  type ExternalSession,
  type ForkPlacement,
  layoutConversationIds,
  MAX_ATTACHMENTS_DATA_LENGTH,
  type McpServer,
  type MessageQueue,
  type PaneId,
  type PermissionAnswer,
  type PermissionMode,
  type Project,
  type ProjectId,
  permissionModeOfProject,
  type Question,
  type QuestionAnswer,
  type QueuePause,
  type RemoteControlStatus,
  type RestartReport,
  type RewindFilesPreview,
  type TokenUsage,
  type UsageWindow,
  type WorkspaceState,
} from '@mipa/protocol';
import { requireConversation } from '../conversation-commands';
import { CommandError } from '../errors';
import { placeConversation } from '../fork-placement';
import { requireProject } from '../tabs';
import type { Workspace } from '../workspace';
import type { AgentTool } from './agent-tools';
import type { ClipboardLog } from './clipboard-log';
import { failedHeadline, finishedHeadline, waitingHeadline } from './headline';
import {
  CONTINUE_FAILED,
  CONTINUE_REFUSED,
  CONTINUED,
  continuationPrompt,
  machineLabel,
  NOT_INTERRUPTED,
  stopNotice,
} from './interruption-texts';
import type { Interrupted, InterruptionLog } from './interruptions';
import { promptAttachments } from './prompt-content';
import type {
  AgentProvider,
  FileRewind,
  ItemImage,
  PermissionRequest,
  Prompt,
  PromptDelivery,
  ProviderListener,
  ProviderSession,
  ProviderSessionOptions,
  ProviderUpdate,
  QuestionRequest,
  TurnOutcome,
} from './provider';
import { QueuedMessageStore, type StoredMessage } from './queued-messages';
import type { RemoteControlHub } from './remote-control-hub';
import { needsPerson, RESUME_FAILED, restartAgent, withAgent } from './restart-report';

export interface ConversationClient {
  send(conversationId: ConversationId, update: ConversationUpdate): void;
}

export interface ConversationSnapshot {
  readonly items: ConversationItem[];
  readonly status: ConversationStatus;
  readonly queue: MessageQueue;
}

export type ConversationStatusListener = (conversationId: ConversationId, status: ConversationStatus | null) => void;

export type RestartListener = (report: RestartReport) => void;

export type UsageListener = (usage: ClaudeUsage) => void;

export interface ConversationService {
  attach(conversationId: ConversationId, client: ConversationClient): Promise<ConversationSnapshot>;
  detach(conversationId: ConversationId, client: ConversationClient): void;
  detachAll(client: ConversationClient): void;
  prompt(conversationId: ConversationId, prompt: Prompt, steer?: boolean): Promise<void>;
  queueSend(conversationId: ConversationId, messageId: string): Promise<void>;
  queueSendAll(conversationId: ConversationId): Promise<void>;
  queueEditing(conversationId: ConversationId, messageId: string | null, client: ConversationClient): Promise<void>;
  queueEdit(conversationId: ConversationId, messageId: string, text: string): Promise<void>;
  queueDelete(conversationId: ConversationId, messageId: string): Promise<void>;
  queueMove(conversationId: ConversationId, messageId: string, beforeId: string | null): Promise<void>;
  queueResume(conversationId: ConversationId): Promise<void>;
  queueClear(conversationId: ConversationId): Promise<void>;
  interrupt(conversationId: ConversationId): Promise<void>;
  continueInterrupted(conversationId: ConversationId): Promise<void>;
  restartReport(): RestartReport;
  usage(): ClaudeUsage;
  subscribeUsage(listener: UsageListener): () => void;
  clipboard(conversationId: ConversationId): Promise<ClipboardEntry[]>;
  clipboardText(conversationId: ConversationId, entryId: string): Promise<string | null>;
  dismissReminder(conversationId: ConversationId): void;
  subscribeRestart(listener: RestartListener): () => void;
  resumeAfterRestart(conversationIds: readonly ConversationId[]): Promise<void>;
  dismissRestart(conversationIds: readonly ConversationId[]): void;
  answerPermission(conversationId: ConversationId, requestId: string, answer: PermissionAnswer): void;
  answerQuestion(conversationId: ConversationId, requestId: string, answer: QuestionAnswer): void;
  listExternal(): Promise<ExternalSession[]>;
  importSession(
    projectId: ProjectId,
    sessionId: string,
    paneId?: PaneId,
  ): Promise<{ conversationId: ConversationId; paneId: PaneId }>;
  setModel(conversationId: ConversationId, model: string | null): Promise<void>;
  setEffort(conversationId: ConversationId, effort: EffortLevel | null): Promise<void>;
  setPermissionMode(conversationId: ConversationId, mode: PermissionMode): Promise<void>;
  setRemoteControl(conversationId: ConversationId, enabled: boolean): Promise<void>;
  markSeen(conversationId: ConversationId): void;
  image(conversationId: ConversationId, itemId: string, index: number): ItemImage;
  rewindPreview(conversationId: ConversationId, messageId: string): Promise<RewindFilesPreview>;
  rewind(conversationId: ConversationId, messageId: string, scope: RewindScope): Promise<{ text: string | null }>;
  fork(
    conversationId: ConversationId,
    placement: ForkPlacement,
    prompt: string | null,
  ): Promise<{ conversationId: ConversationId }>;
  mcpServers(conversationId: ConversationId): Promise<McpServer[] | null>;
  mcpToggle(conversationId: ConversationId, name: string, enabled: boolean): Promise<void>;
  mcpReconnect(conversationId: ConversationId, name: string): Promise<void>;
  mcpSignIn(conversationId: ConversationId, name: string): Promise<string | null>;
  statuses(): ReadonlyMap<ConversationId, ConversationStatus>;
  subscribeStatus(listener: ConversationStatusListener): () => void;
}

export interface RewindScope {
  readonly conversation: boolean;
  readonly files: boolean;
}

export interface ConversationManagerOptions {
  readonly provider: AgentProvider;
  tools?(conversationId: ConversationId): readonly AgentTool[];
  newId(): string;
  now(): number;
  readonly interruptions?: InterruptionLog;
  readonly clipboard?: ClipboardLog;
  sessionEnv?(conversationId: ConversationId): Readonly<Record<string, string>>;
  readonly machine?: string;
  readonly maxConcurrentResumes?: number;
  beforePrompt?(conversationId: ConversationId, text: string): Promise<void> | null;
  readonly remoteControl?: RemoteControlHub;
  readonly queue?: QueuedMessageStore;
  worktreesFolder?(projectId: ProjectId): Promise<string | null>;
}

const START_WAIT_MS = 60_000;

export const SUMMARY_LENGTH = 200;

export const NO_RESPONSE_TO_FORK = 'There’s no response to fork yet.';
export const FORK_WHILE_REPLYING = 'Can’t fork while Claude is replying. Run /fork again when it finishes.';
export const SESSION_NOT_RUNNING = 'Connect when you send your next message';
export const QUEUED_MESSAGE_GONE = 'This queued message was already sent or deleted.';
export const QUEUED_COMMAND_WAITS = 'Queued slash commands wait for the agent to finish.';
export const SEND_ALL_WORKING = 'Wait for the agent to finish before sending the queue.';
export const SEND_ALL_EDITING = 'Finish editing the queued message before sending the queue.';
export const SEND_ALL_COMMAND = 'Queued slash commands must be sent on their own.';
export const SEND_ALL_LIMITS = 'The queued messages exceed the limits for one message.';
export const SEND_ALL_SINGLE = 'There is only one queued message to send.';

const IMAGE_REFERENCE = /\[Image #(\d+)\]/g;

export const isSlashCommand = (text: string): boolean => /^\/\S/.test(text.trimStart());

const imageCount = (message: StoredMessage): number =>
  message.attachments.filter((attachment) => attachment.kind === 'image').length;

export const combinedQueue = (messages: readonly StoredMessage[]): Prompt => {
  let offset = 0;
  const parts = messages.map((message, index) => {
    const shift = offset;
    offset += imageCount(message);
    const text = message.text.replace(
      IMAGE_REFERENCE,
      (_match, number: string) => `[Image #${Number(number) + shift}]`,
    );
    return `${index === 0 ? '' : '\n\n---\n\n'}Queued #${index + 1}\n\n${text}`;
  });
  return { text: parts.join(''), attachments: messages.flatMap((message) => message.attachments) };
};

interface QueueEditor {
  readonly messageId: string;
  readonly client: ConversationClient;
}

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

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const summaryOf = (text: string): string | null => {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  if (line.length === 0) {
    return null;
  }
  return line.length > SUMMARY_LENGTH ? `${line.slice(0, SUMMARY_LENGTH - 1)}…` : line;
};

const shownConversations = (state: WorkspaceState): Set<ConversationId> =>
  new Set(state.projects.flatMap((project) => project.tabs.flatMap((tab) => layoutConversationIds(tab.root))));

const visibleConversations = (state: WorkspaceState): Set<ConversationId> => {
  const project = state.projects.find((candidate) => candidate.id === state.activeProjectId);
  const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
  return new Set(tab === undefined ? [] : layoutConversationIds(tab.root));
};

const sameStatus = (left: ConversationStatus, right: ConversationStatus): boolean =>
  left.activity === right.activity &&
  left.attention === right.attention &&
  left.headline === right.headline &&
  JSON.stringify(left.context) === JSON.stringify(right.context) &&
  JSON.stringify(left.agent) === JSON.stringify(right.agent) &&
  left.clipboard?.id === right.clipboard?.id &&
  left.reminder?.id === right.reminder?.id &&
  left.suggestion === right.suggestion &&
  JSON.stringify(left.tokens) === JSON.stringify(right.tokens) &&
  JSON.stringify(left.background) === JSON.stringify(right.background) &&
  left.remoteControl?.state === right.remoteControl?.state &&
  left.remoteControl?.error === right.remoteControl?.error &&
  left.compactingSince === right.compactingSince;

const conversationExists = (state: WorkspaceState, conversationId: ConversationId): boolean =>
  state.conversations.some((conversation) => conversation.id === conversationId);

type UserItem = Extract<ConversationItem, { kind: 'user' }>;

const DETACHED_LISTENER: ProviderListener = {
  started: () => undefined,
  configured: () => undefined,
  context: () => undefined,
  tokens: () => undefined,
  update: () => undefined,
  permission: async () => 'deny',
  question: async () => ({ kind: 'declined' }),
  turnEnded: () => undefined,
  reset: () => undefined,
  backgroundTasks: () => undefined,
  turnStarted: () => undefined,
  rateLimit: () => undefined,
  reminder: () => undefined,
  suggestion: () => undefined,
  compacting: () => undefined,
  closed: () => undefined,
};

const FILES_RESTORED = 'Restored the files to how they were before that message.';

type PendingRequest =
  | { readonly kind: 'permission'; resolve(answer: PermissionAnswer): void }
  | { readonly kind: 'question'; readonly questions: readonly Question[]; resolve(answer: QuestionAnswer): void };

interface SessionHandle {
  readonly cwd: string;
  session: ProviderSession | null;
  closing: boolean;
  prompted: boolean;
}

const turnOpening = (items: readonly ConversationItem[]): UserItem | null => {
  let opening: UserItem | null = null;
  for (let position = items.length - 1; position >= 0; position -= 1) {
    const item = items[position];
    if (item?.kind === 'turn') {
      break;
    }
    if (item?.kind === 'user') {
      opening = item;
    }
  }
  return opening;
};

const turnStart = (items: readonly ConversationItem[]): Extract<ConversationItem, { kind: 'user' | 'task' }> | null => {
  let opening: Extract<ConversationItem, { kind: 'user' | 'task' }> | null = null;
  for (let position = items.length - 1; position >= 0; position -= 1) {
    const item = items[position];
    if (item?.kind === 'turn') {
      break;
    }
    if (item?.kind === 'user' || item?.kind === 'task') {
      opening = item;
    }
  }
  return opening;
};

const unansweredQuestions = (questions: readonly Question[], answers: Record<string, string>): string[] => {
  const asked = new Set(questions.map((question) => question.question));
  const missing = questions
    .filter((question) => answers[question.question] === undefined)
    .map((question) => question.question);
  const unknown = Object.keys(answers).filter((question) => !asked.has(question));
  return [...missing, ...unknown];
};

class Runtime {
  readonly id: ConversationId;
  readonly items: ConversationItem[] = [];
  readonly positions = new Map<string, number>();
  readonly images = new Map<string, readonly ItemImage[]>();
  readonly clients = new Set<ConversationClient>();
  readonly pending = new Map<string, PendingRequest>();
  readonly loading: Promise<void>;
  interruptedItem: string | null = null;
  resetInTurn = false;
  leftSession: string | null = null;
  readonly dismissedReminders = new Set<string>();
  reminderPieces: string[] = [];
  reminderSession: SessionHandle | null = null;
  current: SessionHandle | null = null;
  status: ConversationStatus = IDLE;

  constructor(id: ConversationId, load: (runtime: Runtime) => Promise<void>) {
    this.id = id;
    this.loading = load(this);
  }

  item(id: string): ConversationItem | undefined {
    const position = this.positions.get(id);
    return position === undefined ? undefined : this.items[position];
  }

  apply(update: ProviderUpdate): void {
    if (update.type === 'images') {
      this.images.set(update.itemId, update.images);
      return;
    }
    if (update.type === 'queue') {
      for (const client of this.clients) {
        client.send(this.id, update);
      }
      return;
    }
    if (update.type === 'reset') {
      this.items.splice(0, this.items.length, ...update.items);
      this.positions.clear();
      update.items.forEach((item, position) => {
        this.positions.set(item.id, position);
      });
      for (const itemId of [...this.images.keys()]) {
        if (!this.positions.has(itemId)) {
          this.images.delete(itemId);
        }
      }
    } else if (update.type === 'item') {
      const position = this.positions.get(update.item.id);
      if (position === undefined) {
        this.positions.set(update.item.id, this.items.length);
        this.items.push(update.item);
      } else {
        this.items[position] = update.item;
      }
    } else {
      const position = this.positions.get(update.itemId);
      const item = position === undefined ? undefined : this.items[position];
      if (position === undefined || item === undefined || !('text' in item)) {
        return;
      }
      this.items[position] = { ...item, text: item.text + update.text };
    }
    for (const client of this.clients) {
      client.send(this.id, update);
    }
  }
}

export class ConversationManager implements ConversationService {
  readonly #workspace: Workspace;
  readonly #options: ConversationManagerOptions;
  readonly #runtimes = new Map<ConversationId, Runtime>();
  readonly #statusListeners = new Set<ConversationStatusListener>();
  #unsubscribe: (() => void) | null = null;
  #disposed = false;
  readonly #automatic = new Set<ConversationId>();
  readonly #restartListeners = new Set<RestartListener>();
  #restart: RestartReport = { automatic: false, agents: [] };
  readonly #usageListeners = new Set<UsageListener>();
  readonly #usage = new Map<UsageWindow['kind'], UsageWindow>();
  readonly #remoteControl = new Map<ConversationId, RemoteControlStatus>();
  #knownConversations = new Set<ConversationId>();
  #unsubscribeClipboard: (() => void) | null = null;
  readonly #queue: QueuedMessageStore;
  readonly #pauses = new Map<ConversationId, QueuePause>();
  readonly #editors = new Map<ConversationId, QueueEditor>();

  constructor(workspace: Workspace, options: ConversationManagerOptions) {
    this.#workspace = workspace;
    this.#options = options;
    this.#queue = options.queue ?? new QueuedMessageStore(null, { onError: () => undefined });
  }

  start(): void {
    this.#unsubscribe ??= this.#workspace.subscribeCommits((state) => this.#reconcile(state));
    this.#knownConversations = new Set(this.#workspace.state.conversations.map((conversation) => conversation.id));
    this.#unsubscribeClipboard ??=
      this.#options.clipboard?.subscribe((conversationId, entry) => this.#copied(conversationId, entry)) ?? null;
    this.#queue.forget((conversationId) => this.#knownConversations.has(conversationId as ConversationId));
    for (const conversationId of this.#queue.conversations()) {
      this.#pauses.set(conversationId as ConversationId, 'restarted');
    }
    this.#warmVisible(this.#workspace.state);
    this.#resumeInterrupted();
    for (const conversation of this.#workspace.state.conversations) {
      if (conversation.remoteControlSessionId !== null) {
        this.#options.remoteControl?.connect(conversation.id, conversation.remoteControlSessionId, null);
      }
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#unsubscribeClipboard?.();
    this.#unsubscribeClipboard = null;
    for (const runtime of this.#runtimes.values()) {
      this.#cancelRequests(runtime);
      this.#closeSession(runtime);
    }
    this.#runtimes.clear();
    this.#statusListeners.clear();
  }

  async attach(conversationId: ConversationId, client: ConversationClient): Promise<ConversationSnapshot> {
    const runtime = await this.#loaded(conversationId);
    runtime.clients.add(client);
    return { items: [...runtime.items], status: runtime.status, queue: this.#queueOf(conversationId) };
  }

  detach(conversationId: ConversationId, client: ConversationClient): void {
    const runtime = this.#runtimes.get(conversationId);
    if (runtime?.clients.delete(client)) {
      this.#dropEditor(runtime, client);
      this.#releaseIfUnused(runtime);
    }
  }

  detachAll(client: ConversationClient): void {
    for (const runtime of [...this.#runtimes.values()]) {
      if (runtime.clients.delete(client)) {
        this.#dropEditor(runtime, client);
        this.#releaseIfUnused(runtime);
      }
    }
  }

  async prompt(conversationId: ConversationId, prompt: Prompt, steer = false): Promise<void> {
    await this.#prompt(conversationId, prompt, null, steer);
  }

  async promptFromRemote(conversationId: ConversationId, prompt: Prompt, messageId: string): Promise<void> {
    await this.#prompt(conversationId, prompt, messageId, false);
  }

  async #prompt(
    conversationId: ConversationId,
    prompt: Prompt,
    remoteMessageId: string | null,
    steer: boolean,
  ): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    const moving = this.#options.beforePrompt?.(conversationId, prompt.text) ?? null;
    if (moving !== null) {
      await moving;
    }
    const conversation = requireConversation(this.#workspace.state, conversationId);
    if (this.#options.interruptions?.entry(conversationId) !== undefined) {
      this.#options.interruptions.settle(conversationId);
      this.#automatic.delete(conversationId);
      this.#closeInterruption(runtime);
      this.#changeRestart(conversationId, () => null);
    }
    const busy = this.#busy(runtime);
    const waitsInQueue = busy || (this.#queue.messages(conversationId).length > 0 && !this.#pauses.has(conversationId));
    if (remoteMessageId === null && waitsInQueue && !(busy && steer && !isSlashCommand(prompt.text))) {
      this.#enqueue(runtime, prompt);
      this.#drain(runtime);
      return;
    }
    if (!busy) {
      this.#unpause(runtime);
    }
    await this.#send(runtime, conversation, prompt, true, remoteMessageId, busy && steer ? 'steer' : 'turn');
  }

  async queueSend(conversationId: ConversationId, messageId: string): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    const conversation = requireConversation(this.#workspace.state, conversationId);
    const message = this.#queuedMessage(conversationId, messageId);
    const busy = this.#busy(runtime);
    if (busy && isSlashCommand(message.text)) {
      throw new CommandError('conflict', QUEUED_COMMAND_WAITS);
    }
    this.#setQueue(
      runtime,
      this.#queue.messages(conversationId).filter((candidate) => candidate.id !== messageId),
    );
    if (!busy) {
      this.#unpause(runtime);
    }
    await this.#send(
      runtime,
      conversation,
      { text: message.text, attachments: message.attachments },
      true,
      null,
      busy ? 'steer' : 'turn',
      message.id,
    );
  }

  async queueSendAll(conversationId: ConversationId): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    const conversation = requireConversation(this.#workspace.state, conversationId);
    const messages = this.#queue.messages(conversationId);
    if (messages.length < 2) {
      throw new CommandError('conflict', SEND_ALL_SINGLE);
    }
    if (this.#busy(runtime)) {
      throw new CommandError('conflict', SEND_ALL_WORKING);
    }
    if (this.#editors.has(conversationId)) {
      throw new CommandError('conflict', SEND_ALL_EDITING);
    }
    if (messages.some((message) => isSlashCommand(message.text))) {
      throw new CommandError('conflict', SEND_ALL_COMMAND);
    }
    const prompt = combinedQueue(messages);
    const imageData = prompt.attachments.reduce(
      (total, attachment) => total + (attachment.kind === 'image' ? attachment.data.length : 0),
      0,
    );
    if (imageData > MAX_ATTACHMENTS_DATA_LENGTH) {
      throw new CommandError('conflict', SEND_ALL_LIMITS);
    }
    this.#pauses.delete(conversationId);
    this.#setQueue(runtime, []);
    await this.#send(runtime, conversation, prompt, true, null, 'turn');
  }

  async queueEditing(
    conversationId: ConversationId,
    messageId: string | null,
    client: ConversationClient,
  ): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    if (messageId === null) {
      if (this.#editors.delete(conversationId)) {
        this.#publishQueue(runtime);
        this.#drain(runtime);
      }
      return;
    }
    this.#queuedMessage(conversationId, messageId);
    this.#editors.set(conversationId, { messageId, client });
    this.#publishQueue(runtime);
  }

  async queueEdit(conversationId: ConversationId, messageId: string, text: string): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    const message = this.#queuedMessage(conversationId, messageId);
    if (text.trim() === '' && message.attachments.length === 0) {
      throw new CommandError('invalid_params', 'the message is empty');
    }
    if (this.#editors.get(conversationId)?.messageId === messageId) {
      this.#editors.delete(conversationId);
    }
    this.#setQueue(
      runtime,
      this.#queue
        .messages(conversationId)
        .map((candidate) => (candidate.id === messageId ? { ...candidate, text } : candidate)),
    );
    this.#drain(runtime);
  }

  async queueDelete(conversationId: ConversationId, messageId: string): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    this.#queuedMessage(conversationId, messageId);
    if (this.#editors.get(conversationId)?.messageId === messageId) {
      this.#editors.delete(conversationId);
    }
    this.#setQueue(
      runtime,
      this.#queue.messages(conversationId).filter((candidate) => candidate.id !== messageId),
    );
    this.#drain(runtime);
  }

  async queueMove(conversationId: ConversationId, messageId: string, beforeId: string | null): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    const message = this.#queuedMessage(conversationId, messageId);
    if (beforeId === messageId) {
      return;
    }
    if (beforeId !== null) {
      this.#queuedMessage(conversationId, beforeId);
    }
    const others = this.#queue.messages(conversationId).filter((candidate) => candidate.id !== messageId);
    const position = beforeId === null ? others.length : others.findIndex((candidate) => candidate.id === beforeId);
    this.#setQueue(runtime, [...others.slice(0, position), message, ...others.slice(position)]);
    this.#drain(runtime);
  }

  async queueResume(conversationId: ConversationId): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    this.#unpause(runtime);
    this.#drain(runtime);
  }

  async queueClear(conversationId: ConversationId): Promise<void> {
    const runtime = await this.#loaded(conversationId);
    this.#editors.delete(conversationId);
    this.#pauses.delete(conversationId);
    this.#setQueue(runtime, []);
  }

  #busy(runtime: Runtime): boolean {
    return runtime.status.activity !== 'idle';
  }

  #queueOf(conversationId: ConversationId): MessageQueue {
    return {
      messages: this.#queue.messages(conversationId).map((message) => ({
        id: message.id,
        text: message.text,
        attachments: promptAttachments({ text: message.text, attachments: message.attachments }),
        at: message.at,
      })),
      pause: this.#queue.messages(conversationId).length === 0 ? null : (this.#pauses.get(conversationId) ?? null),
      editing: this.#editors.get(conversationId)?.messageId ?? null,
    };
  }

  #queuedMessage(conversationId: ConversationId, messageId: string): StoredMessage {
    const message = this.#queue.messages(conversationId).find((candidate) => candidate.id === messageId);
    if (message === undefined) {
      throw new CommandError('not_found', QUEUED_MESSAGE_GONE);
    }
    return message;
  }

  #publishQueue(runtime: Runtime): void {
    runtime.apply({ type: 'queue', queue: this.#queueOf(runtime.id) });
  }

  #setQueue(runtime: Runtime, messages: readonly StoredMessage[]): void {
    this.#queue.set(runtime.id, messages);
    if (messages.length === 0) {
      this.#pauses.delete(runtime.id);
    }
    const editor = this.#editors.get(runtime.id);
    if (editor !== undefined && !messages.some((message) => message.id === editor.messageId)) {
      this.#editors.delete(runtime.id);
    }
    this.#publishQueue(runtime);
  }

  #enqueue(runtime: Runtime, prompt: Prompt): void {
    this.#setQueue(runtime, [
      ...this.#queue.messages(runtime.id),
      { id: this.#options.newId(), text: prompt.text, attachments: [...prompt.attachments], at: this.#options.now() },
    ]);
  }

  #unpause(runtime: Runtime): void {
    if (this.#pauses.delete(runtime.id)) {
      this.#publishQueue(runtime);
    }
  }

  #pause(runtime: Runtime, reason: QueuePause): void {
    if (this.#queue.messages(runtime.id).length > 0 && this.#pauses.get(runtime.id) !== reason) {
      this.#pauses.set(runtime.id, reason);
      this.#publishQueue(runtime);
    }
  }

  #dropEditor(runtime: Runtime, client: ConversationClient): void {
    if (this.#editors.get(runtime.id)?.client === client) {
      this.#editors.delete(runtime.id);
      this.#publishQueue(runtime);
      this.#drain(runtime);
    }
  }

  #nextQueued(runtime: Runtime): StoredMessage | null {
    const head = this.#queue.messages(runtime.id)[0];
    if (
      head === undefined ||
      this.#pauses.has(runtime.id) ||
      this.#editors.get(runtime.id)?.messageId === head.id ||
      runtime.pending.size > 0 ||
      this.#disposed
    ) {
      return null;
    }
    return head;
  }

  #drain(runtime: Runtime): boolean {
    const next = this.#busy(runtime) ? null : this.#nextQueued(runtime);
    const conversation = this.#workspace.state.conversations.find((candidate) => candidate.id === runtime.id);
    if (next === null || conversation === undefined) {
      return false;
    }
    this.#setQueue(
      runtime,
      this.#queue.messages(runtime.id).filter((candidate) => candidate.id !== next.id),
    );
    void this.#send(
      runtime,
      conversation,
      { text: next.text, attachments: next.attachments },
      true,
      null,
      'turn',
      next.id,
    ).catch(() => undefined);
    return true;
  }

  async continueInterrupted(conversationId: ConversationId): Promise<void> {
    requireConversation(this.#workspace.state, conversationId);
    const entry = this.#options.interruptions?.entry(conversationId);
    if (entry === undefined || this.#automatic.has(conversationId)) {
      throw new CommandError('conflict', NOT_INTERRUPTED);
    }
    this.#changeRestart(conversationId, (agent) => ({ ...agent, state: 'resuming', failure: null }));
    if (!(await this.#continue(entry, false))) {
      throw new CommandError('conflict', CONTINUE_FAILED);
    }
  }

  restartReport(): RestartReport {
    return this.#restart;
  }

  usage(): ClaudeUsage {
    const now = this.#options.now();
    return {
      windows: [...this.#usage.values()].filter((window) => window.resetsAt === null || window.resetsAt > now),
    };
  }

  subscribeUsage(listener: UsageListener): () => void {
    this.#usageListeners.add(listener);
    return () => this.#usageListeners.delete(listener);
  }

  async clipboard(conversationId: ConversationId): Promise<ClipboardEntry[]> {
    requireConversation(this.#workspace.state, conversationId);
    return (await this.#options.clipboard?.entries(conversationId)) ?? [];
  }

  async clipboardText(conversationId: ConversationId, entryId: string): Promise<string | null> {
    requireConversation(this.#workspace.state, conversationId);
    return (await this.#options.clipboard?.text(conversationId, entryId)) ?? null;
  }

  #copied(conversationId: ConversationId, entry: ClipboardEntry): void {
    const runtime = this.#runtimes.get(conversationId);
    if (runtime === undefined) {
      return;
    }
    runtime.apply({
      type: 'item',
      item: {
        kind: 'clipboard',
        id: `clipboard:${entry.id}`,
        entryId: entry.id,
        at: entry.at,
        preview: entry.preview,
        length: entry.length,
      },
    });
    this.#setStatus(runtime, { clipboard: entry });
  }

  #rateLimit(window: { kind: UsageWindow['kind']; usedPercent: number; resetsAt: number | null }): void {
    this.#usage.set(window.kind, { ...window, updatedAt: this.#options.now() });
    const usage = this.usage();
    for (const listener of this.#usageListeners) {
      listener(usage);
    }
  }

  subscribeRestart(listener: RestartListener): () => void {
    this.#restartListeners.add(listener);
    return () => this.#restartListeners.delete(listener);
  }

  async resumeAfterRestart(conversationIds: readonly ConversationId[]): Promise<void> {
    const log = this.#options.interruptions;
    const entries = conversationIds.flatMap((conversationId) => {
      const entry = log?.entry(conversationId);
      return entry === undefined || this.#automatic.has(conversationId) ? [] : [entry];
    });
    for (const entry of entries) {
      this.#changeRestart(entry.conversationId, (agent) => ({ ...agent, state: 'resuming', failure: null }));
    }
    await this.#continueAll(entries, false);
  }

  dismissRestart(conversationIds: readonly ConversationId[]): void {
    for (const conversationId of conversationIds) {
      this.#options.interruptions?.settle(conversationId);
      this.#automatic.delete(conversationId);
      const runtime = this.#runtimes.get(conversationId);
      if (runtime !== undefined) {
        this.#closeInterruption(runtime);
      }
      this.#changeRestart(conversationId, () => null);
    }
  }

  #changeRestart(
    conversationId: string,
    change: (agent: RestartReport['agents'][number]) => RestartReport['agents'][number] | null,
  ): void {
    if (!this.#restart.agents.some((agent) => agent.conversationId === conversationId)) {
      return;
    }
    this.#restart = withAgent(this.#restart, conversationId, change);
    for (const listener of this.#restartListeners) {
      listener(this.#restart);
    }
  }

  async #continueAll(entries: readonly Interrupted[], automatic: boolean): Promise<void> {
    const queue = [...entries];
    const limit = this.#options.maxConcurrentResumes ?? Math.max(1, Math.min(6, availableParallelism()));
    const work = async (): Promise<void> => {
      for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
        await this.#continue(entry, automatic);
      }
    };
    await Promise.all(Array.from({ length: limit }, work));
  }

  async #send(
    runtime: Runtime,
    conversation: Conversation,
    prompt: Prompt,
    names: boolean,
    remoteMessageId: string | null = null,
    delivery: PromptDelivery = 'turn',
    queuedId: string | null = null,
  ): Promise<void> {
    const conversationId = runtime.id;
    const now = this.#options.now();
    const messageId = remoteMessageId ?? queuedId ?? this.#options.newId();
    const images = prompt.attachments.flatMap((attachment) =>
      attachment.kind === 'image' ? [{ mediaType: attachment.mediaType, data: attachment.data }] : [],
    );
    if (images.length > 0) {
      runtime.apply({ type: 'images', itemId: messageId, images });
    }
    runtime.apply({
      type: 'item',
      item: { kind: 'user', id: messageId, text: prompt.text, at: now, attachments: promptAttachments(prompt) },
    });
    const session = this.#sessionFor(runtime, conversation);
    if (remoteMessageId === null) {
      this.#options.remoteControl?.prompted(conversationId, messageId, prompt);
    }
    session.prompt(prompt, messageId, delivery);
    this.#options.interruptions?.turnStarted(conversationId);
    await this.#updateConversation(conversationId, (current) => ({
      ...current,
      summary: current.summary ?? (names ? summaryOf(prompt.text) : null),
      lastActiveAt: now,
    }));
  }

  async interrupt(conversationId: ConversationId): Promise<void> {
    requireConversation(this.#workspace.state, conversationId);
    await this.#runtimes.get(conversationId)?.current?.session?.interrupt();
  }

  answerPermission(conversationId: ConversationId, requestId: string, answer: PermissionAnswer): void {
    const { runtime, pending } = this.#pending(conversationId, requestId, 'permission');
    this.#settle(runtime, requestId, answer);
    pending.resolve(answer);
    this.#resumeIfAnswered(runtime);
  }

  answerQuestion(conversationId: ConversationId, requestId: string, answer: QuestionAnswer): void {
    const { runtime, pending } = this.#pending(conversationId, requestId, 'question');
    if (answer.kind === 'answered') {
      const wrong = unansweredQuestions(pending.questions, answer.answers);
      if (wrong.length > 0) {
        throw new CommandError('invalid_params', `the answers do not match the questions: ${wrong.join(', ')}`);
      }
    }
    this.#settle(runtime, requestId, answer);
    pending.resolve(answer);
    this.#resumeIfAnswered(runtime);
  }

  async listExternal(): Promise<ExternalSession[]> {
    const { projects, conversations } = this.#workspace.state;
    const known = new Set(conversations.map((conversation) => conversation.providerSessionId));
    const lists = await Promise.all(
      projects.map(async (project) =>
        (await this.#externalSessionsOf(project))
          .filter((session) => !known.has(session.sessionId))
          .map((session) => ({ projectId: project.id, ...session })),
      ),
    );
    return lists.flat().sort((left, right) => right.lastActiveAt - left.lastActiveAt);
  }

  async #externalSessionsOf(project: Project): Promise<Omit<ExternalSession, 'projectId'>[]> {
    const own = (await this.#options.provider.listSessions(project.rootPath)).map((session) => ({
      ...session,
      worktree: null,
    }));
    const listed = new Set(own.map((session) => session.sessionId));
    const cleared = (
      await Promise.all(
        this.#workspace.state.conversations
          .filter((conversation) => conversation.projectId === project.id)
          .flatMap((conversation) =>
            conversation.clearedSessionIds
              .filter((sessionId) => !listed.has(sessionId))
              .map((sessionId) => this.#options.provider.sessionInfo(sessionId, conversation.cwd)),
          ),
      )
    )
      .filter((session) => session !== null)
      .map((session) => ({ ...session, worktree: null }));
    const folder = project.worktree === null ? ((await this.#options.worktreesFolder?.(project.id)) ?? null) : null;
    if (folder === null) {
      return [...own, ...cleared];
    }
    const present = new Set(this.#workspace.state.projects.map((candidate) => candidate.rootPath));
    const left = (await this.#options.provider.listSessionsIn(folder))
      .filter((session) => !present.has(session.directory))
      .map(({ directory, ...session }) => ({ ...session, worktree: path.basename(directory) }));
    return [...own, ...cleared, ...left];
  }

  async fork(
    conversationId: ConversationId,
    placement: ForkPlacement,
    prompt: string | null,
  ): Promise<{ conversationId: ConversationId }> {
    const runtime = await this.#loaded(conversationId);
    const source = requireConversation(this.#workspace.state, conversationId);
    const sessionId = source.providerSessionId;
    if (sessionId === null) {
      throw new CommandError('conflict', NO_RESPONSE_TO_FORK);
    }
    const forkAt = await this.#forkPointOf(runtime, source, sessionId);
    const created: Conversation = {
      id: ConversationIdSchema.parse(this.#options.newId()),
      projectId: source.projectId,
      name: `Fork · ${source.name ?? source.summary ?? 'chat'}`,
      summary: source.summary,
      cwd: source.cwd,
      providerSessionId: sessionId,
      forkAt,
      model: source.model,
      effort: source.effort,
      permissionMode: source.permissionMode,
      lastActiveAt: this.#options.now(),
      coordinatorId: null,
      remoteControlSessionId: null,
      clearedSessionIds: [],
    };
    await this.#workspace.update(
      (state) => placeConversation(state, { newId: this.#options.newId }, conversationId, created, placement).events,
    );
    if (prompt !== null) {
      await this.prompt(created.id, { text: prompt, attachments: [] });
    }
    return { conversationId: created.id };
  }

  async #forkPointOf(runtime: Runtime, source: Conversation, sessionId: string): Promise<string> {
    if (runtime.status.activity === 'idle') {
      const point = source.forkAt ?? (await this.#options.provider.latestForkPoint(sessionId, source.cwd));
      if (point === null) {
        throw new CommandError('conflict', NO_RESPONSE_TO_FORK);
      }
      return point;
    }
    const opening = turnOpening(runtime.items);
    const point =
      opening === null
        ? null
        : await this.#options.provider.forkPoint(sessionId, source.cwd, opening.id).catch(() => null);
    if (point === null) {
      throw new CommandError('conflict', FORK_WHILE_REPLYING);
    }
    return point;
  }

  async mcpServers(conversationId: ConversationId): Promise<McpServer[] | null> {
    requireConversation(this.#workspace.state, conversationId);
    const live = this.#runtimes.get(conversationId)?.current;
    return live?.session == null || live.closing ? null : live.session.mcpServers();
  }

  async mcpToggle(conversationId: ConversationId, name: string, enabled: boolean): Promise<void> {
    await this.#liveSession(conversationId).toggleMcp(name, enabled);
  }

  async mcpReconnect(conversationId: ConversationId, name: string): Promise<void> {
    await this.#liveSession(conversationId).reconnectMcp(name);
  }

  async mcpSignIn(conversationId: ConversationId, name: string): Promise<string | null> {
    return await this.#liveSession(conversationId).signInMcp(name);
  }

  #liveSession(conversationId: ConversationId): ProviderSession {
    requireConversation(this.#workspace.state, conversationId);
    const live = this.#runtimes.get(conversationId)?.current;
    if (live?.session == null || live.closing) {
      throw new CommandError('conflict', SESSION_NOT_RUNNING);
    }
    return live.session;
  }

  async importSession(
    projectId: ProjectId,
    sessionId: string,
    paneId?: PaneId,
  ): Promise<{ conversationId: ConversationId; paneId: PaneId }> {
    const project = requireProject(this.#workspace.state, projectId);
    const info = (await this.#externalSessionsOf(project)).find((session) => session.sessionId === sessionId);
    if (info === undefined) {
      throw new CommandError('not_found', `no Claude session ${sessionId} in ${project.rootPath}`);
    }
    const created = ConversationIdSchema.parse(this.#options.newId());
    let conversationId = created;
    await this.#workspace.update((state) => {
      const existing = state.conversations.find((conversation) => conversation.providerSessionId === sessionId);
      if (existing !== undefined) {
        conversationId = existing.id;
        return [];
      }
      const target = requireProject(state, projectId);
      return [
        {
          type: 'conversation.created',
          conversation: {
            id: created,
            projectId,
            name: null,
            summary: summaryOf(info.title),
            cwd: target.rootPath,
            providerSessionId: sessionId,
            forkAt: null,
            model: agentOfProject(state, projectId).model,
            effort: null,
            permissionMode: permissionModeOfProject(state, projectId),
            lastActiveAt: info.lastActiveAt,
            coordinatorId: null,
            remoteControlSessionId: null,
            clearedSessionIds: [],
          },
        },
      ];
    });
    if (paneId !== undefined) {
      await this.#workspace.execute('pane.switchConversation', { paneId, conversationId });
      return { conversationId, paneId };
    }
    const shown = await this.#workspace.execute('conversation.show', { conversationId });
    return { conversationId, paneId: shown.paneId };
  }

  async setModel(conversationId: ConversationId, model: string | null): Promise<void> {
    requireConversation(this.#workspace.state, conversationId);
    await this.#updateConversation(conversationId, (current) => ({ ...current, model }));
    await this.#runtimes.get(conversationId)?.current?.session?.setModel(model);
  }

  async setEffort(conversationId: ConversationId, effort: EffortLevel | null): Promise<void> {
    requireConversation(this.#workspace.state, conversationId);
    await this.#updateConversation(conversationId, (current) => ({ ...current, effort }));
    await this.#runtimes.get(conversationId)?.current?.session?.setEffort(effort);
  }

  async setPermissionMode(conversationId: ConversationId, mode: PermissionMode): Promise<void> {
    requireConversation(this.#workspace.state, conversationId);
    await this.#updateConversation(conversationId, (current) => ({ ...current, permissionMode: mode }));
    await this.#runtimes.get(conversationId)?.current?.session?.setPermissionMode(mode);
  }

  async setRemoteControl(conversationId: ConversationId, enabled: boolean): Promise<void> {
    const hub = this.#options.remoteControl;
    if (hub === undefined) {
      throw new CommandError('conflict', 'remote control is not available');
    }
    const conversation = requireConversation(this.#workspace.state, conversationId);
    if (!enabled) {
      if (conversation.remoteControlSessionId === null) {
        return;
      }
      await this.#updateConversation(conversationId, (current) => ({ ...current, remoteControlSessionId: null }));
      await hub.disconnect(conversationId);
      this.remoteControlChanged(conversationId, null);
      return;
    }
    if (conversation.remoteControlSessionId !== null) {
      hub.connect(conversationId, conversation.remoteControlSessionId, null);
      return;
    }
    this.remoteControlChanged(conversationId, { state: 'connecting', error: null });
    let sessionId: string;
    try {
      sessionId = await hub.create(conversation);
    } catch (error) {
      this.remoteControlChanged(conversationId, null);
      throw error;
    }
    await this.#updateConversation(conversationId, (current) => ({ ...current, remoteControlSessionId: sessionId }));
    hub.connect(
      conversationId,
      sessionId,
      conversation.providerSessionId === null
        ? null
        : { sessionId: conversation.providerSessionId, directory: conversation.cwd },
    );
  }

  remoteControlChanged(conversationId: ConversationId, status: RemoteControlStatus | null): void {
    if (status === null) {
      this.#remoteControl.delete(conversationId);
    } else {
      this.#remoteControl.set(conversationId, status);
    }
    const runtime = this.#runtimes.get(conversationId);
    if (runtime !== undefined) {
      this.#setStatus(runtime, { remoteControl: status });
    }
  }

  markSeen(conversationId: ConversationId): void {
    requireConversation(this.#workspace.state, conversationId);
    const runtime = this.#runtimes.get(conversationId);
    if (runtime?.status.attention) {
      this.#setStatus(runtime, { ...runtime.status, attention: false, headline: null });
      this.#releaseIfUnused(runtime);
    }
  }

  image(conversationId: ConversationId, itemId: string, index: number): ItemImage {
    const image = this.#runtimes.get(conversationId)?.images.get(itemId)?.[index];
    if (image === undefined) {
      throw new CommandError('not_found', `no image ${index} for the item ${itemId}`);
    }
    return image;
  }

  async rewindPreview(conversationId: ConversationId, messageId: string): Promise<RewindFilesPreview> {
    const runtime = await this.#loaded(conversationId);
    this.#rewindTarget(runtime, messageId);
    const conversation = requireConversation(this.#workspace.state, conversationId);
    if (conversation.providerSessionId === null) {
      return { available: false, reason: 'This conversation has no saved session yet.' };
    }
    const result = await this.#withSession(runtime, conversation, (session) => session.rewindFiles(messageId, true));
    return result.canRewind
      ? {
          available: true,
          filesChanged: [...result.filesChanged],
          insertions: result.insertions,
          deletions: result.deletions,
        }
      : { available: false, reason: result.error ?? 'The files cannot be restored to this message.' };
  }

  async rewind(
    conversationId: ConversationId,
    messageId: string,
    scope: RewindScope,
  ): Promise<{ text: string | null }> {
    const runtime = await this.#loaded(conversationId);
    if (runtime.status.activity !== 'idle' || runtime.pending.size > 0) {
      throw new CommandError('conflict', 'stop the agent before rewinding');
    }
    const { item, position } = this.#rewindTarget(runtime, messageId);
    const conversation = requireConversation(this.#workspace.state, conversationId);
    if (scope.files) {
      if (conversation.providerSessionId === null) {
        throw new CommandError('conflict', 'this conversation has no saved session yet');
      }
      const result = await this.#withSession(runtime, conversation, (session) => session.rewindFiles(messageId, false));
      if (!result.canRewind) {
        throw new CommandError('conflict', result.error ?? 'the files cannot be restored to this message');
      }
    }
    if (!scope.conversation) {
      this.#notice(runtime, 'info', FILES_RESTORED);
      return { text: null };
    }
    const first = runtime.items.findIndex((candidate) => candidate.kind === 'user') === position;
    const forkAt =
      first || conversation.providerSessionId === null
        ? null
        : await this.#options.provider.forkPoint(conversation.providerSessionId, conversation.cwd, messageId);
    this.#closeSession(runtime);
    await this.#updateConversation(conversationId, (current) => ({
      ...current,
      providerSessionId: forkAt === null ? null : current.providerSessionId,
      forkAt,
      summary: first ? null : current.summary,
    }));
    runtime.apply({ type: 'reset', items: runtime.items.slice(0, position) });
    this.#setStatus(runtime, { context: null, suggestion: null });
    if (scope.files) {
      this.#notice(runtime, 'info', FILES_RESTORED);
    }
    return { text: item.text };
  }

  statuses(): ReadonlyMap<ConversationId, ConversationStatus> {
    return new Map([...this.#runtimes].map(([id, runtime]) => [id, runtime.status]));
  }

  subscribeStatus(listener: ConversationStatusListener): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  async #loaded(conversationId: ConversationId): Promise<Runtime> {
    const conversation = requireConversation(this.#workspace.state, conversationId);
    let runtime = this.#runtimes.get(conversationId);
    if (runtime === undefined) {
      runtime = new Runtime(conversationId, (created) => this.#loadHistory(created, conversation));
      runtime.status = { ...runtime.status, remoteControl: this.#remoteControl.get(conversationId) ?? null };
      this.#runtimes.set(conversationId, runtime);
    }
    await runtime.loading;
    if (this.#runtimes.get(conversationId) !== runtime) {
      throw new CommandError('not_found', `conversation ${conversationId} does not exist`);
    }
    return runtime;
  }

  #pending<Kind extends PendingRequest['kind']>(
    conversationId: ConversationId,
    requestId: string,
    kind: Kind,
  ): { runtime: Runtime; pending: Extract<PendingRequest, { kind: Kind }> } {
    const runtime = this.#runtimes.get(conversationId);
    const pending = runtime?.pending.get(requestId);
    if (runtime === undefined || pending?.kind !== kind) {
      throw new CommandError('not_found', `no ${kind} request ${requestId} is waiting in ${conversationId}`);
    }
    return { runtime, pending: pending as Extract<PendingRequest, { kind: Kind }> };
  }

  #rewindTarget(runtime: Runtime, messageId: string): { item: UserItem; position: number } {
    const target = this.#userMessage(runtime, messageId);
    if (runtime.items.slice(target.position + 1).some((item) => item.kind === 'compaction')) {
      throw new CommandError('conflict', 'Claude cannot go back to a message from before a compaction');
    }
    return target;
  }

  #userMessage(runtime: Runtime, messageId: string): { item: UserItem; position: number } {
    const position = runtime.positions.get(messageId);
    const item = position === undefined ? undefined : runtime.items[position];
    if (position === undefined || item?.kind !== 'user') {
      throw new CommandError('not_found', `no message ${messageId} in ${runtime.id}`);
    }
    return { item, position };
  }

  async #withSession(
    runtime: Runtime,
    conversation: Conversation,
    use: (session: ProviderSession) => Promise<FileRewind>,
  ): Promise<FileRewind> {
    const live = runtime.current;
    if (live?.session != null && !live.closing) {
      return use(live.session);
    }
    const session = this.#options.provider.open(
      {
        cwd: conversation.cwd,
        resume: conversation.providerSessionId,
        forkAt: null,
        model: conversation.model,
        effort: conversation.effort,
        permissionMode: conversation.permissionMode,
        tools: [],
        ...this.#agentOptions(runtime.id, conversation),
        mirror: null,
      },
      DETACHED_LISTENER,
    );
    try {
      return await use(session);
    } finally {
      session.close();
    }
  }

  #resumeIfAnswered(runtime: Runtime): void {
    if (runtime.pending.size === 0) {
      this.#setStatus(runtime, { activity: 'running', attention: false, headline: null });
    }
  }

  async #loadHistory(runtime: Runtime, conversation: Conversation): Promise<void> {
    if (conversation.providerSessionId !== null) {
      await this.#loadTranscript(runtime, conversation.providerSessionId, conversation.cwd, conversation.forkAt);
    }
    this.#showInterruption(runtime);
    await this.#showLastCopy(runtime);
  }

  async #loadTranscript(runtime: Runtime, sessionId: string, directory: string, forkAt: string | null): Promise<void> {
    try {
      const history = await this.#options.provider.history(sessionId, directory, forkAt);
      for (const [itemId, images] of history.images) {
        runtime.apply({ type: 'images', itemId, images });
      }
      for (const item of history.items) {
        runtime.apply({ type: 'item', item });
      }
    } catch (error) {
      this.#notice(runtime, 'error', `The earlier messages could not be loaded: ${messageOf(error)}`);
    }
  }

  async #showLastCopy(runtime: Runtime): Promise<void> {
    try {
      const [latest] = (await this.#options.clipboard?.entries(runtime.id)) ?? [];
      if (latest !== undefined) {
        this.#setStatus(runtime, { clipboard: latest });
      }
    } catch {
      return;
    }
  }

  #showInterruption(runtime: Runtime): void {
    const entry = this.#options.interruptions?.entry(runtime.id);
    if (entry === undefined) {
      return;
    }
    runtime.interruptedItem = this.#options.newId();
    runtime.apply({
      type: 'item',
      item: {
        kind: 'interrupted',
        id: runtime.interruptedItem,
        text: stopNotice(entry.cause, this.#options.machine ?? machineLabel(process.platform)),
        continuable: !this.#automatic.has(runtime.id),
      },
    });
  }

  #closeInterruption(runtime: Runtime): void {
    const item = runtime.interruptedItem === null ? undefined : runtime.item(runtime.interruptedItem);
    if (item?.kind === 'interrupted' && item.continuable) {
      runtime.apply({ type: 'item', item: { ...item, continuable: false } });
    }
  }

  #reopenInterruption(runtime: Runtime): void {
    const item = runtime.interruptedItem === null ? undefined : runtime.item(runtime.interruptedItem);
    if (item?.kind === 'interrupted' && !item.continuable) {
      runtime.apply({ type: 'item', item: { ...item, continuable: true } });
    }
  }

  #resumeInterrupted(): void {
    const log = this.#options.interruptions;
    if (log === undefined) {
      return;
    }
    const state = this.#workspace.state;
    log.forget((conversationId) => state.conversations.some((conversation) => conversation.id === conversationId));
    const automatic = state.settings.resumeAfterRestart;
    const queue = automatic ? log.interrupted().filter((entry) => log.mayContinueAutomatically(entry)) : [];
    for (const entry of queue) {
      this.#automatic.add(entry.conversationId as ConversationId);
    }
    this.#restart = {
      automatic: queue.length > 0,
      agents: log.interrupted().flatMap((entry) => {
        const conversation = state.conversations.find((candidate) => candidate.id === entry.conversationId);
        if (conversation === undefined) {
          return [];
        }
        const initial = queue.includes(entry) ? 'resuming' : needsPerson(entry) ? 'needsYou' : 'stopped';
        return [restartAgent(entry, conversation, initial)];
      }),
    };
    void this.#continueAll(queue, true);
  }

  async #continue(entry: Interrupted, automatic: boolean): Promise<boolean> {
    const conversationId = entry.conversationId as ConversationId;
    const log = this.#options.interruptions;
    let runtime: Runtime | undefined;
    try {
      runtime = await this.#loaded(conversationId);
      if (this.#disposed || (automatic && !this.#automatic.has(conversationId))) {
        return false;
      }
      this.#automatic.delete(conversationId);
      this.#closeInterruption(runtime);
      const conversation = requireConversation(this.#workspace.state, conversationId);
      await this.#send(runtime, conversation, { text: continuationPrompt(entry.waiting), attachments: [] }, false);
      log?.continued(entry);
      this.#notice(runtime, 'status', CONTINUED);
      this.#changeRestart(conversationId, (agent) => ({ ...agent, state: 'resumed', failure: null }));
      await this.#whenStarted(runtime);
      return true;
    } catch {
      this.#automatic.delete(conversationId);
      this.#changeRestart(conversationId, (agent) => ({ ...agent, state: 'failed', failure: RESUME_FAILED }));
      if (runtime !== undefined && !this.#disposed) {
        this.#reopenInterruption(runtime);
        if (automatic) {
          this.#notice(runtime, 'error', CONTINUE_REFUSED);
        }
      }
      return false;
    }
  }

  #whenStarted(runtime: Runtime): Promise<void> {
    if (runtime.status.activity !== 'starting') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      };
      const timer = setTimeout(done, START_WAIT_MS);
      const unsubscribe = this.subscribeStatus((conversationId, status) => {
        if (conversationId === runtime.id && status?.activity !== 'starting') {
          done();
        }
      });
    });
  }

  #sessionFor(runtime: Runtime, conversation: Conversation): ProviderSession {
    const live = runtime.current;
    if (live?.session != null && !live.closing) {
      live.prompted = true;
      this.#setStatus(runtime, { activity: 'running', attention: false, headline: null, suggestion: null });
      return live.session;
    }
    this.#setStatus(runtime, { activity: 'starting', attention: false, headline: null, suggestion: null });
    return this.#open(runtime, conversation, true);
  }

  #agentOptions(
    conversationId: ConversationId,
    conversation: Conversation,
  ): Pick<ProviderSessionOptions, 'env' | 'instructions' | 'allowedTools' | 'deniedTools'> {
    const agent = agentOfProject(this.#workspace.state, conversation.projectId);
    return {
      env: { ...agent.env, ...(this.#options.sessionEnv?.(conversationId) ?? {}) },
      instructions: agent.systemPrompt.trim() === '' ? null : agent.systemPrompt,
      allowedTools: agent.allowedTools,
      deniedTools: agent.deniedTools,
    };
  }

  #open(runtime: Runtime, conversation: Conversation, prompted: boolean): ProviderSession {
    const handle: SessionHandle = { cwd: conversation.cwd, session: null, closing: false, prompted };
    runtime.current = handle;
    handle.session = this.#options.provider.open(
      {
        cwd: conversation.cwd,
        resume: conversation.providerSessionId,
        forkAt: conversation.forkAt,
        model: conversation.model,
        effort: conversation.effort,
        permissionMode: conversation.permissionMode,
        tools: this.#options.tools?.(runtime.id) ?? [],
        ...this.#agentOptions(runtime.id, conversation),
        mirror: this.#options.remoteControl?.mirror(runtime.id) ?? null,
      },
      this.#listener(runtime, handle),
    );
    return handle.session;
  }

  #warmVisible(state: WorkspaceState): void {
    for (const conversationId of visibleConversations(state)) {
      this.#warm(conversationId);
    }
  }

  #warm(conversationId: ConversationId): void {
    if (this.#disposed || !conversationExists(this.#workspace.state, conversationId)) {
      return;
    }
    void this.#loaded(conversationId).then(
      (runtime) => {
        const state = this.#workspace.state;
        const conversation = state.conversations.find((candidate) => candidate.id === conversationId);
        if (
          this.#disposed ||
          conversation === undefined ||
          runtime.current !== null ||
          !visibleConversations(state).has(conversationId)
        ) {
          return;
        }
        this.#open(runtime, conversation, false);
      },
      () => undefined,
    );
  }

  #listener(runtime: Runtime, handle: SessionHandle): ProviderListener {
    const isCurrent = (): boolean => runtime.current === handle;
    return {
      started: ({ sessionId }) => {
        if (!isCurrent()) {
          return;
        }
        if (runtime.status.activity === 'starting') {
          this.#setStatus(runtime, { ...runtime.status, activity: 'running' });
        }
        const left = runtime.leftSession;
        runtime.leftSession = null;
        void this.#updateConversation(runtime.id, (current) =>
          current.providerSessionId === sessionId && current.forkAt === null
            ? current
            : {
                ...current,
                providerSessionId: sessionId,
                forkAt: null,
                clearedSessionIds:
                  left === null || left === sessionId || current.clearedSessionIds.includes(left)
                    ? current.clearedSessionIds
                    : [...current.clearedSessionIds, left],
              },
        ).catch(() => undefined);
      },
      configured: (agent) => {
        if (isCurrent()) {
          this.#setStatus(runtime, { agent });
        }
      },
      context: (context) => {
        if (isCurrent()) {
          this.#setStatus(runtime, { context });
        }
      },
      tokens: (tokens) => {
        if (isCurrent()) {
          this.#setStatus(runtime, { tokens });
        }
      },
      update: (update) => {
        if (isCurrent()) {
          runtime.apply(update);
        }
      },
      permission: (request, signal) =>
        isCurrent() ? this.#askPermission(runtime, request, signal) : Promise.resolve('deny'),
      question: (request, signal) =>
        isCurrent() ? this.#askQuestion(runtime, request, signal) : Promise.resolve({ kind: 'declined' }),
      turnEnded: (outcome, tokens) => {
        if (isCurrent()) {
          this.#turnEnded(runtime, outcome, tokens);
        }
      },
      reset: () => {
        if (isCurrent()) {
          runtime.resetInTurn = true;
          runtime.leftSession =
            this.#workspace.state.conversations.find((conversation) => conversation.id === runtime.id)
              ?.providerSessionId ?? null;
          this.#cancelRequests(runtime);
          runtime.apply({ type: 'reset', items: [] });
          this.#setStatus(runtime, { suggestion: null });
        }
      },
      rateLimit: (window) => this.#rateLimit(window),
      reminder: (text) => {
        if (isCurrent()) {
          this.#remind(runtime, handle, text);
        }
      },
      suggestion: (text) => {
        if (isCurrent() && runtime.status.activity === 'idle') {
          this.#setStatus(runtime, { suggestion: text });
        }
      },
      compacting: (active) => {
        if (isCurrent()) {
          this.#setStatus(runtime, { compactingSince: active ? this.#options.now() : null });
        }
      },
      backgroundTasks: (tasks) => {
        if (isCurrent()) {
          this.#options.interruptions?.background(
            runtime.id,
            tasks.map((task) => task.label),
          );
          this.#setStatus(runtime, { background: [...tasks] });
        }
      },
      turnStarted: () => {
        if (isCurrent() && runtime.status.activity === 'idle') {
          this.#setStatus(runtime, { activity: 'running', attention: false, headline: null, suggestion: null });
          this.#options.interruptions?.turnStarted(runtime.id);
        }
      },
      closed: (error) => {
        if (!isCurrent()) {
          return;
        }
        runtime.current = null;
        this.#cancelRequests(runtime);
        if (runtime.status.activity !== 'idle') {
          this.#pause(runtime, 'failed');
        }
        if (!this.#disposed) {
          this.#options.interruptions?.sessionEnded(runtime.id);
        }
        if (error !== null && !handle.closing && handle.prompted) {
          this.#notice(runtime, 'error', `The agent stopped: ${error}`);
        }
        this.#setStatus(runtime, {
          ...runtime.status,
          activity: 'idle',
          tokens: null,
          background: [],
          compactingSince: null,
        });
        this.#releaseIfUnused(runtime);
        if (handle.closing) {
          this.#warm(runtime.id);
        }
      },
    };
  }

  #askPermission(runtime: Runtime, request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    return new Promise((resolve) => {
      this.#waitFor(
        runtime,
        {
          kind: 'permission',
          id: request.requestId,
          toolUseId: request.toolUseId,
          toolName: request.toolName,
          title: request.title,
          description: request.description,
          canAlwaysAllow: request.canAlwaysAllow,
          defaultToNo: request.defaultToNo,
          decision: null,
        },
        { kind: 'permission', resolve },
        signal,
      );
    });
  }

  #askQuestion(runtime: Runtime, request: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer> {
    return new Promise((resolve) => {
      this.#waitFor(
        runtime,
        {
          kind: 'question',
          id: request.requestId,
          toolUseId: request.toolUseId,
          questions: [...request.questions],
          answers: null,
          decision: null,
        },
        { kind: 'question', questions: request.questions, resolve },
        signal,
      );
    });
  }

  #waitFor(runtime: Runtime, item: ConversationItem, pending: PendingRequest, signal: AbortSignal): void {
    runtime.apply({ type: 'item', item });
    runtime.pending.set(item.id, pending);
    this.#options.interruptions?.waiting(runtime.id, {
      kind: pending.kind,
      label:
        item.kind === 'permission' ? item.title : item.kind === 'question' ? (item.questions[0]?.question ?? '') : '',
    });
    this.#setStatus(runtime, { activity: 'waiting', attention: true, headline: waitingHeadline(item) });
    signal.addEventListener('abort', () => this.#cancel(runtime, item.id), { once: true });
  }

  #settle(runtime: Runtime, requestId: string, answer: PermissionAnswer | QuestionAnswer | 'cancelled'): void {
    runtime.pending.delete(requestId);
    this.#options.remoteControl?.settled(runtime.id, requestId);
    if (runtime.pending.size === 0) {
      this.#options.interruptions?.waiting(runtime.id, null);
    }
    const item = runtime.item(requestId);
    if (item?.kind === 'permission') {
      runtime.apply({ type: 'item', item: { ...item, decision: typeof answer === 'string' ? answer : 'cancelled' } });
    } else if (item?.kind === 'question') {
      const settled =
        typeof answer === 'string'
          ? { decision: 'cancelled' as const, answers: null }
          : { decision: answer.kind, answers: answer.kind === 'answered' ? answer.answers : null };
      runtime.apply({ type: 'item', item: { ...item, ...settled } });
    }
  }

  #cancel(runtime: Runtime, requestId: string): void {
    const pending = runtime.pending.get(requestId);
    if (pending === undefined) {
      return;
    }
    this.#settle(runtime, requestId, 'cancelled');
    if (pending.kind === 'permission') {
      pending.resolve('deny');
    } else {
      pending.resolve({ kind: 'declined' });
    }
  }

  #cancelRequests(runtime: Runtime): void {
    for (const requestId of [...runtime.pending.keys()]) {
      this.#cancel(runtime, requestId);
    }
  }

  #turnEnded(runtime: Runtime, outcome: TurnOutcome, tokens: TokenUsage): void {
    this.#cancelRequests(runtime);
    this.#options.interruptions?.turnEnded(runtime.id);
    if (outcome.kind === 'failed') {
      this.#notice(runtime, 'error', outcome.message);
      this.#pause(runtime, 'failed');
    } else if (outcome.kind === 'interrupted') {
      this.#pause(runtime, 'stopped');
    }
    const next = this.#nextQueued(runtime);
    const now = this.#options.now();
    const awaited = runtime.status.background.length > 0;
    const cleared = runtime.resetInTurn && runtime.items.length === 0;
    runtime.resetInTurn = false;
    if (cleared) {
      this.#setStatus(runtime, { activity: 'idle', tokens: null });
    } else {
      const opening = turnStart(runtime.items);
      const headline = outcome.kind === 'failed' ? failedHeadline(outcome.message) : finishedHeadline(runtime.items);
      runtime.apply({
        type: 'item',
        item: {
          kind: 'turn',
          id: `turn:${opening?.id ?? this.#options.newId()}`,
          outcome: outcome.kind,
          startedAt: opening?.at ?? null,
          endedAt: now,
          tokens,
        },
      });
      this.#setStatus(runtime, {
        activity: 'idle',
        tokens: null,
        ...(awaited || next !== null ? {} : { attention: true, headline }),
      });
    }
    void this.#updateConversation(runtime.id, (current) => ({ ...current, lastActiveAt: now })).catch(() => undefined);
    if (next !== null && this.#drain(runtime)) {
      return;
    }
    const state = this.#workspace.state;
    if (!awaited && (!shownConversations(state).has(runtime.id) || this.#movedAway(state, runtime))) {
      this.#closeSession(runtime);
    }
  }

  #movedAway(state: WorkspaceState, runtime: Runtime): boolean {
    const conversation = state.conversations.find((candidate) => candidate.id === runtime.id);
    return conversation !== undefined && runtime.current !== null && runtime.current.cwd !== conversation.cwd;
  }

  dismissReminder(conversationId: ConversationId): void {
    requireConversation(this.#workspace.state, conversationId);
    const runtime = this.#runtimes.get(conversationId);
    if (runtime?.status.reminder != null) {
      for (const piece of runtime.reminderPieces) {
        runtime.dismissedReminders.add(piece);
      }
      runtime.reminderPieces = [];
      this.#setStatus(runtime, { reminder: null });
    }
  }

  #remind(runtime: Runtime, handle: SessionHandle, text: string): void {
    if (runtime.reminderSession !== handle) {
      runtime.reminderSession = handle;
      runtime.reminderPieces = [];
    }
    if (runtime.dismissedReminders.has(text) || runtime.reminderPieces.includes(text)) {
      return;
    }
    runtime.reminderPieces = [...runtime.reminderPieces, text];
    const combined = runtime.reminderPieces.join('\n\n');
    if (combined !== runtime.status.reminder?.text) {
      this.#setStatus(runtime, { reminder: { id: this.#options.newId(), text: combined } });
    }
  }

  #notice(runtime: Runtime, level: 'info' | 'status' | 'error', text: string): void {
    runtime.apply({ type: 'item', item: { kind: 'notice', id: this.#options.newId(), level, text } });
  }

  #setStatus(runtime: Runtime, change: Partial<ConversationStatus>): void {
    const status = { ...runtime.status, ...change };
    if (sameStatus(runtime.status, status)) {
      return;
    }
    runtime.status = status;
    for (const listener of this.#statusListeners) {
      listener(runtime.id, status);
    }
  }

  #closeSession(runtime: Runtime): void {
    const handle = runtime.current;
    if (handle?.session != null && !handle.closing) {
      handle.closing = true;
      handle.session.close();
    }
  }

  #releaseIfUnused(runtime: Runtime): void {
    if (runtime.current !== null || this.#runtimes.get(runtime.id) !== runtime) {
      return;
    }
    const state = this.#workspace.state;
    if (conversationExists(state, runtime.id)) {
      const needed = runtime.clients.size > 0 || runtime.status.attention || shownConversations(state).has(runtime.id);
      if (needed) {
        return;
      }
    }
    this.#runtimes.delete(runtime.id);
    for (const listener of this.#statusListeners) {
      listener(runtime.id, null);
    }
  }

  #reconcile(state: WorkspaceState): void {
    const known = new Set(state.conversations.map((conversation) => conversation.id));
    for (const conversationId of this.#knownConversations) {
      if (!known.has(conversationId)) {
        void this.#options.clipboard?.forget(conversationId).catch(() => undefined);
        this.#queue.set(conversationId, []);
        this.#pauses.delete(conversationId);
        this.#editors.delete(conversationId);
        this.#remoteControl.delete(conversationId);
        void this.#options.remoteControl?.disconnect(conversationId).catch(() => undefined);
      }
    }
    this.#knownConversations = known;
    const shown = shownConversations(state);
    for (const runtime of [...this.#runtimes.values()]) {
      if (!conversationExists(state, runtime.id)) {
        runtime.clients.clear();
        this.#cancelRequests(runtime);
        this.#closeSession(runtime);
      } else if (
        runtime.status.activity === 'idle' &&
        runtime.status.background.length === 0 &&
        (!shown.has(runtime.id) || this.#movedAway(state, runtime))
      ) {
        this.#closeSession(runtime);
      }
      this.#releaseIfUnused(runtime);
    }
    this.#warmVisible(state);
  }

  async #updateConversation(
    conversationId: ConversationId,
    change: (current: Conversation) => Conversation,
  ): Promise<void> {
    await this.#workspace.update((state) => {
      const current = state.conversations.find((conversation) => conversation.id === conversationId);
      if (current === undefined) {
        return [];
      }
      const next = change(current);
      return next === current ? [] : [{ type: 'conversation.updated', conversation: next }];
    });
  }
}
