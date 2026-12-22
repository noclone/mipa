import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CoreClient, CoreRequestError } from '@mipa/client';
import { connectUnixSocket } from '@mipa/client/unix-socket';
import { emptyWorkspace, TerminalId, type TerminalStatus } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from './conversations/fake-provider';
import { ConversationManager } from './conversations/manager';
import { CommandError } from './errors';
import { FileManager } from './files';
import { GitManager } from './git';
import { type CoreServer, listen } from './server';
import type {
  TerminalClient,
  TerminalCommands,
  TerminalService,
  TerminalSnapshot,
  TerminalStatusListener,
} from './terminals';
import { Workspace } from './workspace';
import { WorktreeService } from './worktrees/service';

const known = TerminalId.parse('known');

class FakeTerminals implements TerminalService {
  readonly calls: string[] = [];
  readonly clients = new Set<TerminalClient>();
  keepDetachedClients = false;

  async inspect(terminalId: TerminalId): Promise<{ foregroundProcess: string | null }> {
    this.#require(terminalId);
    return { foregroundProcess: 'vim' };
  }

  attach(terminalId: TerminalId, client: TerminalClient): TerminalSnapshot {
    this.#require(terminalId);
    client.send(terminalId, 'covered-by-snapshot');
    this.clients.add(client);
    setImmediate(() => client.send(terminalId, 'after-snapshot'));
    return { snapshot: 'screen', cols: 80, rows: 24 };
  }

  detach(terminalId: TerminalId, client: TerminalClient): void {
    this.calls.push(`detach ${terminalId}`);
    if (!this.keepDetachedClients) {
      this.clients.delete(client);
    }
  }

  detachAll(client: TerminalClient): void {
    this.calls.push('detachAll');
    this.clients.delete(client);
  }

  input(terminalId: TerminalId, data: string): void {
    this.#require(terminalId);
    this.calls.push(`input ${terminalId} ${data}`);
    for (const client of this.clients) {
      client.send(terminalId, `echo ${data}`);
    }
  }

  resize(terminalId: TerminalId, cols: number, rows: number): void {
    this.#require(terminalId);
    this.calls.push(`resize ${terminalId} ${cols}x${rows}`);
  }

  screenText(terminalId: TerminalId): string {
    this.#require(terminalId);
    return 'screen';
  }

  commands(terminalId: TerminalId, limit: number): TerminalCommands {
    this.#require(terminalId);
    return {
      reported: true,
      commands: [{ command: `last ${limit}`, output: 'out', exitCode: 0, running: false, truncated: false }],
    };
  }

  readonly statusListeners = new Set<TerminalStatusListener>();

  statuses(): ReadonlyMap<TerminalId, TerminalStatus> {
    return new Map([[known, { cwd: '/work', foregroundProcess: null }]]);
  }

  subscribeStatus(listener: TerminalStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  #require(terminalId: TerminalId): void {
    if (terminalId !== known) {
      throw new CommandError('not_found', `terminal ${terminalId} does not exist`);
    }
  }
}

let directory: string;
let server: CoreServer;
let terminals: FakeTerminals;
const clients: CoreClient[] = [];

const connect = async (): Promise<CoreClient> => {
  const client = await CoreClient.connect(await connectUnixSocket(path.join(directory, 'core.sock')));
  clients.push(client);
  return client;
};

const waitFor = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-server-terminals-'));
  terminals = new FakeTerminals();
  const workspace = new Workspace(emptyWorkspace());
  server = await listen(
    path.join(directory, 'core.sock'),
    {
      workspace,
      terminals,
      conversations: new ConversationManager(workspace, {
        provider: new FakeProvider(),
        newId: () => 'id',
        now: () => 0,
      }),
      files: new FileManager(workspace),
      git: new GitManager(workspace),
      worktrees: new WorktreeService({ workspace, input: () => undefined, isBusy: () => false, newId: randomUUID }),
      agents: {
        workOnTodos: async () => {
          throw new Error('no agents in this test');
        },
      },
      todoImages: {
        attach: async () => {
          throw new Error('no TODO images in this test');
        },
        remove: async () => undefined,
        read: async () => {
          throw new Error('no TODO images in this test');
        },
      },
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
  await server.close();
  await rm(directory, { recursive: true, force: true });
});

