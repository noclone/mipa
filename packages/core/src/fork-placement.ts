import {
  type Conversation,
  type ConversationId,
  type ForkPlacement,
  layoutPanes,
  PaneId,
  type PaneNode,
  SplitId,
  type WorkspaceEvent,
  type WorkspaceState,
} from '@mipa/protocol';
import { splitPane } from './layout';
import { activationEvents, focusFirst, newTab, type TabLocation, tabUpdated } from './tabs';

export interface PlacedConversation {
  readonly paneId: PaneId;
  readonly events: readonly WorkspaceEvent[];
}

const showing = (state: WorkspaceState, conversationId: ConversationId): (TabLocation & { paneId: PaneId }) | null => {
  for (const project of state.projects) {
    for (const tab of project.tabs) {
      const pane = layoutPanes(tab.root).find(
        (candidate) => candidate.content.kind === 'conversation' && candidate.content.conversationId === conversationId,
      );
      if (pane !== undefined) {
        return { project, tab, paneId: pane.id };
      }
    }
  }
  return null;
};

export const placeConversation = (
  state: WorkspaceState,
  ids: { newId(): string },
  source: ConversationId,
  conversation: Conversation,
  placement: ForkPlacement,
): PlacedConversation => {
  const pane: PaneNode = {
    kind: 'pane',
    id: PaneId.parse(ids.newId()),
    content: { kind: 'conversation', conversationId: conversation.id },
  };
  const created: WorkspaceEvent = { type: 'conversation.created', conversation };
  const location = showing(state, source);
  if (placement === 'right' && location !== null) {
    const root = splitPane(location.tab.root, location.paneId, 'row', pane, SplitId.parse(ids.newId()));
    return {
      paneId: pane.id,
      events: [
        created,
        tabUpdated(location, {
          root,
          panesByRecency: focusFirst(location.tab.panesByRecency, pane.id),
          zoomedPaneId: null,
        }),
        ...activationEvents(state, location),
      ],
    };
  }
  const project = location?.project ?? state.projects.find((candidate) => candidate.id === conversation.projectId);
  if (project === undefined) {
    return { paneId: pane.id, events: [created] };
  }
  const tab = newTab(ids, null, pane);
  const index = location === null ? project.tabs.length : project.tabs.indexOf(location.tab) + 1;
  return {
    paneId: pane.id,
    events: [
      created,
      { type: 'tab.created', projectId: project.id, tab, index },
      { type: 'tab.activated', projectId: project.id, tabId: tab.id },
      ...(state.activeProjectId === project.id ? [] : [{ type: 'project.activated', projectId: project.id } as const]),
    ],
  };
};
