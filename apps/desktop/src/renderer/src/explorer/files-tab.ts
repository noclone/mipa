import { layoutPanes, type PaneId, type ProjectId, type RelativePath, type WorkspaceState } from '@mipa/protocol';
import type { CoreConnection } from '../core/connection';
import type { FileExplorer } from './file-explorer';

export type FilesTabOpener = (projectId: ProjectId, path: RelativePath) => Promise<void>;

const explorerPane = (state: WorkspaceState | null, projectId: ProjectId): PaneId | null =>
  state?.projects
    .find((project) => project.id === projectId)
    ?.tabs.flatMap((tab) => layoutPanes(tab.root))
    .find((pane) => pane.content.kind === 'explorer')?.id ?? null;

export const createFilesTabOpener =
  (core: CoreConnection, explorer: FileExplorer): FilesTabOpener =>
  async (projectId, path) => {
    await core.request('explorer.open', { projectId });
    const paneId = explorerPane(core.workspace.value, projectId);
    if (paneId === null) {
      throw new Error('the Files tab was closed');
    }
    await core.request('pane.focus', { paneId });
    explorer.view(projectId, { kind: 'pane', paneId }).open(path);
  };
