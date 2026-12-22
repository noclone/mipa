import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  ConnectionClosedError,
  CoreClient,
  CoreRequestError,
  ProtocolError,
  ProtocolMismatchError,
} from '@mipa/client';
import { connectUnixSocket } from '@mipa/client/unix-socket';
import { emptyWorkspace, GroupId, LineDecoder, PROTOCOL_VERSION, type ServerMessage } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from './conversations/fake-provider';
import { ConversationManager } from './conversations/manager';
import { FileManager } from './files';
import { GitManager } from './git';
import { type CoreServer, listen } from './server';
import { TerminalManager } from './terminals';
import { TodoImageStore } from './todos/todo-images';
import { Workspace } from './workspace';
import { WorktreeService } from './worktrees/service';

let directory: string;
let socketPath: string;
let server: CoreServer;
let workspace: Workspace;
let terminals: TerminalManager;
let conversations: ConversationManager;
let todoImages: TodoImageStore;
const clients: CoreClient[] = [];

const connect = async (): Promise<CoreClient> => {
  const client = await CoreClient.connect(await connectUnixSocket(socketPath));
  clients.push(client);
  return client;
};

const rawExchange = (lines: string[], expected: number): Promise<ServerMessage[]> =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    socket.setEncoding('utf8');
    const decoder = new LineDecoder();
    const received: ServerMessage[] = [];
    socket.on('error', reject);
    socket.on('data', (chunk: string) => {
      for (const line of decoder.push(chunk)) {
        received.push(JSON.parse(line) as ServerMessage);
      }
      if (received.length >= expected) {
        socket.destroy();
        resolve(received);
      }
    });
    socket.on('connect', () => {
      socket.write(lines.map((line) => `${line}\n`).join(''));
    });
  });

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-core-test-'));
  socketPath = path.join(directory, 'core.sock');
  workspace = new Workspace(emptyWorkspace());
  terminals = new TerminalManager(workspace, { shell: { file: '/bin/sh', args: [] } });
  terminals.start();
  conversations = new ConversationManager(workspace, {
    provider: new FakeProvider(),
    newId: () => crypto.randomUUID(),
    now: () => 0,
  });
  conversations.start();
  todoImages = new TodoImageStore(path.join(directory, 'todo-images'), {
    workspace,
    newId: () => crypto.randomUUID(),
    now: () => 0,
    log: () => undefined,
  });
  await todoImages.open();
  server = await listen(
    socketPath,
    {
      workspace,
      terminals,
      conversations,
      files: new FileManager(workspace),
      git: new GitManager(workspace),
      worktrees: new WorktreeService({ workspace, input: () => undefined, isBusy: () => false, newId: randomUUID }),
      agents: {
        workOnTodos: async () => {
          throw new Error('no agents in this test');
        },
      },
      todoImages,
      externalTools: {
        list: () => ({ tools: [] }),
        call: async () => {
          throw new Error('no external tools in this test');
        },
      },
    },
    { onInternalError: () => undefined },
  );
});

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  todoImages.dispose();
  conversations.dispose();
  terminals.dispose();
  await server.close();
  await rm(directory, { recursive: true, force: true });
});

