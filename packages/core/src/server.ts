import net from 'node:net';
import {
  ClientMessage,
  type ConversationId,
  type ConversationMethodName,
  type ConversationUpdate,
  type ErrorCode,
  encodeMessage,
  type FilesMethodName,
  FrameTooLargeError,
  type GitMethodName,
  isAgentsMethodName,
  isConversationMethodName,
  isFilesMethodName,
  isGitMethodName,
  isMethodName,
  isTerminalMethodName,
  isTodoImageMethodName,
  isWorktreeMethodName,
  LineDecoder,
  type MethodResult,
  methods,
  type ParsedMethodParams,
  PROTOCOL_VERSION,
  type ServerMessage,
  type TerminalMethodName,
  type TodoImageMethodName,
  type WorktreeMethodName,
} from '@mipa/protocol';
import { z } from 'zod';
import type { ConversationClient, ConversationService } from './conversations/manager';
import { CommandError } from './errors';
import type { FileService, FilesClient } from './files';
import type { GitClient, GitService } from './git';
import type { TerminalClient, TerminalService } from './terminals';
import type { TodoImageStore } from './todos/todo-images';
import type { TodoWork } from './todos/todo-work';
import type { Workspace } from './workspace';
import type { WorktreeService } from './worktrees/service';

export interface CoreServices {
  readonly workspace: Workspace;
  readonly terminals: TerminalService;
  readonly conversations: ConversationService;
  readonly files: FileService;
  readonly git: GitService;
  readonly worktrees: WorktreeApi;
  readonly agents: AgentsApi;
  readonly todoImages: TodoImagesApi;
}

export type AgentsApi = Pick<TodoWork, 'workOnTodos'>;

export type TodoImagesApi = Pick<TodoImageStore, 'attach' | 'remove' | 'read'>;

export type WorktreeApi = Pick<
  WorktreeService,
  | 'creations'
  | 'subscribe'
  | 'context'
  | 'create'
  | 'dismissCreation'
  | 'loss'
  | 'delete'
  | 'deleteBranch'
  | 'setNote'
  | 'setSettings'
  | 'runCleanup'
>;

export interface CoreServer {
  close(): Promise<void>;
}

export interface ServerOptions {
  onInternalError?: (error: unknown) => void;
}

const send = (socket: net.Socket, message: ServerMessage): void => {
  if (!socket.destroyed) {
    socket.write(encodeMessage(message));
  }
};

const sendError = (socket: net.Socket, id: number | null, code: ErrorCode, message: string): void => {
  send(socket, { kind: 'error', id, error: { code, message } });
};

const terminalClient = (socket: net.Socket): TerminalClient => ({
  send: (terminalId, data) => {
    if (socket.destroyed) {
      return true;
    }
    return socket.write(encodeMessage({ kind: 'terminal.output', terminalId, data }));
  },
  drained: () =>
    new Promise((resolve) => {
      if (socket.destroyed || socket.writableLength === 0) {
        resolve();
        return;
      }
      const done = (): void => {
        socket.off('drain', done);
        socket.off('close', done);
        resolve();
      };
      socket.on('drain', done);
      socket.on('close', done);
    }),
});

interface SocketConversationClient extends ConversationClient {
  hold(conversationId: ConversationId): void;
  release(conversationId: ConversationId): void;
}

const conversationClient = (socket: net.Socket): SocketConversationClient => {
  const held = new Map<ConversationId, ConversationUpdate[]>();
  const write = (conversationId: ConversationId, update: ConversationUpdate): void =>
    send(socket, { kind: 'conversation.update', conversationId, update });
  return {
    send: (conversationId, update) => {
      const buffer = held.get(conversationId);
      if (buffer === undefined) {
        write(conversationId, update);
      } else {
        buffer.push(update);
      }
    },
    hold: (conversationId) => {
      held.set(conversationId, []);
    },
    release: (conversationId) => {
      const buffer = held.get(conversationId) ?? [];
      held.delete(conversationId);
      for (const update of buffer) {
        write(conversationId, update);
      }
    },
  };
};

type TerminalHandler<M extends TerminalMethodName> = (
  client: TerminalClient,
  params: ParsedMethodParams<M>,
) => MethodResult<M> | Promise<MethodResult<M>>;

