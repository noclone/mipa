import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startDaemon } from '@mipa/core';
import { TerminalId } from '@mipa/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type CoreLink, createCoreLink, createMipaMcpServer } from './index';

let directory: string;
const cleanups: (() => Promise<void> | void)[] = [];

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-mcp-test-'));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  await rm(directory, { recursive: true, force: true });
});

const startCore = async () => {
  const daemon = await startDaemon(
    { runtimeDir: path.join(directory, 'run'), stateDir: path.join(directory, 'state') },
    () => undefined,
  );
  cleanups.push(() => daemon.stop());
  return daemon;
};

const connect = async (
  link: CoreLink,
  { terminalId = null, servedByMipa = false }: { terminalId?: TerminalId | null; servedByMipa?: boolean } = {},
): Promise<Client> => {
  const server = createMipaMcpServer({ link, terminalId, servedByMipa });
  const client = new Client({ name: 'test', version: '1' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  cleanups.push(async () => {
    await client.close();
    link.close();
  });
  return client;
};

const textOf = (result: Awaited<ReturnType<Client['callTool']>>): string =>
  (result.content as { text: string }[])[0]?.text ?? '';

describe('mipa MCP server', () => {
  it('serves the tools of the core, without the one that needs a mipa conversation', async () => {
    const { socketPath } = await startCore();
    const client = await connect(createCoreLink(socketPath));
    const { tools } = await client.listTools();
    const named = new Map(tools.map((tool) => [tool.name, tool]));
    expect(named.has('start_agent')).toBe(false);
    expect(named.has('tools_call')).toBe(false);
    expect(named.has('conversation_answer_permission')).toBe(false);
    expect(named.get('conversation_status')?.annotations?.readOnlyHint).toBe(true);
    expect(named.get('project_add')?.annotations?.readOnlyHint).toBe(false);
    expect(named.get('project_add')?.inputSchema).toMatchObject({ type: 'object', required: ['rootPath'] });
    expect(named.get('get_workspace')?._meta).toEqual({ 'anthropic/alwaysLoad': true });
  });

  it('acts on the workspace, and reports a refusal as a tool error', async () => {
    const { socketPath } = await startCore();
    const client = await connect(createCoreLink(socketPath));
    const added = await client.callTool({ name: 'project_add', arguments: { rootPath: directory } });
    const { projectId } = JSON.parse(textOf(added));
    const workspace = JSON.parse(textOf(await client.callTool({ name: 'get_workspace' })));
    expect(workspace.you).toBeNull();
    expect(workspace.projects[0].id).toBe(projectId);
    const refused = await client.callTool({ name: 'project_remove', arguments: { projectId } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('This can delete work for good');
  });

  it('knows the terminal it runs in, and treats an unknown one as outside', async () => {
    const { socketPath } = await startCore();
    const link = createCoreLink(socketPath);
    const outside = await connect(link, { terminalId: TerminalId.parse('gone') });
    const { projectId } = JSON.parse(
      textOf(await outside.callTool({ name: 'project_add', arguments: { rootPath: directory } })),
    );
    expect(JSON.parse(textOf(await outside.callTool({ name: 'get_workspace' }))).you).toBeNull();
    const { terminalId } = JSON.parse(
      textOf(await outside.callTool({ name: 'open_terminal', arguments: { projectId } })),
    );
    const inside = await connect(createCoreLink(socketPath), { terminalId });
    expect(JSON.parse(textOf(await inside.callTool({ name: 'get_workspace' }))).you).toMatchObject({
      terminalId,
      projectId,
    });
  });

  it('offers no tool to an agent mipa runs, which already has them', async () => {
    const client = await connect(createCoreLink(path.join(directory, 'none.sock')), { servedByMipa: true });
    expect((await client.listTools()).tools).toEqual([]);
  });

  it('says when mipa does not run, and connects once it does, even after a restart of the core', async () => {
    const socketPath = path.join(directory, 'run', 'core.sock');
    const client = await connect(createCoreLink(socketPath));
    await expect(client.listTools()).rejects.toThrow('start mipa, then try again');
    const first = await startCore();
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await first.stop();
    await startCore();
    await expect.poll(async () => (await client.listTools()).tools.length).toBeGreaterThan(0);
  });
});
