import { z } from 'zod';
import { ClaudeUsage, ConversationStatus, ConversationUpdate, RestartReport } from './conversation';
import { WorkspaceEvent } from './events';
import { RelativePath } from './files';
import { ConversationId, TerminalId } from './layout';
import { ProjectId, WorkspaceState } from './model';
import { Index } from './primitives';
import { TerminalStatus } from './terminal-status';
import { WorktreeCreation } from './worktrees';

export const PROTOCOL_VERSION = 51;

export const RequestId = Index;

export const ErrorCode = z.enum([
  'invalid_message',
  'unknown_method',
  'invalid_params',
  'not_found',
  'conflict',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ClientMessage = z.object({
  kind: z.literal('request'),
  id: RequestId,
  method: z.string(),
  params: z.unknown(),
});
export type ClientMessage = z.infer<typeof ClientMessage>;

export const ServerMessage = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('hello'),
    protocolVersion: z.number().int(),
    workspace: WorkspaceState,
    terminals: z.record(TerminalId, TerminalStatus),
    conversations: z.record(ConversationId, ConversationStatus),
    restart: RestartReport,
    usage: ClaudeUsage,
    creations: z.array(WorktreeCreation),
  }),
  z.object({ kind: z.literal('result'), id: RequestId, result: z.unknown() }),
  z.object({
    kind: z.literal('error'),
    id: RequestId.nullable(),
    error: z.object({ code: ErrorCode, message: z.string() }),
  }),
  z.object({ kind: z.literal('event'), revision: Index, event: WorkspaceEvent }),
  z.object({ kind: z.literal('terminal.output'), terminalId: TerminalId, data: z.string() }),
  z.object({ kind: z.literal('conversation.update'), conversationId: ConversationId, update: ConversationUpdate }),
  z.object({
    kind: z.literal('conversation.status'),
    conversationId: ConversationId,
    status: ConversationStatus.nullable(),
  }),
  z.object({ kind: z.literal('terminal.status'), terminalId: TerminalId, status: TerminalStatus.nullable() }),
  z.object({ kind: z.literal('files.changed'), projectId: ProjectId, path: RelativePath }),
  z.object({ kind: z.literal('files.contentChanged'), projectId: ProjectId, path: RelativePath }),
  z.object({ kind: z.literal('git.changed'), projectId: ProjectId }),
  z.object({ kind: z.literal('restart.changed'), report: RestartReport }),
  z.object({ kind: z.literal('usage.changed'), usage: ClaudeUsage }),
  z.object({ kind: z.literal('worktree.creations'), creations: z.array(WorktreeCreation) }),
  z.object({ kind: z.literal('worktree.forgotten'), names: z.array(z.string()) }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;