describe('terminal methods over the socket', () => {
  it('delivers the snapshot first, then only the output sent after it', async () => {
    const client = await connect();
    const seen: string[] = [];
    await client.attachTerminal(known, {
      snapshot: ({ snapshot, cols, rows }) => seen.push(`snapshot ${snapshot} ${cols}x${rows}`),
      output: (data) => seen.push(`output ${data}`),
    });
    await waitFor(() => seen.length === 2);
    expect(seen).toEqual(['snapshot screen 80x24', 'output after-snapshot']);
  });

  it('drops output still in flight after a detach, and allows attaching again', async () => {
    const client = await connect();
    const seen: string[] = [];
    const handlers = { snapshot: () => seen.push('snapshot'), output: (data: string) => seen.push(data) };
    const attachment = await client.attachTerminal(known, handlers);
    await expect(client.attachTerminal(known, handlers)).rejects.toThrow('already attached');
    await waitFor(() => seen.length === 2);
    terminals.keepDetachedClients = true;
    await attachment.detach();
    await client.request('terminal.input', { terminalId: known, data: 'late' });
    terminals.clients.clear();
    await client.attachTerminal(known, handlers);
    await waitFor(() => seen.length === 4);
    expect(seen).toEqual(['snapshot', 'after-snapshot', 'snapshot', 'after-snapshot']);
    expect(terminals.calls).toEqual(['detach known', 'input known late']);
  });

  it('forwards input, resize and detach', async () => {
    const client = await connect();
    await client.request('terminal.input', { terminalId: known, data: 'ls\r' });
    await client.request('terminal.resize', { terminalId: known, cols: 120, rows: 40 });
    await client.request('terminal.detach', { terminalId: known });
    expect(await client.request('terminal.inspect', { terminalId: known })).toEqual({ foregroundProcess: 'vim' });
    expect(await client.request('terminal.commands', { terminalId: known, limit: 3 })).toEqual({
      reported: true,
      commands: [{ command: 'last 3', output: 'out', exitCode: 0, running: false, truncated: false }],
    });
    expect(terminals.calls).toEqual(['input known ls\r', 'resize known 120x40', 'detach known']);
  });

  it('sends the terminal statuses on connection, then every change', async () => {
    const client = await connect();
    expect([...client.terminalStatuses]).toEqual([[known, { cwd: '/work', foregroundProcess: null }]]);
    const received: unknown[] = [];
    client.subscribeTerminalStatus((terminalId, status) => received.push([terminalId, status]));
    const moved = { cwd: '/work/sub', foregroundProcess: 'vim' };
    for (const listener of terminals.statusListeners) {
      listener(known, moved);
    }
    await waitFor(() => received.length === 1);
    expect(client.terminalStatuses.get(known)).toEqual(moved);
    for (const listener of terminals.statusListeners) {
      listener(known, null);
    }
    await waitFor(() => received.length === 2);
    expect(client.terminalStatuses.has(known)).toBe(false);
  });

  it('reports unknown terminals and invalid sizes', async () => {
    const client = await connect();
    await expect(
      client.request('terminal.input', { terminalId: TerminalId.parse('other'), data: 'x' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    const tooWide = client.request('terminal.resize', { terminalId: known, cols: 5000, rows: 40 });
    await expect(tooWide).rejects.toBeInstanceOf(CoreRequestError);
    await expect(tooWide).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('detaches a client from every terminal when its connection closes', async () => {
    const client = await connect();
    await client.attachTerminal(known, { snapshot: () => undefined, output: () => undefined });
    expect(terminals.clients.size).toBe(1);
    client.close();
    await waitFor(() => terminals.calls.includes('detachAll'));
    expect(terminals.clients.size).toBe(0);
  });
});
