import net from 'node:net';
import { LineDecoder } from '@mipa/protocol';
import type { Transport } from './client';

export const connectUnixSocket = (socketPath: string): Promise<Transport> =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    socket.setEncoding('utf8');
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolve(socketTransport(socket));
    });
  });

const socketTransport = (socket: net.Socket): Transport => ({
  send: (message) => {
    socket.write(`${message}\n`);
  },
  close: () => {
    socket.destroy();
  },
  start: (handlers) => {
    const decoder = new LineDecoder();
    let closeError: Error | undefined;
    socket.on('data', (chunk: string) => {
      let lines: string[];
      try {
        lines = decoder.push(chunk);
      } catch (error) {
        closeError = error as Error;
        socket.destroy();
        return;
      }
      for (const line of lines) {
        handlers.message(line);
      }
    });
    socket.on('error', (error) => {
      closeError = error;
    });
    socket.on('close', () => handlers.closed(closeError));
  },
});
