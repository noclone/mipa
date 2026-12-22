import {
  type ConversationId,
  layoutPanes,
  type PaneNode,
  type ProjectId,
  type TerminalId,
  type WorkspaceState,
} from '@mipa/protocol';
import { findConversationPane, requireConversation } from '../conversation-commands';
import { CommandError } from '../errors';
import type { TabLocation } from '../tabs';

export type ToolCaller =
  | { readonly kind: 'conversation'; readonly conversationId: ConversationId }
  | { readonly kind: 'terminal'; readonly terminalId: TerminalId }
  | { readonly kind: 'outside' };

export interface CallerPane {
  readonly location: TabLocation;
  readonly pane: PaneNode;
}

const findTerminalPane = (state: WorkspaceState, terminalId: TerminalId): CallerPane | null => {
  for (const project of state.projects) {
    for (const tab of project.tabs) {
      const pane = layoutPanes(tab.root).find(
        ({ content }) => content.kind === 'terminal' && content.terminalId === terminalId,
      );
      if (pane !== undefined) {
        return { location: { project, tab }, pane };
      }
    }
  }
  return null;
};

export const callerPane = (state: WorkspaceState, caller: ToolCaller): CallerPane | null => {
  switch (caller.kind) {
    case 'conversation':
      return findConversationPane(state, caller.conversationId);
    case 'terminal':
      return findTerminalPane(state, caller.terminalId);
    case 'outside':
      return null;
  }
};

export const callerProjectId = (state: WorkspaceState, caller: ToolCaller): ProjectId => {
  if (caller.kind === 'conversation') {
    return requireConversation(state, caller.conversationId).projectId;
  }
  const shown = callerPane(state, caller);
  if (shown === null) {
    throw new CommandError(
      'invalid_params',
      'you run outside mipa, so you have no project of your own: pass projectId, from get_workspace',
    );
  }
  return shown.location.project.id;
};

export const terminalCaller = (state: WorkspaceState, terminalId: TerminalId | null): ToolCaller =>
  terminalId !== null && findTerminalPane(state, terminalId) !== null
    ? { kind: 'terminal', terminalId }
    : { kind: 'outside' };