const terminalHandlers = (terminals: TerminalService): { [M in TerminalMethodName]: TerminalHandler<M> } => ({
  'terminal.inspect': (_client, { terminalId }) => terminals.inspect(terminalId),
  'terminal.attach': (client, { terminalId }) => terminals.attach(terminalId, client),
  'terminal.detach': (client, { terminalId }) => {
    terminals.detach(terminalId, client);
    return {};
  },
  'terminal.input': (_client, { terminalId, data }) => {
    terminals.input(terminalId, data);
    return {};
  },
  'terminal.resize': (_client, { terminalId, cols, rows }) => {
    terminals.resize(terminalId, cols, rows);
    return {};
  },
});

type FilesHandler<M extends FilesMethodName> = (
  client: FilesClient,
  params: ParsedMethodParams<M>,
) => MethodResult<M> | Promise<MethodResult<M>>;

const filesHandlers = (files: FileService): { [M in FilesMethodName]: FilesHandler<M> } => ({
  'files.list': async (_client, { projectId, path }) => ({ entries: await files.list(projectId, path) }),
  'files.find': (_client, { projectId, query }) => files.find(projectId, query),
  'files.watch': (client, { projectId, paths }) => {
    files.watch(client, projectId, paths);
    return {};
  },
});

type GitHandler<M extends GitMethodName> = (
  client: GitClient,
  params: ParsedMethodParams<M>,
) => Promise<MethodResult<M>> | MethodResult<M>;

const gitHandlers = (git: GitService): { [M in GitMethodName]: GitHandler<M> } => ({
  'git.status': async (_client, { projectId }) => ({ status: await git.status(projectId) }),
  'git.watch': (client, { projectId }) => {
    git.watch(client, projectId);
    return {};
  },
  'git.diff': async (_client, { projectId, target }) => ({ files: await git.diff(projectId, target) }),
  'git.stage': async (_client, { projectId, paths }) => {
    await git.stage(projectId, paths);
    return {};
  },
  'git.resolveConflict': async (_client, { projectId, path, resolution }) => {
    await git.resolveConflict(projectId, path, resolution);
    return {};
  },
  'git.unstage': async (_client, { projectId, paths }) => {
    await git.unstage(projectId, paths);
    return {};
  },
  'git.discard': async (_client, { projectId, section, paths }) => {
    await git.discard(projectId, section, paths);
    return {};
  },
  'git.commit': async (_client, { projectId, message }) => {
    await git.commit(projectId, message);
    return {};
  },
  'git.log': async (_client, { projectId, scope, skip, limit }) => ({
    history: await git.log(projectId, scope, skip, limit),
  }),
  'git.refs': async (_client, { projectId, query }) => ({ refs: await git.refs(projectId, query) }),
  'git.commitFiles': async (_client, { projectId, commit }) => ({ files: await git.commitFiles(projectId, commit) }),
  'git.checkout': async (_client, { projectId, commit }) => {
    await git.checkout(projectId, commit);
    return {};
  },
  'git.checkoutBranch': async (_client, { projectId, ref }) => ({ head: await git.checkoutBranch(projectId, ref) }),
  'git.createBranch': async (_client, { projectId, commit, name }) => {
    await git.createBranch(projectId, commit, name);
    return {};
  },
  'git.applyCommit': async (_client, { projectId, commit, action }) => ({
    outcome: await git.applyCommit(projectId, commit, action),
  }),
  'git.mergeSides': async (_client, { projectId, path }) => ({ sides: await git.mergeSides(projectId, path) }),
  'git.applyMerge': async (_client, { projectId, path, text, stage }) => {
    await git.applyMerge(projectId, path, text, stage);
    return {};
  },
  'git.localBranches': async (_client, { projectId }) => ({ branches: await git.localBranches(projectId) }),
  'git.remoteBranches': async (_client, { projectId, query, limit }) => ({
    branches: await git.remoteBranches(projectId, query, limit),
  }),
  'git.switchBranch': async (_client, { projectId, target }) => ({
    outcome: await git.switchBranch(projectId, target),
  }),
  'git.defaultBaseRef': async (_client, { projectId }) => await git.defaultBaseRef(projectId),
  'git.branchCompare': async (_client, { projectId, baseRef }) => ({
    compare: await git.branchCompare(projectId, baseRef),
  }),
  'git.searchBaseRefs': async (_client, { projectId, query, limit }) => ({
    refs: await git.searchBaseRefs(projectId, query, limit),
  }),
  'git.branchCommits': async (_client, { projectId, baseRef, limit }) =>
    await git.branchCommits(projectId, baseRef, limit),
  'git.branchFiles': async (_client, { projectId, mergeBase, head }) => ({
    files: await git.branchFiles(projectId, mergeBase, head),
  }),
  'git.lineTotals': async (_client, { projectId, mergeBase }) => ({
    totals: await git.lineTotals(projectId, mergeBase),
  }),
  'git.rebaseOntoBase': async (_client, { projectId, baseRef }) => ({
    outcome: await git.rebaseOntoBase(projectId, baseRef),
  }),
  'git.remote': async (_client, { projectId, action }) => ({ outcome: await git.remote(projectId, action) }),
  'git.rebaseStep': async (_client, { projectId }) => ({ inspection: await git.rebaseStep(projectId) }),
  'git.rebaseContinue': async (_client, { projectId, expected }) => ({
    result: await git.rebaseContinue(projectId, expected),
  }),
  'git.sequencer': async (_client, { projectId, operation, action, identity }) => ({
    outcome: await git.sequencer(projectId, operation, action, identity),
  }),
});

