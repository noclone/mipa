import type { MethodResult, TerminalId } from '@mipa/protocol';
import { z } from 'zod';
import type { AgentTool } from './conversations/agent-tools';
import { type ToolCaller, terminalCaller } from './conversations/tool-caller';
import { CommandError } from './errors';
import type { Workspace } from './workspace';

export interface ExternalToolsApi {
  list(terminalId: TerminalId | null): MethodResult<'tools.list'>;
  call(terminalId: TerminalId | null, name: string, input: unknown): Promise<MethodResult<'tools.call'>>;
}

export interface ExternalToolsOptions {
  readonly workspace: Workspace;
  tools(caller: ToolCaller): readonly AgentTool[];
}

export const createExternalTools = ({ workspace, tools }: ExternalToolsOptions): ExternalToolsApi => {
  const toolsOf = (terminalId: TerminalId | null): readonly AgentTool[] =>
    tools(terminalCaller(workspace.state, terminalId));
  return {
    list: (terminalId) => ({
      tools: toolsOf(terminalId).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: z.toJSONSchema(z.object(tool.input), { io: 'input' }) as Record<string, unknown>,
        readOnly: tool.readOnly,
        alwaysLoad: tool.alwaysLoad === true,
      })),
    }),
    call: async (terminalId, name, input) => {
      const tool = toolsOf(terminalId).find((candidate) => candidate.name === name);
      if (tool === undefined) {
        throw new CommandError('not_found', `mipa has no tool ${name}`);
      }
      try {
        return { text: await tool.run(input), isError: false };
      } catch (error) {
        return { text: error instanceof Error ? error.message : String(error), isError: true };
      }
    },
  };
};
