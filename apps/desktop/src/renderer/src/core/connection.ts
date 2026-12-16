import {
  type ConversationAttachment,
  type ConversationHandlers,
  CoreClient,
  type FilesChangeListener,
  type GitChangeListener,
  type TerminalAttachment,
  type TerminalHandlers,
} from '@mipa/client';
import {
  type ClaudeUsage,
  type ConversationId,
  type ConversationStatus,
  EMPTY_RESTART_REPORT,
  EMPTY_USAGE,
  type MethodName,
  type MethodParams,
  type MethodResult,
  type RestartReport,
  type TerminalId,
  type TerminalStatus,
  type WorkspaceState,
  type WorktreeCreation,
} from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, readonly, ref, type ShallowRef, shallowRef } from 'vue';
import type { CoreBridge } from '../../../shared/bridge';
import { connectBridge } from './bridge-transport';
import { connectionFailure } from './connection-failure';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface CoreConnection {
  readonly status: Readonly<Ref<ConnectionStatus>>;
  readonly generation: Readonly<Ref<number>>;
  readonly workspace: Readonly<ShallowRef<WorkspaceState | null>>;
  readonly terminalStatuses: Readonly<ShallowRef<ReadonlyMap<TerminalId, TerminalStatus>>>;
  readonly conversationStatuses: Readonly<ShallowRef<ReadonlyMap<ConversationId, ConversationStatus>>>;
  readonly restart: Readonly<ShallowRef<RestartReport>>;
  readonly usage: Readonly<ShallowRef<ClaudeUsage>>;
  readonly creations: Readonly<ShallowRef<readonly WorktreeCreation[]>>;
  readonly connectionError: Readonly<Ref<string | null>>;
  readonly requestError: Readonly<Ref<string | null>>;
  request<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
  requestQuietly<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
  attachTerminal(terminalId: TerminalId, handlers: TerminalHandlers): Promise<TerminalAttachment>;
  attachConversation(conversationId: ConversationId, handlers: ConversationHandlers): Promise<ConversationAttachment>;
  onFilesChanged(listener: FilesChangeListener): () => void;
  onFileContentChanged(listener: FilesChangeListener): () => void;
  onGitChanged(listener: GitChangeListener): () => void;
  onWorktreesForgotten(listener: (names: readonly string[]) => void): () => void;
  dismissRequestError(): void;
}

const RETRY_DELAYS_MS = [250, 500, 1000, 2000, 5000];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const waitForClose = (client: CoreClient): Promise<Error> =>
  new Promise((resolve) => {
    if (client.closed) {
      resolve(new Error('connection closed'));
      return;
    }
    client.onClose(resolve);
  });