type ConversationHandler<M extends ConversationMethodName> = (
  client: SocketConversationClient,
  params: ParsedMethodParams<M>,
) => MethodResult<M> | Promise<MethodResult<M>>;

const conversationHandlers = (
  conversations: ConversationService,
): { [M in ConversationMethodName]: ConversationHandler<M> } => ({
  'conversation.attach': (client, { conversationId }) => conversations.attach(conversationId, client),
  'conversation.detach': (client, { conversationId }) => {
    conversations.detach(conversationId, client);
    return {};
  },
  'conversation.prompt': async (_client, { conversationId, text, attachments, steer }) => {
    await conversations.prompt(conversationId, { text, attachments }, steer);
    return {};
  },
  'conversation.queueSend': async (_client, { conversationId, messageId }) => {
    await conversations.queueSend(conversationId, messageId);
    return {};
  },
  'conversation.queueSendAll': async (_client, { conversationId }) => {
    await conversations.queueSendAll(conversationId);
    return {};
  },
  'conversation.queueEditing': async (client, { conversationId, messageId }) => {
    await conversations.queueEditing(conversationId, messageId, client);
    return {};
  },
  'conversation.queueEdit': async (_client, { conversationId, messageId, text }) => {
    await conversations.queueEdit(conversationId, messageId, text);
    return {};
  },
  'conversation.queueDelete': async (_client, { conversationId, messageId }) => {
    await conversations.queueDelete(conversationId, messageId);
    return {};
  },
  'conversation.queueMove': async (_client, { conversationId, messageId, beforeId }) => {
    await conversations.queueMove(conversationId, messageId, beforeId);
    return {};
  },
  'conversation.queueResume': async (_client, { conversationId }) => {
    await conversations.queueResume(conversationId);
    return {};
  },
  'conversation.queueClear': async (_client, { conversationId }) => {
    await conversations.queueClear(conversationId);
    return {};
  },
  'conversation.clipboard': async (_client, { conversationId }) => ({
    entries: await conversations.clipboard(conversationId),
  }),
  'conversation.dismissReminder': (_client, { conversationId }) => {
    conversations.dismissReminder(conversationId);
    return {};
  },
  'conversation.clipboardText': async (_client, { conversationId, entryId }) => ({
    text: await conversations.clipboardText(conversationId, entryId),
  }),
  'restart.resume': async (_client, { conversationIds }) => {
    await conversations.resumeAfterRestart(conversationIds);
    return {};
  },
  'restart.dismiss': (_client, { conversationIds }) => {
    conversations.dismissRestart(conversationIds);
    return {};
  },
  'conversation.continueInterrupted': async (_client, { conversationId }) => {
    await conversations.continueInterrupted(conversationId);
    return {};
  },
  'conversation.interrupt': async (_client, { conversationId }) => {
    await conversations.interrupt(conversationId);
    return {};
  },
  'conversation.answerPermission': (_client, { conversationId, requestId, answer }) => {
    conversations.answerPermission(conversationId, requestId, answer);
    return {};
  },
  'conversation.answerQuestion': (_client, { conversationId, requestId, answer }) => {
    conversations.answerQuestion(conversationId, requestId, answer);
    return {};
  },
  'conversation.listExternal': async () => ({ sessions: await conversations.listExternal() }),
  'conversation.fork': (_client, { conversationId, placement, prompt }) =>
    conversations.fork(conversationId, placement, prompt),
  'conversation.mcpServers': async (_client, { conversationId }) => ({
    servers: await conversations.mcpServers(conversationId),
  }),
  'conversation.mcpToggle': async (_client, { conversationId, name, enabled }) => {
    await conversations.mcpToggle(conversationId, name, enabled);
    return {};
  },
  'conversation.mcpReconnect': async (_client, { conversationId, name }) => {
    await conversations.mcpReconnect(conversationId, name);
    return {};
  },
  'conversation.import': (_client, { projectId, sessionId, paneId }) =>
    conversations.importSession(projectId, sessionId, paneId),
  'conversation.setModel': async (_client, { conversationId, model }) => {
    await conversations.setModel(conversationId, model);
    return {};
  },
  'conversation.setEffort': async (_client, { conversationId, effort }) => {
    await conversations.setEffort(conversationId, effort);
    return {};
  },
  'conversation.setRemoteControl': async (_client, { conversationId, enabled }) => {
    await conversations.setRemoteControl(conversationId, enabled);
    return {};
  },
  'conversation.setPermissionMode': async (_client, { conversationId, mode }) => {
    await conversations.setPermissionMode(conversationId, mode);
    return {};
  },
  'conversation.markSeen': (_client, { conversationId }) => {
    conversations.markSeen(conversationId);
    return {};
  },
  'conversation.image': (_client, { conversationId, itemId, index }) =>
    conversations.image(conversationId, itemId, index),
  'conversation.rewindPreview': async (_client, { conversationId, messageId }) => ({
    files: await conversations.rewindPreview(conversationId, messageId),
  }),
  'conversation.rewind': (_client, { conversationId, messageId, conversation, files }) =>
    conversations.rewind(conversationId, messageId, { conversation, files }),
});

