import net from 'node:net';
import {
  ClientMessage,
  type ConversationId,
  type ConversationUpdate,
  type ErrorCode,
  encodeMessage,
  FrameTooLargeError,
  isMethodName,
  LineDecoder,
  methods,
  type ParsedMethodParams,
  PROTOCOL_VERSION,
  type ServerMessage,
} from '@mipa/protocol';
import { z } from 'zod';
import type { ConversationClient } from './conversations/manager';
import { CommandError } from './errors';
import { type CoreServices, createMethodRunner, isClientMethodName, type MethodClients } from './method-runner';
import type { TerminalClient } from './terminals';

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

interface SocketClients extends MethodClients {
  readonly conversation: SocketConversationClient;
}

export const listen = (
  socketPath: string,
  services: CoreServices,
  options: ServerOptions = {},
): Promise<CoreServer> => {
  const { workspace, terminals, conversations, files, git, worktrees } = services;
  const runner = createMethodRunner(services);
  const clients = new Set<net.Socket>();
  const clientsOf = new Map<net.Socket, SocketClients>();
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

  const unsubscribeForgotten = worktrees.subscribeForgotten((names) => {
    for (const socket of clients) {
      send(socket, { kind: 'worktree.forgotten', names: [...names] });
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
    if (isClientMethodName(method)) {
      const clients = clientsOf.get(socket);
      if (clients === undefined) {
        return;
      }
      const holding =
        method === 'conversation.attach'
          ? (parsed.data as ParsedMethodParams<'conversation.attach'>).conversationId
          : null;
      if (holding !== null) {
        clients.conversation.hold(holding);
      }
      try {
        const result = await runner.runWithClients(method, parsed.data as ParsedMethodParams<typeof method>, clients);
        send(socket, { kind: 'result', id: request.id, result });
      } catch (error) {
        reportFailure(socket, request.id, error);
      } finally {
        if (holding !== null) {
          clients.conversation.release(holding);
        }
      }
      return;
    }
    try {
      const result = await runner.run(method, parsed.data as ParsedMethodParams<typeof method>);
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
    clientsOf.set(socket, {
      terminal: terminalClient(socket),
      conversation: conversationClient(socket),
      files: {
        changed: (projectId, path) => send(socket, { kind: 'files.changed', projectId, path }),
        contentChanged: (projectId, path) => send(socket, { kind: 'files.contentChanged', projectId, path }),
      },
      git: { changed: (projectId) => send(socket, { kind: 'git.changed', projectId }) },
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
      const socketClients = clientsOf.get(socket);
      if (socketClients !== undefined) {
        clientsOf.delete(socket);
        terminals.detachAll(socketClients.terminal);
        conversations.detachAll(socketClients.conversation);
        files.unwatchAll(socketClients.files);
        git.unwatchAll(socketClients.git);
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
            unsubscribeForgotten();
            for (const socket of clients) {
              socket.destroy();
            }
            server.close(() => resolveClose());
          }),
      });
    });
  });
};
