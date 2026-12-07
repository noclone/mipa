import type { PaneNode } from '@mipa/protocol';
import type { CoreConnection } from '../core/connection';

export const runningProcesses = async (core: CoreConnection, panes: readonly PaneNode[]): Promise<string[]> => {
  const inspections = await Promise.all(
    panes.map(async (pane) => {
      if (pane.content.kind !== 'terminal') {
        return null;
      }
      try {
        const { foregroundProcess } = await core.requestQuietly('terminal.inspect', {
          terminalId: pane.content.terminalId,
        });
        return foregroundProcess;
      } catch {
        return null;
      }
    }),
  );
  return inspections.filter((name): name is string => name !== null);
};
