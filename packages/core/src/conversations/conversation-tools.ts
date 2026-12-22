import {
  type Conversation,
  ConversationId,
  type ConversationItem,
  type ConversationStatus,
  ProjectId,
  type WorkspaceState,
} from '@mipa/protocol';
import { z } from 'zod';
import { requireConversation } from '../conversation-commands';
import type { Workspace } from '../workspace';
import { type AgentTool, defineTool } from './agent-tools';
import type { ConversationClient, ConversationService } from './manager';

export interface ConversationToolServices {
  readonly workspace: Workspace;
  conversations(): Pick<ConversationService, 'attach' | 'detach' | 'statuses'>;
}

export const MAX_MESSAGE_LENGTH = 4000;
const DEFAULT_CONVERSATIONS = 20;
const MAX_CONVERSATIONS = 200;
const DEFAULT_MESSAGES = 10;
const MAX_MESSAGES = 50;

const describeStatus = (
  state: WorkspaceState,
  conversation: Conversation,
  status: ConversationStatus | undefined,
): Record<string, unknown> => ({
  conversationId: conversation.id,
  title: conversation.name ?? conversation.summary,
  projectId: conversation.projectId,
  projectName: state.projects.find((project) => project.id === conversation.projectId)?.name ?? null,
  coordinatorId: conversation.coordinatorId,
  activity: status?.activity ?? 'idle',
  needsAttention: status?.attention ?? false,
  headline: status?.headline ?? null,
  backgroundTasks: status?.background.map((task) => task.label) ?? [],
  lastActiveAt: new Date(conversation.lastActiveAt).toISOString(),
});

const isLive = (status: ConversationStatus | undefined): boolean =>
  status !== undefined && (status.activity !== 'idle' || status.attention || status.background.length > 0);

const cut = (text: string): string =>
  text.length > MAX_MESSAGE_LENGTH
    ? `${text.slice(0, MAX_MESSAGE_LENGTH)}\n(${text.length - MAX_MESSAGE_LENGTH} more characters left out)`
    : text;

const describeMessage = (item: ConversationItem): Record<string, unknown>[] => {
  switch (item.kind) {
    case 'user':
      return [{ from: 'user', at: item.at === null ? null : new Date(item.at).toISOString(), text: cut(item.text) }];
    case 'assistant':
      return item.parentToolUseId === null && item.text.trim() !== '' ? [{ from: 'agent', text: cut(item.text) }] : [];
    case 'notice':
      return item.level === 'error' ? [{ from: 'mipa', text: cut(item.text) }] : [];
    default:
      return [];
  }
};

const describeWaiting = (item: ConversationItem): Record<string, unknown>[] => {
  if (item.kind === 'permission' && item.decision === null) {
    return [{ kind: 'permission', toolName: item.toolName, title: item.title, description: item.description }];
  }
  if (item.kind === 'question' && item.decision === null) {
    return [
      {
        kind: 'question',
        questions: item.questions.map(({ question, options }) => ({
          question,
          options: options.map((option) => option.label),
        })),
      },
    ];
  }
  return [];
};

export const createConversationTools = (services: ConversationToolServices): AgentTool[] => [
  defineTool({
    name: 'conversation_status',
    description:
      'What the agents of mipa are doing: for each conversation, its activity (idle, starting, running, or waiting for the user to answer a permission or a question), whether it needs the attention of the user, a one-line headline (what it finished, or what it waits for), and its background tasks. The conversations that are active or need attention come first, then the most recent ones. Give a projectId or a conversationId to narrow it.',
    input: {
      projectId: ProjectId.optional(),
      conversationId: ConversationId.optional(),
      limit: z.number().int().min(1).max(MAX_CONVERSATIONS).default(DEFAULT_CONVERSATIONS),
    },
    readOnly: true,
    run: async ({ projectId, conversationId, limit }) => {
      const { state } = services.workspace;
      const statuses = services.conversations().statuses();
      const candidates =
        conversationId === undefined ? state.conversations : [requireConversation(state, conversationId)];
      const matching = candidates
        .filter((conversation) => projectId === undefined || conversation.projectId === projectId)
        .sort(
          (a, b) =>
            Number(isLive(statuses.get(b.id))) - Number(isLive(statuses.get(a.id))) || b.lastActiveAt - a.lastActiveAt,
        );
      return JSON.stringify(
        {
          conversations: matching
            .slice(0, limit)
            .map((conversation) => describeStatus(state, conversation, statuses.get(conversation.id))),
          leftOut: Math.max(0, matching.length - limit),
        },
        null,
        2,
      );
    },
  }),
  defineTool({
    name: 'conversation_read',
    description:
      'Read the last messages of a conversation: what the user asked and what the agent answered, without its tool calls and subagents, plus the permission or question it waits on, the tools running now and the number of queued messages. Conversation ids come from conversation_status.',
    input: {
      conversationId: ConversationId,
      messages: z.number().int().min(1).max(MAX_MESSAGES).default(DEFAULT_MESSAGES),
    },
    readOnly: true,
    run: async ({ conversationId, messages }) => {
      const conversations = services.conversations();
      const reader: ConversationClient = { send: () => undefined };
      try {
        const { items, status, queue } = await conversations.attach(conversationId, reader);
        const { state } = services.workspace;
        const all = items.flatMap(describeMessage);
        return JSON.stringify(
          {
            ...describeStatus(state, requireConversation(state, conversationId), status),
            earlierMessages: Math.max(0, all.length - messages),
            messages: all.slice(-messages),
            waitingFor: items.flatMap(describeWaiting),
            runningTools: items.flatMap((item) =>
              item.kind === 'tool' && item.status === 'running' ? [item.name] : [],
            ),
            queuedMessages: queue.messages.length,
          },
          null,
          2,
        );
      } finally {
        conversations.detach(conversationId, reader);
      }
    },
  }),
];
