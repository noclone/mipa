import { spawn } from 'node:child_process';
import { type FSWatcher, watch } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { corePidPath, defaultDaemonPaths } from '@mipa/core/paths';
import { stopCore } from '@mipa/core/stop-core';
import { app, BrowserWindow, ipcMain } from 'electron';
import { IpcChannel, type UpdateState } from '../shared/bridge';
import { availableUpdate, EXECUTABLE, installLayout, switchCurrent } from './install-layout';
import { createUpdateCheck } from './update-check';

const LAUNCH_ENV_DROPPED = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ELECTRON_NO_ATTACH_CONSOLE'];

const runningVersion = async (): Promise<string | null> => {
  if (!app.isPackaged || (process.env.MIPA_PROFILE ?? '') !== '') {
    return null;
  }
  try {
    return (await readFile(path.join(process.resourcesPath, 'version.txt'), 'utf8')).trim() || null;
  } catch {
    return null;
  }
};

const launchEnvironment = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !LAUNCH_ENV_DROPPED.includes(name)));

export const registerUpdates = async (): Promise<void> => {
  const layout = installLayout();
  const current = await runningVersion();
  let state: UpdateState = { current, available: null };
  let watcher: FSWatcher | null = null;

  const check = createUpdateCheck(
    () => availableUpdate(layout, current),
    (available) => {
      state = { current, available };
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcChannel.updateChanged, state);
      }
    },
  );

  ipcMain.handle(IpcChannel.updateState, () => state);
  ipcMain.handle(IpcChannel.updateApply, async () => {
    const target = state.available;
    if (target === null) {
      throw new Error('no update is ready');
    }
    await switchCurrent(layout, target);
    const stopped = await stopCore(corePidPath(defaultDaemonPaths().runtimeDir));
    if (stopped.kind === 'stillRunning' || stopped.kind === 'notCore') {
      throw new Error(`the mipa core (process ${stopped.pid}) could not be stopped, so mipa was not restarted`);
    }
    const child = spawn(path.join(layout.current, EXECUTABLE), [], {
      detached: true,
      stdio: 'ignore',
      env: launchEnvironment(),
    });
    child.unref();
    app.releaseSingleInstanceLock();
    app.exit(0);
  });

  if (current === null) {
    return;
  }
  await mkdir(layout.root, { recursive: true });
  watcher = watch(layout.root, () => void check.refresh());
  app.on('will-quit', () => watcher?.close());
  await check.refresh();
};