type TodoImageHandler<M extends TodoImageMethodName> = (params: ParsedMethodParams<M>) => Promise<MethodResult<M>>;

const todoImageHandlers = (images: TodoImagesApi): { [M in TodoImageMethodName]: TodoImageHandler<M> } => ({
  'todoImage.attach': async ({ projectId, todoId, images: uploads }) => ({
    imageIds: await images.attach(projectId, todoId, uploads),
  }),
  'todoImage.remove': async ({ projectId, todoId, imageId }) => {
    await images.remove(projectId, todoId, imageId);
    return {};
  },
  'todoImage.read': ({ projectId, todoId, imageId }) => images.read(projectId, todoId, imageId),
});

type WorktreeHandler<M extends WorktreeMethodName> = (params: ParsedMethodParams<M>) => Promise<MethodResult<M>>;

const worktreeHandlers = (worktrees: WorktreeApi): { [M in WorktreeMethodName]: WorktreeHandler<M> } => ({
  'worktree.context': ({ parentId }) => worktrees.context(parentId),
  'worktree.create': (request) => worktrees.create(request),
  'worktree.dismissCreation': async ({ creationId }) => {
    worktrees.dismissCreation(creationId);
    return {};
  },
  'worktree.loss': ({ projectId }) => worktrees.loss(projectId),
  'worktree.delete': async ({ projectId, force }) => ({ outcome: await worktrees.delete(projectId, force) }),
  'worktree.deleteBranch': async ({ parentId, branch }) => {
    await worktrees.deleteBranch(parentId, branch);
    return {};
  },
  'worktree.setNote': async ({ projectId, note }) => {
    await worktrees.setNote(projectId, note);
    return {};
  },
  'worktree.setSettings': async ({ projectId, settings }) => {
    await worktrees.setSettings(projectId, settings);
    return {};
  },
  'worktree.runCleanup': async () => ({ report: await worktrees.runCleanup() }),
});

