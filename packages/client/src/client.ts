import {
  applyEvent,
  type ClaudeUsage,
  type ClientMessage,
  type ConversationId,
  type ConversationItem,
  type ConversationStatus,
  type ConversationUpdate,
  type ErrorCode,
  type MessageQueue,
  type MethodName,
  type MethodParams,
  type MethodResult,
  methods,
  PROTOCOL_VERSION,
  type ProjectId,
  type RelativePath,
  type RestartReport,
  ServerMessage,
  type TerminalId,
  type TerminalStatus,
  type WorkspaceEvent,
  type WorkspaceState,
  type WorktreeCreation,
} from '@mipa/protocol';

export interface Transport {
  send(message: string): void;
  close(): void;
  start(handlers: { message(message: string): void; closed(error?: Error): void }): void;
}

export class CoreRequestError extends Error {
  override readonly name = 'CoreRequestError';
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export class ConnectionClosedError extends Error {
  override readonly name = 'ConnectionClosedError';
}

export class ProtocolError extends Error {
  override readonly name = 'ProtocolError';
}

export class ProtocolMismatchError extends ProtocolError {
  readonly coreVersion: number;
  readonly clientVersion = PROTOCOL_VERSION;

  constructor(coreVersion: number) {
    super(`core speaks protocol ${coreVersion}, client ${PROTOCOL_VERSION}`);
    this.coreVersion = coreVersion;
  }
}

export type ChangeListener = (state: WorkspaceState, event: WorkspaceEvent) => void;

export type TerminalStatusListener = (terminalId: TerminalId, status: TerminalStatus | null) => void;

export type ConversationStatusListener = (conversationId: ConversationId, status: ConversationStatus | null) => void;

export type FilesChangeListener = (projectId: ProjectId, path: RelativePath) => void;
export type GitChangeListener = (projectId: ProjectId) => void;

export interface ConversationHandlers {
  snapshot(items: ConversationItem[], status: ConversationStatus, queue: MessageQueue): void;
  update(update: ConversationUpdate): void;
}

export interface ConversationAttachment {
  detach(): Promise<void>;
}

export interface TerminalScreen {
  readonly snapshot: string;
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalHandlers {
  snapshot(screen: TerminalScreen): void;
  output(data: string): void;
}

export interface TerminalAttachment {
  detach(): Promise<void>;
}

interface AttachmentState<Handlers, Data> {
  readonly handlers: Handlers;
  phase: 'requested' | 'answered' | 'live';
  readonly buffer: Data[];
}

interface PendingRequest {
  method: MethodName;
  answered?: () => void;
  resolve(result: unknown): void;
  reject(error: Error): void;
}

export interface ConnectOptions {
  helloTimeoutMs?: number;
}

export class CoreClient {
  readonly #transport: Transport;
  #workspace: WorkspaceState;
  #nextId = 0;
  #closedWith: Error | null = null;
  readonly #pending = new Map<number, PendingRequest>();
  readonly #changeListeners = new Set<ChangeListener>();
  readonly #closeListeners = new Set<(error: Error) => void>();
  readonly #attachments = new Map<TerminalId, AttachmentState<TerminalHandlers, string>>();
  readonly #terminalStatuses: Map<TerminalId, TerminalStatus>;
  readonly #statusListeners = new Set<TerminalStatusListener>();
  readonly #conversationAttachments = new Map<
    ConversationId,
    AttachmentState<ConversationHandlers, ConversationUpdate>
  >();
  readonly #conversationStatuses: Map<ConversationId, ConversationStatus>;
  readonly #conversationStatusListeners = new Set<ConversationStatusListener>();
  readonly #filesListeners = new Set<FilesChangeListener>();
  readonly #fileContentListeners = new Set<FilesChangeListener>();
  readonly #gitListeners = new Set<GitChangeListener>();
  readonly #restartListeners = new Set<(report: RestartReport) => void>();
  readonly #usageListeners = new Set<(usage: ClaudeUsage) => void>();
  readonly #creationsListeners = new Set<(creations: readonly WorktreeCreation[]) => void>();
  readonly #forgottenListeners = new Set<(names: readonly string[]) => void>();
  #restart: RestartReport;
  #usage: ClaudeUsage;
  #creations: readonly WorktreeCreation[];

