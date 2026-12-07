import { layoutPanes, type ProjectId, type TabId, type TerminalId, type WorkspaceState } from '@mipa/protocol';
import type { CoreConnection } from '../core/connection';

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

export const NVIM_MISSING = 'mipa: nvim is not installed or not on the PATH';

export const nvimCommand = (absolutePath: string): string =>
  ` command -v nvim >/dev/null 2>&1 && exec nvim -- ${quote(absolutePath)} || echo ${quote(NVIM_MISSING)}\r`;

export const fileName = (absolutePath: string): string =>
  absolutePath.split('/').filter(Boolean).at(-1) ?? absolutePath;

export const tabOfTerminal = (state: WorkspaceState, terminalId: TerminalId): TabId | null => {
  for (const project of state.projects) {
    for (const tab of project.tabs) {
      if (
        layoutPanes(tab.root).some((pane) => pane.content.kind === 'terminal' && pane.content.terminalId === terminalId)
      ) {
        return tab.id;
      }
    }
  }
  return null;
};

export type NvimOpener = (projectId: ProjectId, absolutePath: string) => Promise<void>;

export const createNvimOpener = (core: CoreConnection): NvimOpener => {
  const opened = new Map<string, TerminalId>();
  return async (projectId, absolutePath) => {
    const known = opened.get(absolutePath);
    const state = core.workspace.value;
    const tabId = known === undefined || state === null ? null : tabOfTerminal(state, known);
    if (tabId !== null) {
      await core.request('tab.activate', { tabId });
      return;
    }
    const { paneId } = await core.request('tab.create', { projectId, name: fileName(absolutePath) });
    const { terminalId } = await core.request('pane.openTerminal', { paneId });
    opened.set(absolutePath, terminalId);
    await core.request('terminal.input', { terminalId, data: nvimCommand(absolutePath) });
  };
};