describe('core server and client', () => {
  it('sends the current workspace on connection', async () => {
    await workspace.execute('group.create', { name: 'work' });
    const client = await connect();
    expect(client.workspace).toEqual(workspace.state);
  });

  it('updates every mirror before the caller gets its result', async () => {
    const caller = await connect();
    const observer = await connect();
    const observed: string[] = [];
    observer.subscribe((_state, event) => observed.push(event.type));

    const { projectId } = await caller.request('project.add', { rootPath: directory });

    expect(caller.workspace.projects.map((project) => project.id)).toEqual([projectId]);
    expect(caller.workspace.revision).toBe(workspace.state.revision);
    expect(caller.workspace.activeProjectId).toBe(projectId);
    await expect.poll(() => observer.workspace).toEqual(workspace.state);
    expect(observed).toEqual(['project.added', 'project.activated']);
  });

  it('lists a project directory and tells a watching client when it changes', async () => {
    const client = await connect();
    const { projectId } = await client.request('project.add', { rootPath: directory });
    await writeFile(path.join(directory, 'notes.txt'), 'hello');
    const { entries } = await client.request('files.list', { projectId, path: '' });
    expect(entries).toContainEqual({ name: 'notes.txt', kind: 'file', ignored: false });

    const changes: string[] = [];
    client.subscribeFilesChanged((changedProject, changedPath) => changes.push(`${changedProject}:${changedPath}`));
    await client.request('files.watch', { projectId, paths: [''], files: [] });
    await writeFile(path.join(directory, 'added.txt'), 'new');
    await expect.poll(() => changes).toEqual([`${projectId}:`]);

    const outside = await client.request('files.list', { projectId, path: '../etc' }).catch((e: unknown) => e);
    expect((outside as CoreRequestError).code).toBe('invalid_params');
  });

  it('attaches, reads and removes the images of a TODO item', async () => {
    const client = await connect();
    const { projectId } = await client.request('project.add', { rootPath: directory });
    const { todoId } = await client.request('todo.add', { projectId, text: 'look at this' });
    const data = Buffer.from('png bytes').toString('base64');

    const { imageIds } = await client.request('todoImage.attach', {
      projectId,
      todoId,
      images: [{ mediaType: 'image/png', data }],
    });

    const item = () => client.workspace.projects[0]?.todos[0];
    expect(item()?.images).toEqual([{ id: imageIds[0], mediaType: 'image/png', bytes: 9 }]);
    const [imageId] = imageIds;
    if (imageId === undefined) {
      throw new Error('no image id');
    }
    expect(await client.request('todoImage.read', { projectId, todoId, imageId })).toEqual({
      mediaType: 'image/png',
      data,
    });
    await client.request('todoImage.remove', { projectId, todoId, imageId });
    expect(item()?.images).toEqual([]);
    const gone = await client.request('todoImage.read', { projectId, todoId, imageId }).catch((e: unknown) => e);
    expect((gone as CoreRequestError).code).toBe('not_found');
  });

  it('turns command failures into typed errors', async () => {
    const client = await connect();
    const notFound = await client.request('group.delete', { groupId: GroupId.parse('nope') }).catch((e: unknown) => e);
    expect(notFound).toBeInstanceOf(CoreRequestError);
    expect((notFound as CoreRequestError).code).toBe('not_found');

    const invalid = await client.request('project.add', { rootPath: 'relative' }).catch((e: unknown) => e);
    expect((invalid as CoreRequestError).code).toBe('invalid_params');

    expect(client.closed).toBe(false);
  });

  it('answers malformed messages and unknown methods without dropping the connection', async () => {
    const messages = await rawExchange(
      ['not json', '{"kind":"request"}', '{"kind":"request","id":7,"method":"nope","params":{}}'],
      4,
    );
    expect(messages.map((message) => message.kind)).toEqual(['hello', 'error', 'error', 'error']);
    expect(
      messages.slice(1).map((message) => (message.kind === 'error' ? [message.id, message.error.code] : null)),
    ).toEqual([
      [null, 'invalid_message'],
      [null, 'invalid_message'],
      [7, 'unknown_method'],
    ]);
  });

  it('rejects pending requests and notifies listeners when the core goes away', async () => {
    const client = await connect();
    const closed = new Promise<Error>((resolve) => client.onClose(resolve));
    await server.close();
    expect(await closed).toBeInstanceOf(ConnectionClosedError);
    await expect(client.request('group.create', { name: 'late' })).rejects.toBeInstanceOf(ConnectionClosedError);
  });

  it('refuses a core that does not say hello', async () => {
    const silentPath = path.join(directory, 'silent.sock');
    const silent = net.createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(silentPath, resolve));
    try {
      const transport = await connectUnixSocket(silentPath);
      await expect(CoreClient.connect(transport, { helloTimeoutMs: 50 })).rejects.toBeInstanceOf(ProtocolError);
    } finally {
      silent.close();
    }
  });

  it('reports the protocol of a core from another version, even when the rest of its hello is unreadable', async () => {
    const oldPath = path.join(directory, 'old.sock');
    const old = net.createServer((socket) => {
      socket.write(
        `${JSON.stringify({ kind: 'hello', protocolVersion: PROTOCOL_VERSION - 1, workspace: 'old shape' })}\n`,
      );
    });
    await new Promise<void>((resolve) => old.listen(oldPath, resolve));
    try {
      const transport = await connectUnixSocket(oldPath);
      const error = await CoreClient.connect(transport).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ProtocolMismatchError);
      expect(error).toMatchObject({ coreVersion: PROTOCOL_VERSION - 1, clientVersion: PROTOCOL_VERSION });
    } finally {
      old.close();
    }
  });
});
