import type { TerminalId } from '@mipa/protocol';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { CoreLink } from './core-link';

export interface MipaMcpOptions {
  readonly link: CoreLink;
  readonly terminalId: TerminalId | null;
  readonly servedByMipa: boolean;
}

const INSTRUCTIONS =
  'mipa is the IDE the user works in: projects, tabs, panes, terminals, git, and Claude agents in conversations. Use these tools to see and drive it. get_workspace gives the ids the other tools take, conversation_status says what the agents are doing, conversation_read what one of them answered, and conversation_prompt sends it a message.';

export const createMipaMcpServer = ({ link, terminalId, servedByMipa }: MipaMcpOptions): Server => {
  const server = new Server(
    { name: 'mipa', version: '1.0.0' },
    { capabilities: { tools: {} }, ...(servedByMipa ? {} : { instructions: INSTRUCTIONS }) },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (servedByMipa) {
      return { tools: [] };
    }
    const { tools } = await link.request('tools.list', { terminalId });
    return {
      tools: tools.map(({ name, description, inputSchema, readOnly, alwaysLoad }) => ({
        name,
        description,
        inputSchema: inputSchema as Tool['inputSchema'],
        annotations: { readOnlyHint: readOnly },
        ...(alwaysLoad ? { _meta: { 'anthropic/alwaysLoad': true } } : {}),
      })),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { text, isError } = await link.request('tools.call', {
      terminalId,
      name: params.name,
      input: params.arguments ?? {},
    });
    return { content: [{ type: 'text', text }], isError };
  });
  return server;
};
