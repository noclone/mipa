import {
  type CommitHash,
  type Conversation,
  type ConversationId,
  DEFAULT_WORKTREE_SETTINGS,
  type PaneContent,
  type PaneId,
  type Project,
  type ProjectId,
  type SplitId,
  type Tab,
  type TabId,
  TerminalId,
  type TerminalStatus,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { displayPath, tabLabel } from './tab-label';

const singlePaneTab = (content: PaneContent): Tab => ({
  id: 't' as TabId,
  name: null,
  root: { kind: 'pane', id: 'd' as PaneId, content },
  panesByRecency: ['d' as PaneId],
  zoomedPaneId: null,
  preview: true,
});

const terminal = TerminalId.parse('term');
const project: Project = {
  id: 'p' as ProjectId,
  name: 'mipa',
  rootPath: '/home/me/dev/mipa',
  tabs: [],
  activeTabId: null,
  baseRef: null,
  worktree: null,
  worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
  todos: [],
  todoSettings: { whenAgentsFinish: '' },
};

const tab = (name: string | null, active: 'launcher' | 'terminal'): Tab => ({
  id: 't' as TabId,
  name,
  root: {
    kind: 'split',
    id: 's' as SplitId,
    direction: 'row',
    weights: [0.5, 0.5],
    children: [
      { kind: 'pane', id: 'launcher' as PaneId, content: { kind: 'launcher' } },
      {
        kind: 'pane',
        id: 'terminal' as PaneId,
        content: { kind: 'terminal', terminalId: terminal, cwd: '/home/me/dev/mipa' },
      },
    ],
  },
  panesByRecency:
    active === 'launcher' ? ['launcher' as PaneId, 'terminal' as PaneId] : ['terminal' as PaneId, 'launcher' as PaneId],
  zoomedPaneId: null,
  preview: false,
});

const context = (status?: TerminalStatus) => ({
  statuses: new Map(status === undefined ? [] : [[terminal, status]]),
  conversations: [],
  homeDirectory: '/home/me',
  gitStatus: null,
});

describe('displayPath', () => {
  it('names a path inside the project after the project', () => {
    expect(displayPath('/home/me/dev/mipa', project, '/home/me')).toBe('mipa');
    expect(displayPath('/home/me/dev/mipa/packages/core', project, '/home/me')).toBe('mipa/packages/core');
  });

  it('shortens the home directory, and keeps other paths whole', () => {
    expect(displayPath('/home/me/dev/mipa-old', project, '/home/me')).toBe('~/dev/mipa-old');
    expect(displayPath('/home/me', project, '/home/me')).toBe('~');
    expect(displayPath('/etc', project, '/home/me')).toBe('/etc');
    expect(displayPath('/home/me/notes', project, null)).toBe('/home/me/notes');
  });
});

describe('tabLabel', () => {
  it('follows the live directory of the terminal in the active pane', () => {
    const label = tabLabel(
      tab(null, 'terminal'),
      project,
      context({ cwd: '/home/me/dev/mipa/docs', foregroundProcess: null }),
    );
    expect(label).toEqual({
      icon: 'terminal',
      text: 'mipa/docs',
      automatic: 'mipa/docs',
      detail: '/home/me/dev/mipa/docs',
      change: null,
    });
  });

  it('falls back to the starting directory before the first status', () => {
    expect(tabLabel(tab(null, 'terminal'), project, context()).text).toBe('mipa');
  });

  it('shows the Claude icon while claude runs in the foreground', () => {
    const label = tabLabel(tab(null, 'terminal'), project, context({ cwd: null, foregroundProcess: 'claude' }));
    expect(label.icon).toBe('claude');
    expect(label.text).toBe('mipa');
  });

  it('keeps a name given by the user, with the icon of the active pane', () => {
    const label = tabLabel(tab('logs', 'terminal'), project, context({ cwd: '/tmp', foregroundProcess: null }));
    expect(label).toMatchObject({ icon: 'terminal', text: 'logs', automatic: '/tmp' });
  });

  it('calls a tab whose active pane is a launcher a new tab', () => {
    expect(tabLabel(tab(null, 'launcher'), project, context())).toEqual({
      icon: null,
      text: 'New tab',
      automatic: 'New tab',
      detail: null,
      change: null,
    });
  });

  it('names a conversation tab after the conversation, with the Claude icon', () => {
    const conversationId = 'c' as ConversationId;
    const conversation: Conversation = {
      id: conversationId,
      projectId: project.id,
      name: null,
      summary: null,
      cwd: '/home/me/dev/mipa',
      providerSessionId: null,
      forkAt: null,
      model: null,
      permissionMode: 'default',
      effort: null,
      lastActiveAt: 0,
      coordinatorId: null,
      remoteControlSessionId: null,
      clearedSessionIds: [],
    };
    const conversationTab: Tab = {
      id: 't' as TabId,
      name: null,
      root: { kind: 'pane', id: 'a' as PaneId, content: { kind: 'conversation', conversationId } },
      panesByRecency: ['a' as PaneId],
      zoomedPaneId: null,
      preview: false,
    };
    const labelWith = (changes: Partial<Conversation>, tabName: string | null = null) =>
      tabLabel({ ...conversationTab, name: tabName }, project, {
        ...context(),
        conversations: [{ ...conversation, ...changes }],
      });
    expect(labelWith({})).toEqual({
      icon: 'claude',
      text: 'New conversation',
      automatic: 'New conversation',
      detail: '/home/me/dev/mipa',
      change: null,
    });
    expect(labelWith({ summary: 'fix the build' }).text).toBe('fix the build');
    expect(labelWith({ summary: 'fix the build', name: 'build' }).text).toBe('build');
    expect(labelWith({ name: 'build' }, 'mine')).toMatchObject({ text: 'mine', automatic: 'build' });
  });

  it('names a diff tab like Orca, with the kind of change it shows', () => {
    const diffTab: Tab = {
      id: 't' as TabId,
      name: null,
      root: {
        kind: 'pane',
        id: 'd' as PaneId,
        content: { kind: 'diff', target: { kind: 'file', path: 'docs/README.md', section: 'changes' } },
      },
      panesByRecency: ['d' as PaneId],
      zoomedPaneId: null,
      preview: true,
    };
    const gitStatus = {
      branch: 'main',
      head: null,
      changes: [{ path: 'docs/README.md', originalPath: null, kind: 'modified' as const, additions: 1, deletions: 1 }],
      staged: [],
      conflicts: [],
      submodules: [],
      operation: null,
      upstream: null,
      remoteElsewhere: false,
    };
    expect(tabLabel(diffTab, project, { ...context(), gitStatus })).toEqual({
      icon: 'diff',
      text: 'README.md (diff)',
      automatic: 'README.md (diff)',
      detail: '/home/me/dev/mipa/docs/README.md',
      change: 'modified',
    });
    expect(tabLabel(diffTab, project, context()).change).toBeNull();
  });

  it('names the Git Graph tab like Orca', () => {
    expect(tabLabel(singlePaneTab({ kind: 'graph' }), project, context())).toEqual({
      icon: 'gitGraph',
      text: 'Git Graph',
      automatic: 'Git Graph',
      detail: null,
      change: null,
    });
  });

  it('names the file explorer tab Files, with the project folder as its detail', () => {
    expect(tabLabel(singlePaneTab({ kind: 'explorer' }), project, context())).toEqual({
      icon: 'files',
      text: 'Files',
      automatic: 'Files',
      detail: project.rootPath,
      change: null,
    });
  });

  it('names a merge tab after the conflicted file', () => {
    expect(tabLabel(singlePaneTab({ kind: 'merge', path: 'docs/README.md' }), project, context())).toEqual({
      icon: 'diff',
      text: 'README.md (merge)',
      automatic: 'README.md (merge)',
      detail: '/home/me/dev/mipa/docs/README.md',
      change: null,
    });
  });

  it('names commit diff tabs like Orca', () => {
    const commit = 'a'.repeat(40) as CommitHash;
    expect(
      tabLabel(
        singlePaneTab({ kind: 'diff', target: { kind: 'commit', commit, subject: 'Fix the build' } }),
        project,
        context(),
      ),
    ).toMatchObject({ icon: 'diff', text: 'Commit aaaaaaa: Fix the build', detail: null, change: null });
    expect(
      tabLabel(
        singlePaneTab({
          kind: 'diff',
          target: { kind: 'commitFile', commit, path: 'docs/README.md', change: 'deleted' },
        }),
        project,
        context(),
      ),
    ).toMatchObject({
      icon: 'diff',
      text: 'README.md (commit diff)',
      detail: '/home/me/dev/mipa/docs/README.md',
      change: null,
    });
  });
});