export const createCoreConnection = (bridge: CoreBridge): CoreConnection => {
  const status = ref<ConnectionStatus>('connecting');
  const generation = ref(0);
  const workspace = shallowRef<WorkspaceState | null>(null);
  const terminalStatuses = shallowRef<ReadonlyMap<TerminalId, TerminalStatus>>(new Map());
  const conversationStatuses = shallowRef<ReadonlyMap<ConversationId, ConversationStatus>>(new Map());
  const restart = shallowRef<RestartReport>(EMPTY_RESTART_REPORT);
  const usage = shallowRef<ClaudeUsage>(EMPTY_USAGE);
  const creations = shallowRef<readonly WorktreeCreation[]>([]);
  const connectionError = ref<string | null>(null);
  const requestError = ref<string | null>(null);
  let client: CoreClient | null = null;
  const filesListeners = new Set<FilesChangeListener>();
  const fileContentListeners = new Set<FilesChangeListener>();
  const gitListeners = new Set<GitChangeListener>();
  const forgottenListeners = new Set<(names: readonly string[]) => void>();

  const run = async (): Promise<never> => {
    let attempt = 0;
    for (;;) {
      status.value = 'connecting';
      try {
        const connected = await CoreClient.connect(await connectBridge(bridge));
        client = connected;
        attempt = 0;
        workspace.value = connected.workspace;
        terminalStatuses.value = new Map(connected.terminalStatuses);
        conversationStatuses.value = new Map(connected.conversationStatuses);
        restart.value = connected.restart;
        usage.value = connected.usage;
        creations.value = connected.creations;
        const unsubscribeCreations = connected.subscribeCreations((next) => {
          creations.value = next;
        });
        const unsubscribeUsage = connected.subscribeUsage((next) => {
          usage.value = next;
        });
        const unsubscribeRestart = connected.subscribeRestart((report) => {
          restart.value = report;
        });
        connectionError.value = null;
        status.value = 'connected';
        generation.value += 1;
        const unsubscribe = connected.subscribe((state) => {
          workspace.value = state;
        });
        const unsubscribeStatuses = connected.subscribeTerminalStatus(() => {
          terminalStatuses.value = new Map(connected.terminalStatuses);
        });
        const unsubscribeConversationStatuses = connected.subscribeConversationStatus(() => {
          conversationStatuses.value = new Map(connected.conversationStatuses);
        });
        const unsubscribeFiles = connected.subscribeFilesChanged((projectId, path) => {
          for (const listener of filesListeners) {
            listener(projectId, path);
          }
        });
        const unsubscribeFileContents = connected.subscribeFileContentChanged((projectId, path) => {
          for (const listener of fileContentListeners) {
            listener(projectId, path);
          }
        });
        const unsubscribeGit = connected.subscribeGitChanged((projectId) => {
          for (const listener of gitListeners) {
            listener(projectId);
          }
        });
        const unsubscribeForgotten = connected.subscribeWorktreesForgotten((names) => {
          for (const listener of forgottenListeners) {
            listener(names);
          }
        });
        const reason = await waitForClose(connected);
        unsubscribe();
        unsubscribeStatuses();
        unsubscribeConversationStatuses();
        unsubscribeRestart();
        unsubscribeUsage();
        unsubscribeCreations();
        unsubscribeFiles();
        unsubscribeFileContents();
        unsubscribeGit();
        unsubscribeForgotten();
        connectionError.value = `lost the connection to the mipa core (${reason.message}), reconnecting…`;
      } catch (error) {
        connectionError.value = connectionFailure(error);
      }
      client = null;
      status.value = 'disconnected';
      await sleep(RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] ?? 1000);
      attempt += 1;
    }
  };
  void run();

  const connectedClient = (): CoreClient => {
    if (client === null) {
      throw new Error('not connected to the mipa core');
    }
    return client;
  };

  return {
    status: readonly(status),
    generation: readonly(generation),
    workspace,
    terminalStatuses,
    conversationStatuses,
    restart,
    usage,
    creations,
    connectionError: readonly(connectionError),
    requestError: readonly(requestError),
    request: async (method, params) => {
      try {
        return await connectedClient().request(method, params);
      } catch (error) {
        requestError.value = messageOf(error);
        throw error;
      }
    },
    requestQuietly: async (method, params) => connectedClient().request(method, params),
    attachTerminal: async (terminalId, handlers) => connectedClient().attachTerminal(terminalId, handlers),
    attachConversation: async (conversationId, handlers) =>
      connectedClient().attachConversation(conversationId, handlers),
    onFilesChanged: (listener) => {
      filesListeners.add(listener);
      return () => filesListeners.delete(listener);
    },
    onFileContentChanged: (listener) => {
      fileContentListeners.add(listener);
      return () => fileContentListeners.delete(listener);
    },
    onGitChanged: (listener) => {
      gitListeners.add(listener);
      return () => gitListeners.delete(listener);
    },
    onWorktreesForgotten: (listener) => {
      forgottenListeners.add(listener);
      return () => forgottenListeners.delete(listener);
    },
    dismissRequestError: () => {
      requestError.value = null;
    },
  };
};

export const CoreConnectionKey: InjectionKey<CoreConnection> = Symbol('CoreConnection');

export const useCore = (): CoreConnection => {
  const connection = inject(CoreConnectionKey);
  if (connection === undefined) {
    throw new Error('the core connection is not provided');
  }
  return connection;
};
