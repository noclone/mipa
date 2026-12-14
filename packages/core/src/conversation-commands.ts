import {
  activePaneId,
  agentOfProject,
  applyEvent,
  type Conversation,
  ConversationId,
  type ConversationId as ConversationIdType,
  layoutPanes,
  PaneId,
  type PaneNode,
  type ProjectId,
  paneConversationId,
  permissionModeOfProject,
  type WorkspaceEvent,
  type WorkspaceState,
} from '@mipa/protocol';
import type { CommandContext, Handlers } from './command-types';
import { CommandError } from './errors';
import { replacePaneContent, swappedRoot } from './pane-content-commands';
import {
  activationEvents,
  closePaneEvents,
  focusPaneEvents,
  locatePane,
  newTab,
  requireProject,
  type TabLocation,
} from './tabs';

export const requireConversation = (state: WorkspaceState, conversationId: ConversationIdType): Conversation => {
  const conversation = state.conversations.find((candidate) => candidate.id === conversationId);
  if (conversation === undefined) {
    throw new CommandError('not_found', `conversation ${conversationId} does not exist`);
  }
  return conversation;
};

export const findConversationPane = (
  state: WorkspaceState,
  conversationId: ConversationIdType,
): { location: TabLocation; pane: PaneNode } | null => {
  for (const project of state.projects) {
    for (const tab of project.tabs) {
      const pane = layoutPanes(tab.root).find((candidate) => paneConversationId(candidate) === conversationId);
      if (pane !== undefined) {
        return { location: { project, tab }, pane };
      }
    }
  }
  return null;
};

const showConversation = (
  context: Pick<CommandContext, 'newId'>,
  state: WorkspaceState,
  conversationId: ConversationIdType,
): { paneId: PaneId; events: WorkspaceEvent[] } => {
  const conversation = requireConversation(state, conversationId);
  const project = requireProject(state, conversation.projectId);
  for (const tab of project.tabs) {
    const shown = layoutPanes(tab.root).find((pane) => paneConversationId(pane) === conversationId);
    if (shown !== undefined) {
      return { paneId: shown.id, events: focusPaneEvents(state, { project, tab }, shown.id) };
    }
  }
  const activeTab = project.tabs.find((tab) => tab.id === project.activeTabId);
  const launcher =
    activeTab === undefined
      ? undefined
      : layoutPanes(activeTab.root).find(
          (pane) => pane.id === activePaneId(activeTab) && pane.content.kind === 'launcher',
        );
  if (activeTab !== undefined && launcher !== undefined) {
    const location = { project, tab: activeTab };
    return {
      paneId: launcher.id,
      events: [
        replacePaneContent(location, launcher.id, { kind: 'conversation', conversationId }),
        ...activationEvents(state, location),
      ],
    };
  }
  const paneId = PaneId.parse(context.newId());
  const tab = newTab(context, null, { kind: 'pane', id: paneId, content: { kind: 'conversation', conversationId } });
  return {
    paneId,
    events: [
      { type: 'tab.created', projectId: project.id, tab, index: project.tabs.length },
      { type: 'tab.activated', projectId: project.id, tabId: tab.id },
      ...(state.activeProjectId === project.id ? [] : [{ type: 'project.activated', projectId: project.id } as const]),
    ],
  };
};

const movedConversation = (
  initial: WorkspaceState,
  conversationId: ConversationIdType,
  projectId: ProjectId,
): { state: WorkspaceState; events: WorkspaceEvent[] } => {
  const conversation = requireConversation(initial, conversationId);
  const target = requireProject(initial, projectId);
  if (conversation.projectId === projectId) {
    throw new CommandError('invalid_params', `conversation ${conversationId} already belongs to project ${projectId}`);
  }
  let state = initial;
  const events: WorkspaceEvent[] = [];
  const apply = (event: WorkspaceEvent): void => {
    events.push(event);
    state = applyEvent(state, state.revision + 1, event);
  };
  for (let shown = findConversationPane(state, conversationId); shown !== null; ) {
    closePaneEvents(shown.location, shown.pane.id).forEach(apply);
    shown = findConversationPane(state, conversationId);
  }
  apply({ type: 'conversation.updated', conversation: { ...conversation, projectId, cwd: target.rootPath } });
  return { state, events };
};

