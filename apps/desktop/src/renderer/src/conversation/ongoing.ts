import {
  type ConversationId,
  type ConversationStatus,
  layoutConversationIds,
  type Project,
  type ProjectId,
  type WorkspaceState,
} from '@mipa/protocol';
import { conversationTitle } from '../ui/tab-label';
import { isAwaitingBackground } from './background';

export type OngoingState = 'waiting' | 'finished' | 'working' | 'background' | 'idle';

export const ONGOING_LABELS: Record<OngoingState, string> = {
  waiting: 'Waiting for you',
  finished: 'Finished, not read yet',
  working: 'Working',
  background: 'Waiting on background tasks',
  idle: 'Read',
};

export interface OngoingConversation {
  readonly id: ConversationId;
  readonly title: string;
  readonly state: OngoingState;
  readonly current: boolean;
}

export const ongoingStateOf = (status: ConversationStatus | undefined): OngoingState => {
  if (status?.activity === 'waiting') {
    return 'waiting';
  }
  if (status?.activity === 'running' || status?.activity === 'starting') {
    return 'working';
  }
  if (isAwaitingBackground(status)) {
    return 'background';
  }
  return status?.attention === true ? 'finished' : 'idle';
};

export const ongoingConversations = (
  state: WorkspaceState,
  project: Project,
  statuses: ReadonlyMap<ConversationId, ConversationStatus>,
  current: ConversationId | null,
): OngoingConversation[] => {
  const shown = project.tabs.flatMap((tab) => layoutConversationIds(tab.root));
  const owned = state.conversations.filter((conversation) => conversation.projectId === project.id);
  const background = owned
    .filter(
      (conversation) => !shown.includes(conversation.id) && ongoingStateOf(statuses.get(conversation.id)) !== 'idle',
    )
    .sort((left, right) => right.lastActiveAt - left.lastActiveAt)
    .map((conversation) => conversation.id);
  return [...new Set([...shown, ...background])].flatMap((id) => {
    const conversation = owned.find((candidate) => candidate.id === id);
    return conversation === undefined
      ? []
      : [
          {
            id,
            title: conversationTitle(conversation),
            state: ongoingStateOf(statuses.get(id)),
            current: id === current,
          },
        ];
  });
};

export const waitingCount = (
  state: WorkspaceState,
  statuses: ReadonlyMap<ConversationId, ConversationStatus>,
): number => state.conversations.filter((conversation) => statuses.get(conversation.id)?.activity === 'waiting').length;

export interface OngoingAgent extends OngoingConversation {
  readonly worktree: { readonly id: ProjectId; readonly name: string } | null;
}

export interface OngoingRow extends OngoingConversation {
  readonly agents: readonly OngoingAgent[];
}

export interface OngoingTree {
  readonly rows: ReadonlyMap<ProjectId, readonly OngoingRow[]>;
  readonly startedBy: ReadonlyMap<ProjectId, string>;
  readonly folded: ReadonlySet<ProjectId>;
}

export const ongoingTree = (
  state: WorkspaceState,
  statuses: ReadonlyMap<ConversationId, ConversationStatus>,
  current: ConversationId | null,
): OngoingTree => {
  const lists = state.projects.map((project) => ({
    project,
    conversations: ongoingConversations(state, project, statuses, current),
  }));
  const placed = new Map(
    lists.flatMap(({ project, conversations }) => conversations.map((entry) => [entry.id, project] as const)),
  );
  const coordinatorOf = new Map(
    state.conversations.flatMap((conversation) =>
      conversation.coordinatorId === null ? [] : [[conversation.id, conversation.coordinatorId] as const],
    ),
  );
  const rootOf = (id: ConversationId): ConversationId => {
    const seen = new Set<ConversationId>([id]);
    let root = id;
    for (let parent = coordinatorOf.get(root); parent !== undefined && placed.has(parent) && !seen.has(parent); ) {
      seen.add(parent);
      root = parent;
      parent = coordinatorOf.get(root);
    }
    return root;
  };
  const agentsOf = new Map<ConversationId, OngoingAgent[]>();
  for (const { project, conversations } of lists) {
    for (const entry of conversations) {
      const root = rootOf(entry.id);
      const rootProject = placed.get(root);
      if (root !== entry.id && rootProject !== undefined) {
        const worktree =
          project.id !== rootProject.id && project.worktree !== null ? { id: project.id, name: project.name } : null;
        agentsOf.set(root, [...(agentsOf.get(root) ?? []), { ...entry, worktree }]);
      }
    }
  }
  const rows = new Map(
    lists.map(({ project, conversations }) => [
      project.id,
      conversations
        .filter((entry) => rootOf(entry.id) === entry.id)
        .map((entry): OngoingRow => ({ ...entry, agents: agentsOf.get(entry.id) ?? [] })),
    ]),
  );
  const startedBy = new Map(
    state.projects.flatMap((project) => {
      if (project.worktree === null) {
        return [];
      }
      const agent = state.conversations.find(
        (conversation) => conversation.projectId === project.id && conversation.coordinatorId !== null,
      );
      const coordinator = state.conversations.find((conversation) => conversation.id === agent?.coordinatorId);
      return coordinator === undefined ? [] : [[project.id, conversationTitle(coordinator)] as const];
    }),
  );
  const folded = new Set(
    [...agentsOf.values()].flatMap((agents) =>
      agents.flatMap((agent) =>
        agent.worktree === null || (rows.get(agent.worktree.id) ?? []).length > 0 ? [] : [agent.worktree.id],
      ),
    ),
  );
  return { rows, startedBy, folded };
};
