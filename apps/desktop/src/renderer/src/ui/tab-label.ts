import {
  activePaneId,
  type Conversation,
  type ConversationId,
  type DiffTarget,
  type GitChangeKind,
  type GitStatus,
  layoutPanes,
  type Project,
  type Tab,
  type TerminalId,
  type TerminalStatus,
} from '@mipa/protocol';
import { absolutePath } from '../explorer/file-actions';
import { changeOf, diffTitle } from '../git/change-rows';

export type TabIcon = 'terminal' | 'claude' | 'diff' | 'gitGraph' | 'files';

export interface TabLabel {
  readonly icon: TabIcon | null;
  readonly text: string;
  readonly automatic: string;
  readonly detail: string | null;
  readonly change: GitChangeKind | null;
}

export interface TabLabelContext {
  readonly statuses: ReadonlyMap<TerminalId, TerminalStatus>;
  readonly conversations: readonly Conversation[];
  readonly homeDirectory: string | null;
  readonly gitStatus: GitStatus | null;
}

const CLAUDE_PROCESS = 'claude';
const EMPTY_TAB = 'New tab';
const GIT_GRAPH = 'Git Graph';
const FILES = 'Files';
export const NEW_CONVERSATION = 'New conversation';

export const conversationTitle = (conversation: Conversation | undefined): string =>
  conversation?.name ?? conversation?.summary ?? NEW_CONVERSATION;

const conversationLabel = (tab: Tab, conversationId: ConversationId, context: TabLabelContext): TabLabel => {
  const conversation = context.conversations.find((candidate) => candidate.id === conversationId);
  const automatic = conversationTitle(conversation);
  return { icon: 'claude', text: tab.name ?? automatic, automatic, detail: conversation?.cwd ?? null, change: null };
};

const within = (path: string, root: string): string | null => {
  const base = root.endsWith('/') ? root.slice(0, -1) : root;
  if (path === base) {
    return '';
  }
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : null;
};

export const displayPath = (path: string, project: Project, homeDirectory: string | null): string => {
  const inProject = within(path, project.rootPath);
  if (inProject !== null) {
    return inProject === '' ? project.name : `${project.name}/${inProject}`;
  }
  const inHome = homeDirectory === null || homeDirectory === '/' ? null : within(path, homeDirectory);
  if (inHome !== null) {
    return inHome === '' ? '~' : `~/${inHome}`;
  }
  return path;
};

const diffLabel = (tab: Tab, target: DiffTarget, project: Project, context: TabLabelContext): TabLabel => {
  const automatic = diffTitle(target);
  return {
    icon: 'diff',
    text: tab.name ?? automatic,
    automatic,
    detail:
      target.kind === 'file' ||
      target.kind === 'commitFile' ||
      target.kind === 'branchFile' ||
      target.kind === 'submoduleFile'
        ? absolutePath(project.rootPath, target.path)
        : null,
    change: changeOf(context.gitStatus, target)?.kind ?? null,
  };
};

export const tabLabel = (tab: Tab, project: Project, context: TabLabelContext): TabLabel => {
  const paneId = activePaneId(tab);
  const pane = layoutPanes(tab.root).find((candidate) => candidate.id === paneId);
  if (pane?.content.kind === 'conversation') {
    return conversationLabel(tab, pane.content.conversationId, context);
  }
  if (pane?.content.kind === 'diff') {
    return diffLabel(tab, pane.content.target, project, context);
  }
  if (pane?.content.kind === 'merge') {
    const automatic = `${pane.content.path.slice(pane.content.path.lastIndexOf('/') + 1)} (merge)`;
    return {
      icon: 'diff',
      text: tab.name ?? automatic,
      automatic,
      detail: absolutePath(project.rootPath, pane.content.path),
      change: null,
    };
  }
  if (pane?.content.kind === 'graph') {
    return { icon: 'gitGraph', text: tab.name ?? GIT_GRAPH, automatic: GIT_GRAPH, detail: null, change: null };
  }
  if (pane?.content.kind === 'explorer') {
    return { icon: 'files', text: tab.name ?? FILES, automatic: FILES, detail: project.rootPath, change: null };
  }
  if (pane?.content.kind !== 'terminal') {
    return { icon: null, text: tab.name ?? EMPTY_TAB, automatic: EMPTY_TAB, detail: null, change: null };
  }
  const status = context.statuses.get(pane.content.terminalId);
  const cwd = status?.cwd ?? pane.content.cwd;
  const automatic = displayPath(cwd, project, context.homeDirectory);
  return {
    icon: status?.foregroundProcess === CLAUDE_PROCESS ? 'claude' : 'terminal',
    text: tab.name ?? automatic,
    automatic,
    detail: cwd,
    change: null,
  };
};
