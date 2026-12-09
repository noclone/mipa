import {
  type ConversationId,
  type ConversationStatus,
  type ExternalSession,
  layoutPanes,
  type PaneId,
  type ProjectId,
  type WorkspaceState,
} from '@mipa/protocol';
import type { PickerItem } from '../ui/picker';
import { conversationTitle } from '../ui/tab-label';
import { isAwaitingBackground } from './background';

const rank = (status: ConversationStatus | undefined): number => {
  if (status?.activity === 'waiting') {
    return 0;
  }
  if (status?.attention === true) {
    return 1;
  }
  return 2;
};

const describe = (status: ConversationStatus | undefined): string | null => {
  if (status?.activity === 'waiting') {
    return 'Waiting for you';
  }
  if (status?.activity === 'running' || status?.activity === 'starting') {
    return 'Working';
  }
  if (isAwaitingBackground(status)) {
    return 'Waiting on background tasks';
  }
  return status?.attention === true ? 'Finished' : null;
};

export const sessionItems = (
  state: WorkspaceState,
  statuses: ReadonlyMap<ConversationId, ConversationStatus>,
  current: ConversationId | null,
): PickerItem[] => {
  const projectNames = new Map(state.projects.map((project) => [project.id, project.name]));
  return [...state.conversations]
    .sort(
      (left, right) =>
        rank(statuses.get(left.id)) - rank(statuses.get(right.id)) || right.lastActiveAt - left.lastActiveAt,
    )
    .map((conversation) => {
      const status = describe(statuses.get(conversation.id));
      const project = projectNames.get(conversation.projectId) ?? '';
      return {
        id: conversation.id,
        label: conversationTitle(conversation),
        detail: status === null ? project : `${project} · ${status}`,
        current: conversation.id === current,
      };
    });
};

export const externalSessionKey = (session: ExternalSession): string =>
  `external:${session.projectId}:${session.sessionId}`;

export const externalSessionItems = (state: WorkspaceState, sessions: readonly ExternalSession[]): PickerItem[] => {
  const projectNames = new Map(state.projects.map((project) => [project.id, project.name]));
  const known = new Set(state.conversations.map((conversation) => conversation.providerSessionId));
  return sessions
    .filter((session) => projectNames.has(session.projectId) && !known.has(session.sessionId))
    .map((session) => ({
      id: externalSessionKey(session),
      label: session.title.trim() === '' ? session.sessionId : session.title,
      detail: [projectNames.get(session.projectId), session.worktree, 'Claude Code session']
        .filter((part) => part !== null)
        .join(' · '),
    }));
};

const DAY = 24 * 60 * 60 * 1000;

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const dayOfYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

const startOfDay = (at: number): number => {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

export const lastMessageTime = (at: number, now: number): string => {
  const today = startOfDay(now);
  if (at >= today) {
    return clock.format(at);
  }
  if (at >= today - DAY) {
    return `Yesterday ${clock.format(at)}`;
  }
  return new Date(at).getFullYear() === new Date(now).getFullYear()
    ? `${day.format(at)} ${clock.format(at)}`
    : dayOfYear.format(at);
};

export const resumeItems = (
  state: WorkspaceState,
  external: readonly ExternalSession[],
  projectId: ProjectId,
  current: ConversationId | null,
  now: number,
): PickerItem[] => {
  const known = new Set(state.conversations.map((conversation) => conversation.providerSessionId));
  const worktreeNames = new Map(
    state.projects
      .filter((project) => project.worktree?.parentId === projectId)
      .map((project) => [project.id, project.name]),
  );
  const inScope = (id: ProjectId): boolean => id === projectId || worktreeNames.has(id);
  const entries = [
    ...state.conversations
      .filter((conversation) => inScope(conversation.projectId) && conversation.id !== current)
      .map((conversation) => ({
        id: conversation.id as string,
        label: conversationTitle(conversation),
        at: conversation.lastActiveAt,
        worktree: worktreeNames.get(conversation.projectId) ?? null,
        source: null,
      })),
    ...external
      .filter((session) => inScope(session.projectId) && !known.has(session.sessionId))
      .map((session) => ({
        id: externalSessionKey(session),
        label: session.title.trim() === '' ? session.sessionId : session.title,
        at: session.lastActiveAt,
        worktree: session.worktree ?? worktreeNames.get(session.projectId) ?? null,
        source: 'Claude Code session',
      })),
  ];
  return entries
    .sort((left, right) => right.at - left.at)
    .map((entry) => ({
      id: entry.id,
      label: entry.label,
      detail: [lastMessageTime(entry.at, now), entry.worktree, entry.source]
        .filter((part) => part !== null)
        .join(' · '),
    }));
};

export const paneOfConversation = (state: WorkspaceState, conversationId: ConversationId): PaneId | null => {
  for (const project of state.projects) {
    for (const tab of project.tabs) {
      const pane = layoutPanes(tab.root).find(
        (candidate) => candidate.content.kind === 'conversation' && candidate.content.conversationId === conversationId,
      );
      if (pane !== undefined) {
        return pane.id;
      }
    }
  }
  return null;
};

export const nextWaitingConversation = (
  state: WorkspaceState,
  statuses: ReadonlyMap<ConversationId, ConversationStatus>,
  current: ConversationId | null,
): ConversationId | null => {
  const waiting = sessionItems(state, statuses, current)
    .filter((item) => rank(statuses.get(item.id as ConversationId)) < 2)
    .map((item) => item.id as ConversationId);
  if (waiting.length === 0) {
    return null;
  }
  const position = current === null ? -1 : waiting.indexOf(current);
  return waiting[(position + 1) % waiting.length] ?? null;
};
