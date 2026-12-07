import fs from 'node:fs';
import net from 'node:net';
import pty from 'node-pty';

const socketPath = process.argv[2];
const maxBufferLength = 200_000;

const shell = pty.spawn('bash', ['--norc', '--noprofile'], {
  name: 'xterm-256color',
  cols: 80,
  rows: 24,
  cwd: process.cwd(),
  env: process.env,
});

let buffer = '';
const clients = new Set();

const send = (socket, message) => {
  socket.write(`${JSON.stringify(message)}\n`);
};

shell.onData((data) => {
  buffer = (buffer + data).slice(-maxBufferLength);
  for (const socket of clients) {
    send(socket, { type: 'data', data });
  }
});

const shutdown = () => {
  shell.kill();
  server.close();
  for (const socket of clients) {
    socket.destroy();
  }
  fs.rmSync(socketPath, { force: true });
  process.exit(0);
};

const handle = (message) => {
  if (message.type === 'input') {
    shell.write(message.data);
  } else if (message.type === 'resize') {
    shell.resize(message.cols, message.rows);
  } else if (message.type === 'shutdown') {
    shutdown();
  }
};

const server = net.createServer((socket) => {
  clients.add(socket);
  send(socket, {
    type: 'hello',
    daemonPid: process.pid,
    shellPid: shell.pid,
    versions: {
      electron: process.versions.electron ?? null,
      node: process.versions.node,
      modules: process.versions.modules,
    },
    replay: buffer,
  });
  let pending = '';
  socket.on('data', (chunk) => {
    pending += chunk.toString('utf8');
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (line.length > 0) {
        handle(JSON.parse(line));
      }
    }
  });
  socket.on('close', () => clients.delete(socket));
  socket.on('error', () => clients.delete(socket));
});

fs.rmSync(socketPath, { force: true });
server.listen(socketPath);
