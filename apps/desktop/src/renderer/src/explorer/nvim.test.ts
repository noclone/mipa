import {
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type PaneId,
  type ProjectId,
  type TabId,
  type TerminalId,
  type WorkspaceState,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { fileName, NVIM_MISSING, nvimCommand, tabOfTerminal } from './nvim';

describe('opening a file in nvim', () => {
  it('replaces the shell with nvim, quoting the path, and says when nvim is missing', () => {
    expect(nvimCommand("/code/it's here.md")).toBe(
      ` command -v nvim >/dev/null 2>&1 && exec nvim -- '/code/it'\\''s here.md' || echo '${NVIM_MISSING}'\r`,
    );
  });

  it('names the tab after the file', () => {
    expect(fileName('/code/mipa/src/main.ts')).toBe('main.ts');
  });
});

describe('tabOfTerminal', () => {
  it('finds the tab still showing a terminal, or none once it is gone', () => {
    const state: WorkspaceState = {
      ...emptyWorkspace(),
      projects: [
        {
          id: 'p' as ProjectId,
          name: 'p',
          rootPath: '/p',
          tabs: [
            {
              id: 't' as TabId,
              name: 'main.ts',
              root: {
                kind: 'pane',
                id: 'a' as PaneId,
                content: { kind: 'terminal', terminalId: 'x' as TerminalId, cwd: '/p' },
              },
              panesByRecency: ['a' as PaneId],
              zoomedPaneId: null,
              preview: false,
            },
          ],
          activeTabId: 't' as TabId,
          baseRef: null,
          worktree: null,
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: { whenAgentsFinish: '' },
        },
      ],
    };
    expect(tabOfTerminal(state, 'x' as TerminalId)).toBe('t');
    expect(tabOfTerminal(state, 'y' as TerminalId)).toBeNull();
  });
});