export const listen = (
  socketPath: string,
  { workspace, terminals, conversations, files, git, worktrees, agents, todoImages }: CoreServices,
  options: ServerOptions = {},
): Promise<CoreServer> => {
  const clients = new Set<net.Socket>();
  const terminalClients = new Map<net.Socket, TerminalClient>();
  const conversationClients = new Map<net.Socket, SocketConversationClient>();
  const filesClients = new Map<net.Socket, FilesClient>();
  const gitClients = new Map<net.Socket, GitClient>();
  const runTerminalMethod = terminalHandlers(terminals);
  const runConversationMethod = conversationHandlers(conversations);
  const runFilesMethod = filesHandlers(files);
  const runGitMethod = gitHandlers(git);
  const runWorktreeMethod = worktreeHandlers(worktrees);
  const runTodoImageMethod = todoImageHandlers(todoImages);
  const reportInternalError = options.onInternalError ?? ((error: unknown) => console.error(error));

  const unsubscribe = workspace.subscribe(({ revision, event }) => {
    for (const socket of clients) {
      send(socket, { kind: 'event', revision, event });
    }
  });
  const unsubscribeStatus = terminals.subscribeStatus((terminalId, status) => {
    for (const socket of clients) {
      send(socket, { kind: 'terminal.status', terminalId, status });
    }
  });

  const unsubscribeConversationStatus = conversations.subscribeStatus((conversationId, status) => {
    for (const socket of clients) {
      send(socket, { kind: 'conversation.status', conversationId, status });
    }
  });

  const unsubscribeRestart = conversations.subscribeRestart((report) => {
    for (const socket of clients) {
      send(socket, { kind: 'restart.changed', report });
    }
  });

  const unsubscribeUsage = conversations.subscribeUsage((usage) => {
    for (const socket of clients) {
      send(socket, { kind: 'usage.changed', usage });
    }
  });

  const unsubscribeCreations = worktrees.subscribe((creations) => {
    for (const socket of clients) {
      send(socket, { kind: 'worktree.creations', creations: [...creations] });
    }
  });

  const reportFailure = (socket: net.Socket, id: number, error: unknown): void => {
    if (error instanceof CommandError) {
      sendError(socket, id, error.code, error.message);
    } else {
      reportInternalError(error);
      sendError(socket, id, 'internal', 'internal error');
    }
  };

  const handleRequest = async (socket: net.Socket, request: ClientMessage): Promise<void> => {
    if (!isMethodName(request.method)) {
      sendError(socket, request.id, 'unknown_method', `unknown method ${request.method}`);
      return;
    }
    const parsed = methods[request.method].params.safeParse(request.params);
    if (!parsed.success) {
      sendError(socket, request.id, 'invalid_params', z.prettifyError(parsed.error));
      return;
    }
    const method = request.method;
    if (isTerminalMethodName(method)) {
      const client = terminalClients.get(socket);
      if (client === undefined) {
        return;
      }
      try {
        const handler = runTerminalMethod[method] as TerminalHandler<typeof method>;
        const value = handler(client, parsed.data as ParsedMethodParams<typeof method>);
        const result = value instanceof Promise ? await value : value;
        send(socket, { kind: 'result', id: request.id, result });
      } catch (error) {
        reportFailure(socket, request.id, error);
      }
      return;
    }
    if (isFilesMethodName(method)) {
      const client = filesClients.get(socket);
      if (client === undefined) {
        return;
      }
      try {
        const handler = runFilesMethod[method] as FilesHandler<typeof method>;
        const result = await handler(client, parsed.data as ParsedMethodParams<typeof method>);
        send(socket, { kind: 'result', id: request.id, result });
      } catch (error) {
        reportFailure(socket, request.id, error);
      }
      return;
    }
    if (isGitMethodName(method)) {
      const client = gitClients.get(socket);
      if (client === undefined) {
        return;
      }
      try {
        const handler = runGitMethod[method] as GitHandler<typeof method>;
        const result = await handler(client, parsed.data as ParsedMethodParams<typeof method>);
        send(socket, { kind: 'result', id: request.id, result });
      } catch (error) {
        reportFailure(socket, request.id, error);
      }
      return;
    }
    if (isAgentsMethodName(method)) {
      try {
        const params = parsed.data as ParsedMethodParams<'agents.workOnTodos'>;
        send(socket, { kind: 'result', id: request.id, result: await agents.workOnTodos(params.projectId) });
      } catch (error) {
        reportFailure(socket, request.id, error);
      }
      return;
    }
    if (isTodoImageMethodName(method)) {
      try {
        const handler = runTodoImageMethod[method] as TodoImageHandler<typeof method>;
        const result = await handler(parsed.data as ParsedMethodParams<typeof method>);
        send(socket, { kind: 'result', id: request.id, result });
      } catch (error) {
        reportFailure(socket, request.id, error);
      }
      return;
    }
    if (isWorktreeMethodName(method)) {
      try {
        const handler = runWorktreeMethod[method] as WorktreeHandler<typeof method>;
        const result = await handler(parsed.data as ParsedMethodParams<typeof method>);
        send(socket, { kind: 'result', id: request.id, result });
      } catch (error) {
        reportFailure(socket, request.id, error);
      }
      return;
    }
    if (isConversationMethodName(method)) {
      const client = conversationClients.get(socket);
      if (client === undefined) {
        return;
      }
      const params = parsed.data as ParsedMethodParams<typeof method>;
      const holding =
        method === 'conversation.attach' ? (params as ParsedMethodParams<'conversation.attach'>).conversationId : null;
      if (holding !== null) {
        client.hold(holding);
      }
      try {
        const handler = runConversationMethod[method] as ConversationHandler<typeof method>;
        const value = handler(client, params);
        const result = value instanceof Promise ? await value : value;
        send(socket, { kind: 'result', id: request.id, result });
      } catch (error) {
        reportFailure(socket, request.id, error);
      } finally {
        if (holding !== null) {
          client.release(holding);
        }
      }
      return;
    }
    try {
      const result = await workspace.execute(method, parsed.data as ParsedMethodParams<typeof method>);
      send(socket, { kind: 'result', id: request.id, result });
    } catch (error) {
      reportFailure(socket, request.id, error);
    }
  };

  const handleLine = (socket: net.Socket, line: string): void => {
    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch {
      sendError(socket, null, 'invalid_message', 'message is not valid JSON');
      return;
    }
    const request = ClientMessage.safeParse(payload);
    if (!request.success) {
      sendError(socket, null, 'invalid_message', z.prettifyError(request.error));
      return;
    }
    void handleRequest(socket, request.data);
  };

  const server = net.createServer((socket) => {
    clients.add(socket);
    terminalClients.set(socket, terminalClient(socket));
    conversationClients.set(socket, conversationClient(socket));
    filesClients.set(socket, {
      changed: (projectId, path) => send(socket, { kind: 'files.changed', projectId, path }),
    });
    gitClients.set(socket, {
      changed: (projectId) => send(socket, { kind: 'git.changed', projectId }),
    });
    socket.setEncoding('utf8');
    send(socket, {
      kind: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      workspace: workspace.state,
      terminals: Object.fromEntries(terminals.statuses()),
      conversations: Object.fromEntries(conversations.statuses()),
      restart: conversations.restartReport(),
      usage: conversations.usage(),
      creations: worktrees.creations,
    });
    const decoder = new LineDecoder();
    socket.on('data', (chunk: string) => {
      let lines: string[];
      try {
        lines = decoder.push(chunk);
      } catch (error) {
        if (error instanceof FrameTooLargeError) {
          sendError(socket, null, 'invalid_message', error.message);
          socket.end();
          return;
        }
        throw error;
      }
      for (const line of lines) {
        handleLine(socket, line);
      }
    });
    const forget = (): void => {
      clients.delete(socket);
      const client = terminalClients.get(socket);
      if (client !== undefined) {
        terminalClients.delete(socket);
        terminals.detachAll(client);
      }
      const conversationClientOfSocket = conversationClients.get(socket);
      if (conversationClientOfSocket !== undefined) {
        conversationClients.delete(socket);
        conversations.detachAll(conversationClientOfSocket);
      }
      const filesClient = filesClients.get(socket);
      if (filesClient !== undefined) {
        filesClients.delete(socket);
        files.unwatchAll(filesClient);
      }
      const gitClient = gitClients.get(socket);
      if (gitClient !== undefined) {
        gitClients.delete(socket);
        git.unwatchAll(gitClient);
      }
    };
    socket.on('close', forget);
    socket.on('error', forget);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve({
        close: () =>
          new Promise<void>((resolveClose) => {
            unsubscribe();
            unsubscribeStatus();
            unsubscribeConversationStatus();
            unsubscribeRestart();
            unsubscribeUsage();
            unsubscribeCreations();
            for (const socket of clients) {
              socket.destroy();
            }
            server.close(() => resolveClose());
          }),
      });
    });
  });
};
