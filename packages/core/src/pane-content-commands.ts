import {
  type LayoutNode,
  layoutConversationIds,
  layoutPanes,
  type PaneContent,
  type PaneId,
  type PaneNode,
  TerminalId,
  type WorkspaceEvent,
} from '@mipa/protocol';
import type { Handlers } from './command-types';
import { CommandError } from './errors';
import { locatePane, type TabLocation, tabUpdated } from './tabs';

const replacePane = (node: LayoutNode, replacement: PaneNode): LayoutNode => {
  if (node.kind === 'pane') {
    return node.id === replacement.id ? replacement : node;
  }
  return { ...node, children: node.children.map((child) => replacePane(child, replacement)) };
};

const laidOutPane = (location: TabLocation, paneId: PaneId): PaneNode => {
  const pane = layoutPanes(location.tab.root).find((candidate) => candidate.id === paneId);
  if (pane === undefined) {
    throw new CommandError('internal', `pane ${paneId} is listed but not laid out`);
  }
  return pane;
};

export const swappedRoot = (location: TabLocation, paneId: PaneId, content: PaneContent): LayoutNode => {
  const pane = laidOutPane(location, paneId);
  if (pane.content.kind !== 'launcher' && pane.content.kind !== 'conversation') {
    throw new CommandError('conflict', `pane ${paneId} shows a ${pane.content.kind}, not a conversation`);
  }
  return replacePane(location.tab.root, { ...pane, content });
};

export const replacePaneContent = (location: TabLocation, paneId: PaneId, content: PaneContent): WorkspaceEvent => {
  const pane = laidOutPane(location, paneId);
  if (pane.content.kind !== 'launcher') {
    throw new CommandError('conflict', `pane ${paneId} already shows a ${pane.content.kind}`);
  }
  if (
    content.kind === 'conversation' &&
    location.project.tabs.some((tab) => layoutConversationIds(tab.root).includes(content.conversationId))
  ) {
    throw new CommandError('conflict', `conversation ${content.conversationId} is already open in a pane`);
  }
  return tabUpdated(location, { root: replacePane(location.tab.root, { ...pane, content }) });
};

export const paneContentHandlers: Handlers<'pane.openTerminal'> = {
  'pane.openTerminal': async (context, { paneId }) => {
    const location = locatePane(context.state, paneId);
    const terminalId = TerminalId.parse(context.newId());
    return {
      result: { terminalId },
      events: [replacePaneContent(location, paneId, { kind: 'terminal', terminalId, cwd: location.project.rootPath })],
    };
  },
};