  private constructor(
    transport: Transport,
    workspace: WorkspaceState,
    terminalStatuses: Readonly<Record<TerminalId, TerminalStatus>>,
    conversationStatuses: Readonly<Record<ConversationId, ConversationStatus>>,
    restart: RestartReport,
    usage: ClaudeUsage,
    creations: readonly WorktreeCreation[],
  ) {
    this.#transport = transport;
    this.#workspace = workspace;
    this.#restart = restart;
    this.#usage = usage;
    this.#creations = creations;
    this.#terminalStatuses = new Map(Object.entries(terminalStatuses) as [TerminalId, TerminalStatus][]);
    this.#conversationStatuses = new Map(
      Object.entries(conversationStatuses) as [ConversationId, ConversationStatus][],
    );
  }

  static connect(transport: Transport, options: ConnectOptions = {}): Promise<CoreClient> {
    const helloTimeoutMs = options.helloTimeoutMs ?? 5000;
    return new Promise((resolve, reject) => {
      let client: CoreClient | null = null;
      const fail = (error: Error): void => {
        clearTimeout(timer);
        if (client === null) {
          transport.close();
          reject(error);
        } else {
          client.#shutdown(error);
        }
      };
      const timer = setTimeout(() => fail(new ProtocolError('no hello from the core')), helloTimeoutMs);
      transport.start({
        message: (raw) => {
          const helloVersion = client === null ? helloProtocolVersion(raw) : null;
          if (helloVersion !== null && helloVersion !== PROTOCOL_VERSION) {
            fail(new ProtocolMismatchError(helloVersion));
            return;
          }
          const message = parseServerMessage(raw);
          if (message === null) {
            fail(new ProtocolError('the core sent an invalid message'));
          } else if (client !== null) {
            client.#handle(message);
          } else if (message.kind !== 'hello') {
            fail(new ProtocolError(`expected hello, got ${message.kind}`));
          } else {
            clearTimeout(timer);
            client = new CoreClient(
              transport,
              message.workspace,
              message.terminals,
              message.conversations,
              message.restart,
              message.usage,
              message.creations,
            );
            resolve(client);
          }
        },
        closed: (error) => fail(error ?? new ConnectionClosedError('connection closed')),
      });
    });
  }

  get workspace(): WorkspaceState {
    return this.#workspace;
  }

  get terminalStatuses(): ReadonlyMap<TerminalId, TerminalStatus> {
    return this.#terminalStatuses;
  }

  subscribeTerminalStatus(listener: TerminalStatusListener): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  get conversationStatuses(): ReadonlyMap<ConversationId, ConversationStatus> {
    return this.#conversationStatuses;
  }

  subscribeConversationStatus(listener: ConversationStatusListener): () => void {
    this.#conversationStatusListeners.add(listener);
    return () => this.#conversationStatusListeners.delete(listener);
  }

  get restart(): RestartReport {
    return this.#restart;
  }

  subscribeRestart(listener: (report: RestartReport) => void): () => void {
    this.#restartListeners.add(listener);
    return () => this.#restartListeners.delete(listener);
  }

  get usage(): ClaudeUsage {
    return this.#usage;
  }

  subscribeUsage(listener: (usage: ClaudeUsage) => void): () => void {
    this.#usageListeners.add(listener);
    return () => this.#usageListeners.delete(listener);
  }

  get creations(): readonly WorktreeCreation[] {
    return this.#creations;
  }

  subscribeCreations(listener: (creations: readonly WorktreeCreation[]) => void): () => void {
    this.#creationsListeners.add(listener);
    return () => this.#creationsListeners.delete(listener);
  }

  subscribeWorktreesForgotten(listener: (names: readonly string[]) => void): () => void {
    this.#forgottenListeners.add(listener);
    return () => this.#forgottenListeners.delete(listener);
  }

  subscribeFilesChanged(listener: FilesChangeListener): () => void {
    this.#filesListeners.add(listener);
    return () => this.#filesListeners.delete(listener);
  }

  subscribeFileContentChanged(listener: FilesChangeListener): () => void {
    this.#fileContentListeners.add(listener);
    return () => this.#fileContentListeners.delete(listener);
  }