export const moveToLauncherTabEvents = (
  ids: { newId(): string },
  initial: WorkspaceState,
  conversationId: ConversationIdType,
  projectId: ProjectId,
): WorkspaceEvent[] => {
  const moved = movedConversation(initial, conversationId, projectId);
  const project = requireProject(moved.state, projectId);
  const tab = project.tabs.find(
    (candidate) => candidate.root.kind === 'pane' && candidate.root.content.kind === 'launcher',
  );
  if (tab === undefined || tab.root.kind !== 'pane') {
    return [...moved.events, ...showConversation(ids, moved.state, conversationId).events];
  }
  const location = { project, tab };
  return [
    ...moved.events,
    replacePaneContent(location, tab.root.id, { kind: 'conversation', conversationId }),
    ...activationEvents(moved.state, location),
  ];
};

export const conversationHandlers: Handlers<
  | 'pane.openConversation'
  | 'pane.switchConversation'
  | 'conversation.rename'
  | 'conversation.show'
  | 'conversation.move'
> = {
  'pane.openConversation': async (context, { paneId, conversationId }) => {
    const { state } = context;
    const location = locatePane(state, paneId);
    if (conversationId === null) {
      const conversation: Conversation = {
        id: ConversationId.parse(context.newId()),
        projectId: location.project.id,
        name: null,
        summary: null,
        cwd: location.project.rootPath,
        providerSessionId: null,
        forkAt: null,
        model: agentOfProject(state, location.project.id).model,
        effort: null,
        permissionMode: permissionModeOfProject(state, location.project.id),
        lastActiveAt: context.now(),
        coordinatorId: null,
        remoteControlSessionId: null,
        clearedSessionIds: [],
      };
      return {
        result: { conversationId: conversation.id },
        events: [
          { type: 'conversation.created', conversation },
          replacePaneContent(location, paneId, { kind: 'conversation', conversationId: conversation.id }),
        ],
      };
    }
    const conversation = requireConversation(state, conversationId);
    if (conversation.projectId !== location.project.id) {
      throw new CommandError('invalid_params', `conversation ${conversationId} belongs to another project`);
    }
    return {
      result: { conversationId },
      events: [replacePaneContent(location, paneId, { kind: 'conversation', conversationId })],
    };
  },

  'pane.switchConversation': async (context, { paneId, conversationId }) => {
    const { state } = context;
    const location = locatePane(state, paneId);
    const conversation = requireConversation(state, conversationId);
    if (conversation.projectId !== location.project.id) {
      throw new CommandError('invalid_params', `conversation ${conversationId} belongs to another project`);
    }
    const shown = location.project.tabs.some((tab) =>
      layoutPanes(tab.root).some((pane) => paneConversationId(pane) === conversationId),
    );
    if (shown) {
      return { result: {}, events: showConversation(context, state, conversationId).events };
    }
    const root = swappedRoot(location, paneId, { kind: 'conversation', conversationId });
    return { result: {}, events: focusPaneEvents(state, { ...location, tab: { ...location.tab, root } }, paneId) };
  },

  'conversation.rename': async ({ state }, { conversationId, name }) => {
    const conversation = requireConversation(state, conversationId);
    return { result: {}, events: [{ type: 'conversation.updated', conversation: { ...conversation, name } }] };
  },

  'conversation.show': async (context, { conversationId }) => {
    const { paneId, events } = showConversation(context, context.state, conversationId);
    return { result: { paneId }, events };
  },

  'conversation.move': async (context, { conversationId, projectId }) => {
    const moved = movedConversation(context.state, conversationId, projectId);
    const shown = showConversation(context, moved.state, conversationId);
    return { result: { paneId: shown.paneId }, events: [...moved.events, ...shown.events] };
  },
};
