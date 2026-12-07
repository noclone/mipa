import {
  type ConversationId,
  type ConversationStatus,
  layoutConversationIds,
  layoutPanes,
  type Project,
  paneConversationId,
  type Tab,
  type WorkspaceState,
} from '@mipa/protocol';
import { isAwaitingBackground } from './background';

export type AttentionReason = 'waiting' | 'finished';

export type BadgeReason = AttentionReason | 'background';

export interface AttentionChange {
  readonly conversationId: ConversationId;
  readonly reason: AttentionReason;
}

export const attentionOf = (status: ConversationStatus | undefined): AttentionReason | null => {
  if (status?.activity === 'waiting') {
    return 'waiting';
  }
  return status?.attention === true ? 'finished' : null;
};

export const attentionChanges = (
  previous: ReadonlyMap<ConversationId, ConversationStatus>,
  next: ReadonlyMap<ConversationId, ConversationStatus>,
): AttentionChange[] =>
  [...next].flatMap(([conversationId, status]) => {
    const reason = attentionOf(status);
    return reason !== null && reason !== attentionOf(previous.get(conversationId)) ? [{ conversationId, reason }] : [];
  });

const visiblePanes = (tab: Tab) => {
  const panes = layoutPanes(tab.root);
  return tab.zoomedPaneId === null ? panes : panes.filter((pane) => pane.id === tab.zoomedPaneId);
};

export const visibleConversationIds = (state: WorkspaceState): Set<ConversationId> => {
  const project = state.projects.find((candidate) => candidate.id === state.activeProjectId);
  const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
  return new Set(
    tab === undefined
      ? []
      : visiblePanes(tab).flatMap((pane) => {
          const conversationId = paneConversationId(pane);
          return conversationId === null ? [] : [conversationId];
        }),
  );
};

export const seenConversationIds = (
  state: WorkspaceState | null,
  focused: boolean,
  candidates: Iterable<ConversationId>,
): ConversationId[] => {
  if (state === null || !focused) {
    return [];
  }
  const visible = visibleConversationIds(state);
  return [...candidates].filter((conversationId) => visible.has(conversationId));
};

export const badgeOf = (status: ConversationStatus | undefined): BadgeReason | null =>
  attentionOf(status) ?? (isAwaitingBackground(status) ? 'background' : null);

const BADGE_ORDER: readonly BadgeReason[] = ['waiting', 'finished', 'background'];

const strongest = (reasons: readonly (BadgeReason | null)[]): BadgeReason | null =>
  BADGE_ORDER.find((reason) => reasons.includes(reason)) ?? null;

export const tabBadge = (tab: Tab, statuses: ReadonlyMap<ConversationId, ConversationStatus>): BadgeReason | null =>
  strongest(layoutConversationIds(tab.root).map((id) => badgeOf(statuses.get(id))));

export const projectBadge = (
  state: WorkspaceState,
  project: Project,
  statuses: ReadonlyMap<ConversationId, ConversationStatus>,
): BadgeReason | null =>
  strongest(
    state.conversations
      .filter((conversation) => conversation.projectId === project.id)
      .map((conversation) => badgeOf(statuses.get(conversation.id))),
  );

export const collapsedProjectBadge = (
  state: WorkspaceState,
  project: Project,
  statuses: ReadonlyMap<ConversationId, ConversationStatus>,
): BadgeReason | null => {
  const ownIds = new Set(
    state.projects
      .filter((candidate) => candidate.id === project.id || candidate.worktree?.parentId === project.id)
      .map((candidate) => candidate.id),
  );
  return strongest(
    state.conversations
      .filter((conversation) => ownIds.has(conversation.projectId))
      .map((conversation) => badgeOf(statuses.get(conversation.id))),
  );
};
