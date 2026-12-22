import { emptyWorkspace, type PaneId, type ProjectId, type WorkspaceState } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import type { CoreConnection } from '../core/connection';
import type { ExplorerViewOwner, FileExplorer } from './file-explorer';
import { createFilesTabOpener } from './files-tab';

const PROJECT = 'p' as ProjectId;
const FILES = 'files' as PaneId;

const pane = (id: string, kind: string) => ({ kind: 'pane', id, content: { kind } });

const withTabs = (...roots: unknown[]): WorkspaceState =>
  ({ ...emptyWorkspace(), projects: [{ id: PROJECT, tabs: roots.map((root) => ({ root })) }] }) as WorkspaceState;

const setup = (opened: WorkspaceState) => {
  const calls: unknown[] = [];
  const workspace = { value: withTabs(pane('launcher', 'launcher')) };
  const core = {
    workspace,
    request: async (method: string, params: unknown) => {
      calls.push([method, params]);
      if (method === 'explorer.open') {
        workspace.value = opened;
      }
      return {};
    },
  } as unknown as CoreConnection;
  const explorer = {
    view: (projectId: ProjectId, owner: ExplorerViewOwner) => ({
      open: (path: string) => calls.push(['open', projectId, owner, path]),
    }),
  } as unknown as FileExplorer;
  return { calls, open: createFilesTabOpener(core, explorer) };
};

describe('createFilesTabOpener', () => {
  it('opens the Files tab, focuses its pane beside others and shows the file in it', async () => {
    const split = {
      kind: 'split',
      id: 's',
      direction: 'row',
      children: [pane('graph', 'graph'), pane(FILES, 'explorer')],
      weights: [0.5, 0.5],
    };
    const { calls, open } = setup(withTabs(pane('launcher', 'launcher'), split));
    await open(PROJECT, 'src/main.ts');
    expect(calls).toEqual([
      ['explorer.open', { projectId: PROJECT }],
      ['pane.focus', { paneId: FILES }],
      ['open', PROJECT, { kind: 'pane', paneId: FILES }, 'src/main.ts'],
    ]);
  });

  it('fails when the tab is already gone', async () => {
    const { open } = setup(withTabs());
    await expect(open(PROJECT, 'a.md')).rejects.toThrow('the Files tab was closed');
  });
});
