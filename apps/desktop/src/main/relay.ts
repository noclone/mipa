import net from 'node:net';
import { LineDecoder } from '@mipa/protocol';
import { ipcMain, type WebContents } from 'electron';
import { IpcChannel } from '../shared/bridge';

interface Connection {
  readonly id: number;
  readonly socket: net.Socket;
}

const openSocket = (socketPath: string): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolve(socket);
    });
  });

export const registerCoreRelay = (ensureCore: () => Promise<string>): void => {
  let nextConnectionId = 1;
  const connections = new Map<number, Connection>();
  const watched = new WeakSet<WebContents>();

  const closeConnection = (contents: WebContents): void => {
    connections.get(contents.id)?.socket.destroy();
    connections.delete(contents.id);
  };

  ipcMain.handle(IpcChannel.coreConnect, async (event) => {
    const contents = event.sender;
    closeConnection(contents);
    if (!watched.has(contents)) {
      watched.add(contents);
      contents.once('destroyed', () => closeConnection(contents));
    }
    const socket = await openSocket(await ensureCore());
    const id = nextConnectionId++;
    connections.set(contents.id, { id, socket });
    socket.setEncoding('utf8');
    const decoder = new LineDecoder();
    let failure: string | null = null;
    socket.on('data', (chunk: string) => {
      let lines: string[];
      try {
        lines = decoder.push(chunk);
      } catch (error) {
        failure = (error as Error).message;
        socket.destroy();
        return;
      }
      if (!contents.isDestroyed()) {
        for (const line of lines) {
          contents.send(IpcChannel.coreMessage, id, line);
        }
      }
    });
    socket.on('error', (error) => {
      failure = error.message;
    });
    socket.on('close', () => {
      if (connections.get(contents.id)?.id === id) {
        connections.delete(contents.id);
      }
      if (!contents.isDestroyed()) {
        contents.send(IpcChannel.coreClosed, id, failure);
      }
    });
    return id;
  });

  ipcMain.on(IpcChannel.coreSend, (event, connectionId: unknown, message: unknown) => {
    const connection = connections.get(event.sender.id);
    if (
      connection !== undefined &&
      connection.id === connectionId &&
      typeof message === 'string' &&
      !message.includes('\n')
    ) {
      connection.socket.write(`${message}\n`);
    }
  });

  ipcMain.on(IpcChannel.coreDisconnect, (event, connectionId: unknown) => {
    if (connections.get(event.sender.id)?.id === connectionId) {
      closeConnection(event.sender);
    }
  });
};
