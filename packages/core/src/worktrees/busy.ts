import {
  type ConversationId,
  type ConversationStatus,
  layoutPanes,
  type ProjectId,
  type TerminalId,
  type TerminalStatus,
  type WorkspaceState,
} from '@mipa/protocol';

export const projectBusy = (
  state: WorkspaceState,
  projectId: ProjectId,
  conversations: ReadonlyMap<ConversationId, ConversationStatus>,
  terminals: ReadonlyMap<TerminalId, TerminalStatus>,
): boolean => {
  const agentRunning = state.conversations.some(
    (conversation) =>
      conversation.projectId === projectId && (conversations.get(conversation.id)?.activity ?? 'idle') !== 'idle',
  );
  if (agentRunning) {
    return true;
  }
  const project = state.projects.find((candidate) => candidate.id === projectId);
  return (
    project?.tabs.some((tab) =>
      layoutPanes(tab.root).some(
        (pane) =>
          pane.content.kind === 'terminal' &&
          (terminals.get(pane.content.terminalId)?.foregroundProcess ?? null) !== null,
      ),
    ) ?? false
  );
};