  subscribeGitChanged(listener: GitChangeListener): () => void {
    this.#gitListeners.add(listener);
    return () => this.#gitListeners.delete(listener);
  }

  get closed(): boolean {
    return this.#closedWith !== null;
  }

  subscribe(listener: ChangeListener): () => void {
    this.#changeListeners.add(listener);
    return () => this.#changeListeners.delete(listener);
  }

  onClose(listener: (error: Error) => void): () => void {
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  request<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    return this.#request(method, params);
  }

  attachTerminal(terminalId: TerminalId, handlers: TerminalHandlers): Promise<TerminalAttachment> {
    return this.#attach({
      attachments: this.#attachments,
      id: terminalId,
      label: `terminal ${terminalId}`,
      handlers,
      request: (answered) => this.#request('terminal.attach', { terminalId }, answered),
      detach: () => this.#request('terminal.detach', { terminalId }),
      deliver: (screen) => handlers.snapshot(screen),
      replay: (data) => handlers.output(data),
    });
  }

  attachConversation(conversationId: ConversationId, handlers: ConversationHandlers): Promise<ConversationAttachment> {
    return this.#attach({
      attachments: this.#conversationAttachments,
      id: conversationId,
      label: `conversation ${conversationId}`,
      handlers,
      request: (answered) => this.#request('conversation.attach', { conversationId }, answered),
      detach: () => this.#request('conversation.detach', { conversationId }),
      deliver: ({ items, status, queue }) => handlers.snapshot(items, status, queue),
      replay: (update) => handlers.update(update),
    });
  }

  async #attach<Id, Handlers, Data, Snapshot>(attach: {
    attachments: Map<Id, AttachmentState<Handlers, Data>>;
    id: Id;
    label: string;
    handlers: Handlers;
    request(answered: () => void): Promise<Snapshot>;
    detach(): Promise<unknown>;
    deliver(snapshot: Snapshot): void;
    replay(data: Data): void;
  }): Promise<{ detach(): Promise<void> }> {
    const { attachments, id } = attach;
    if (attachments.has(id)) {
      throw new Error(`${attach.label} is already attached on this connection`);
    }
    const state: AttachmentState<Handlers, Data> = { handlers: attach.handlers, phase: 'requested', buffer: [] };
    attachments.set(id, state);
    let snapshot: Snapshot;
    try {
      snapshot = await attach.request(() => {
        state.phase = 'answered';
      });
    } catch (error) {
      if (attachments.get(id) === state) {
        attachments.delete(id);
      }
      throw error;
    }
    const detach = async (): Promise<void> => {
      if (attachments.get(id) !== state) {
        return;
      }
      attachments.delete(id);
      if (!this.closed) {
        await attach.detach();
      }
    };
    if (attachments.get(id) === state) {
      attach.deliver(snapshot);
      for (const data of state.buffer.splice(0)) {
        attach.replay(data);
      }
      state.phase = 'live';
    }
    return { detach };
  }

  #request<M extends MethodName>(method: M, params: MethodParams<M>, answered?: () => void): Promise<MethodResult<M>> {
    if (this.#closedWith !== null) {
      return Promise.reject(this.#closedWith);
    }
    const id = this.#nextId++;
    const message: ClientMessage = { kind: 'request', id, method, params };
    return new Promise((resolve, reject) => {
      this.#pending.set(id, {
        method,
        resolve: resolve as (result: unknown) => void,
        reject,
        ...(answered === undefined ? {} : { answered }),
      });
      this.#transport.send(JSON.stringify(message));
    });
  }

  close(): void {
    this.#shutdown(new ConnectionClosedError('connection closed by the client'));
  }

  #handle(message: ServerMessage): void {
    switch (message.kind) {
      case 'hello':
        this.#shutdown(new ProtocolError('unexpected second hello'));
        return;
      case 'event':
        this.#applyEvent(message.revision, message.event);
        return;
      case 'terminal.output':
        receive(this.#attachments.get(message.terminalId), message.data, (handlers, data) => handlers.output(data));
        return;
      case 'terminal.status': {
        if (message.status === null) {
          this.#terminalStatuses.delete(message.terminalId);
        } else {
          this.#terminalStatuses.set(message.terminalId, message.status);
        }
        for (const listener of this.#statusListeners) {
          listener(message.terminalId, message.status);
        }
        return;
      }
      case 'conversation.update':
        receive(this.#conversationAttachments.get(message.conversationId), message.update, (handlers, update) =>
          handlers.update(update),
        );
        return;
      case 'conversation.status': {
        if (message.status === null) {
          this.#conversationStatuses.delete(message.conversationId);
        } else {
          this.#conversationStatuses.set(message.conversationId, message.status);
        }
        for (const listener of this.#conversationStatusListeners) {
          listener(message.conversationId, message.status);
        }
        return;
      }
      case 'files.changed':
        for (const listener of this.#filesListeners) {
          listener(message.projectId, message.path);
        }
        return;
      case 'files.contentChanged':
        for (const listener of this.#fileContentListeners) {
          listener(message.projectId, message.path);
        }
        return;
      case 'git.changed':
        for (const listener of this.#gitListeners) {
          listener(message.projectId);
        }
        return;
      case 'worktree.creations':
        this.#creations = message.creations;
        for (const listener of this.#creationsListeners) {
          listener(message.creations);
        }
        return;
      case 'worktree.forgotten':
        for (const listener of this.#forgottenListeners) {
          listener(message.names);
        }
        return;
      case 'usage.changed':
        this.#usage = message.usage;
        for (const listener of this.#usageListeners) {
          listener(message.usage);
        }
        return;
      case 'restart.changed':
        this.#restart = message.report;
        for (const listener of this.#restartListeners) {
          listener(message.report);
        }
        return;
      case 'result': {
        const pending = this.#takePending(message.id);
        if (pending === null) {
          return;
        }
        pending.answered?.();
        const parsed = methods[pending.method].result.safeParse(message.result);
        if (parsed.success) {
          pending.resolve(parsed.data);
        } else {
          pending.reject(new ProtocolError(`invalid result for ${pending.method}`));
        }
        return;
      }
      case 'error': {
        const error = new CoreRequestError(message.error.code, message.error.message);
        if (message.id === null) {
          this.#shutdown(new ProtocolError(`the core rejected a message: ${message.error.message}`));
          return;
        }
        this.#takePending(message.id)?.reject(error);
        return;
      }
    }
  }

  #applyEvent(revision: number, event: WorkspaceEvent): void {
    try {
      this.#workspace = applyEvent(this.#workspace, revision, event);
    } catch (error) {
      this.#shutdown(new ProtocolError(`workspace mirror out of sync: ${(error as Error).message}`));
      return;
    }
    for (const listener of this.#changeListeners) {
      listener(this.#workspace, event);
    }
  }

  #takePending(id: number): PendingRequest | null {
    const pending = this.#pending.get(id);
    if (pending === undefined) {
      this.#shutdown(new ProtocolError(`response for unknown request ${id}`));
      return null;
    }
    this.#pending.delete(id);
    return pending;
  }

  #shutdown(error: Error): void {
    if (this.#closedWith !== null) {
      return;
    }
    this.#closedWith = error;
    this.#transport.close();
    for (const pending of this.#pending.values()) {
      pending.reject(error);
    }
    this.#pending.clear();
    this.#attachments.clear();
    this.#conversationAttachments.clear();
    for (const listener of this.#closeListeners) {
      listener(error);
    }
  }
}

const receive = <Handlers, Data>(
  attachment: AttachmentState<Handlers, Data> | undefined,
  data: Data,
  handle: (handlers: Handlers, data: Data) => void,
): void => {
  if (attachment?.phase === 'answered') {
    attachment.buffer.push(data);
  } else if (attachment?.phase === 'live') {
    handle(attachment.handlers, data);
  }
};

const helloProtocolVersion = (raw: string): number | null => {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' &&
      value !== null &&
      'kind' in value &&
      value.kind === 'hello' &&
      'protocolVersion' in value &&
      typeof value.protocolVersion === 'number'
      ? value.protocolVersion
      : null;
  } catch {
    return null;
  }
};

const parseServerMessage = (raw: string): ServerMessage | null => {
  try {
    const parsed = ServerMessage.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};
