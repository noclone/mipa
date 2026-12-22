import { coreSocketPath, defaultDaemonPaths } from '@mipa/core/paths';
import { TerminalId } from '@mipa/protocol';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createCoreLink, createMipaMcpServer } from './index';

const link = createCoreLink(coreSocketPath(defaultDaemonPaths().runtimeDir));
const server = createMipaMcpServer({
  link,
  terminalId: TerminalId.safeParse(process.env.MIPA_TERMINAL_ID).data ?? null,
  servedByMipa: Boolean(process.env.MIPA_CONVERSATION_ID),
});
const stop = (): void => {
  link.close();
  process.exit(0);
};
server.onclose = stop;
process.stdin.once('end', stop);
await server.connect(new StdioServerTransport());
