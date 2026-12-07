import {
  type Conversation,
  type ConversationActivity,
  type ConversationId,
  type ConversationStatus,
  type TodoItem,
  todoOwner,
  type WorkspaceState,
} from '@mipa/protocol';
import type { ConversationStatusListener } from '../conversations/manager';
import { agentFinishedPrompt, agentStoppedPrompt } from './prompts';

export interface AgentReport {
  readonly agent: Conversation;
  readonly items: readonly TodoItem[];
}

export type FollowUp =
  | { readonly kind: 'stopped'; readonly coordinatorId: ConversationId; readonly report: AgentReport }
  | {
      readonly kind: 'allFinished';
      readonly coordinatorId: ConversationId;
      readonly reports: readonly AgentReport[];
      readonly action: string;
    };

const TURN_ACTIVITIES: ReadonlySet<ConversationActivity> = new Set(['running', 'waiting']);

export const turnEnded = (before: ConversationActivity | undefined, after: ConversationActivity): boolean =>
  before !== undefined && TURN_ACTIVITIES.has(before) && after === 'idle';

export const agentItems = (state: WorkspaceState, agent: Conversation): TodoItem[] =>
  todoOwner(state, agent.projectId)?.todos.filter((item) => item.conversationId === agent.id) ?? [];

export const itemsDone = (items: readonly TodoItem[]): boolean => items.every((item) => item.status === 'done');

export const agentFinished = (state: WorkspaceState, agent: Conversation, activity: ConversationActivity): boolean =>
  activity === 'idle' && itemsDone(agentItems(state, agent));

export const agentsOf = (state: WorkspaceState, coordinatorId: ConversationId): Conversation[] =>
  state.conversations.filter((conversation) => conversation.coordinatorId === coordinatorId);

export const followUpAfterTurn = (
  state: WorkspaceState,
  agentId: ConversationId,
  activityOf: (conversationId: ConversationId) => ConversationActivity,
): FollowUp | null => {
  const agent = state.conversations.find((conversation) => conversation.id === agentId);
  const coordinatorId = agent?.coordinatorId ?? null;
  if (agent === undefined || coordinatorId === null) {
    return null;
  }
  const coordinator = state.conversations.find((conversation) => conversation.id === coordinatorId);
  if (coordinator === undefined) {
    return null;
  }
  const items = agentItems(state, agent);
  if (!itemsDone(items)) {
    return { kind: 'stopped', coordinatorId, report: { agent, items } };
  }
  const agents = agentsOf(state, coordinatorId);
  if (!agents.every((candidate) => agentFinished(state, candidate, activityOf(candidate.id)))) {
    return null;
  }
  return {
    kind: 'allFinished',
    coordinatorId,
    reports: agents.map((candidate) => ({ agent: candidate, items: agentItems(state, candidate) })),
    action: todoOwner(state, coordinator.projectId)?.todoSettings.whenAgentsFinish.trim() ?? '',
  };
};

export interface AgentFollowUpOptions {
  readonly workspace: { readonly state: WorkspaceState };
  statuses(): ReadonlyMap<ConversationId, ConversationStatus>;
  subscribeStatus(listener: ConversationStatusListener): () => void;
  prompt(conversationId: ConversationId, text: string): Promise<void>;
  log(message: string): void;
}

export class AgentFollowUp {
  readonly #options: AgentFollowUpOptions;
  readonly #activities = new Map<ConversationId, ConversationActivity>();
  readonly #reported = new Map<ConversationId, ReadonlySet<ConversationId>>();
  readonly #held = new Map<ConversationId, string[]>();
  #unsubscribe: (() => void) | null = null;

  constructor(options: AgentFollowUpOptions) {
    this.#options = options;
  }

  start(): void {
    for (const [conversationId, status] of this.#options.statuses()) {
      this.#activities.set(conversationId, status.activity);
    }
    this.#unsubscribe = this.#options.subscribeStatus((conversationId, status) =>
      this.#changed(conversationId, status),
    );
  }

  dispose(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  #changed(conversationId: ConversationId, status: ConversationStatus | null): void {
    const before = this.#activities.get(conversationId);
    if (status === null) {
      this.#activities.delete(conversationId);
      return;
    }
    this.#activities.set(conversationId, status.activity);
    if (status.activity === 'idle') {
      this.#release(conversationId);
    }
    if (!turnEnded(before, status.activity)) {
      return;
    }
    const followUp = followUpAfterTurn(
      this.#options.workspace.state,
      conversationId,
      (id) => this.#options.statuses().get(id)?.activity ?? 'idle',
    );
    if (followUp === null) {
      return;
    }
    if (followUp.kind === 'stopped') {
      const reported = this.#reported.get(followUp.coordinatorId);
      if (reported?.has(conversationId) === true) {
        this.#reported.set(
          followUp.coordinatorId,
          new Set([...reported].filter((agentId) => agentId !== conversationId)),
        );
      }
      this.#send(followUp.coordinatorId, agentStoppedPrompt(followUp.report));
      return;
    }
    const reported = this.#reported.get(followUp.coordinatorId);
    const agentIds = followUp.reports.map((report) => report.agent.id);
    if (reported !== undefined && agentIds.every((agentId) => reported.has(agentId))) {
      return;
    }
    this.#reported.set(followUp.coordinatorId, new Set(agentIds));
    this.#send(followUp.coordinatorId, agentFinishedPrompt(followUp.reports, followUp.action));
  }

  #send(coordinatorId: ConversationId, text: string): void {
    const activity = this.#options.statuses().get(coordinatorId)?.activity ?? 'idle';
    if (activity !== 'idle') {
      this.#held.set(coordinatorId, [...(this.#held.get(coordinatorId) ?? []), text]);
      return;
    }
    this.#prompt(coordinatorId, text);
  }

  #release(coordinatorId: ConversationId): void {
    const held = this.#held.get(coordinatorId);
    if (held === undefined) {
      return;
    }
    this.#held.delete(coordinatorId);
    this.#prompt(coordinatorId, held.join('\n\n'));
  }

  #prompt(coordinatorId: ConversationId, text: string): void {
    this.#options
      .prompt(coordinatorId, text)
      .catch((error: unknown) =>
        this.#options.log(`telling coordinator ${coordinatorId} about its agents failed: ${error}`),
      );
  }
}
