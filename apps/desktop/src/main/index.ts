import path from 'node:path';
import { configDirectory, defaultDaemonPaths, profileName } from '@mipa/core/paths';
import { app, BrowserWindow, dialog, type IpcMainEvent, ipcMain, Menu, screen, shell } from 'electron';
import { IpcChannel } from '../shared/bridge';
import { ensureCore } from './core-process';
import { KeybindingsStore, keybindingsPath } from './keybindings-store';
import { readPickedFiles } from './picked-files';
import { registerCoreRelay } from './relay';
import { shellEnvironment } from './shell-environment';
import { registerUpdates } from './updates';
import { isWebUrl } from './web-url';
import { placeWindow, type WindowState, WindowStateStore, windowStatePath } from './window-state';

const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

const isExternalUrl = (url: string): boolean => {
  try {
    return EXTERNAL_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
};

const windowIcon = (): string =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(import.meta.dirname, '../../build/icons/512x512.png');

const adoptShellEnvironment = async (): Promise<void> => {
  const shell = process.env.SHELL;
  if (!app.isPackaged || shell === undefined || shell === '') {
    return;
  }
  const env = await shellEnvironment(shell);
  if (env !== null) {
    Object.assign(process.env, env);
  }
};

const DEFAULT_WINDOW_SIZE = { width: 1280, height: 800 };
const WINDOW_STATE_SAVE_DELAY_MS = 500;

const currentWindowState = (window: BrowserWindow): WindowState => ({
  bounds: window.getNormalBounds(),
  maximized: window.isMaximized(),
});

const rememberWindowState = (window: BrowserWindow, store: WindowStateStore): void => {
  let timer: NodeJS.Timeout | undefined;
  let lastSave: Promise<void> = Promise.resolve();
  let flushed = false;
  const save = (): void => {
    clearTimeout(timer);
    timer = undefined;
    lastSave = store.save(currentWindowState(window)).catch((error: unknown) => {
      console.error('could not save the window state', error);
    });
  };
  const scheduleSave = (): void => {
    clearTimeout(timer);
    timer = setTimeout(save, WINDOW_STATE_SAVE_DELAY_MS);
  };
  window.on('resize', scheduleSave);
  window.on('move', scheduleSave);
  window.on('maximize', scheduleSave);
  window.on('unmaximize', scheduleSave);
  window.on('close', save);
  app.on('will-quit', (event) => {
    if (flushed) {
      return;
    }
    event.preventDefault();
    flushed = true;
    void lastSave.finally(() => app.quit());
  });
};

const createWindow = async (): Promise<BrowserWindow> => {
  const stateStore = new WindowStateStore(windowStatePath(defaultDaemonPaths().stateDir));
  const placement = placeWindow(
    await stateStore.load().catch((error: unknown) => {
      console.error('could not read the window state', error);
      return null;
    }),
    screen.getAllDisplays().map((display) => display.workArea),
    screen.getPrimaryDisplay().workArea,
    DEFAULT_WINDOW_SIZE,
  );
  const window = new BrowserWindow({
    ...placement.bounds,
    title: 'mipa',
    icon: windowIcon(),
    frame: false,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (placement.maximized) {
    window.maximize();
  }
  rememberWindowState(window, stateStore);
  const sendMaximized = (): void => window.webContents.send(IpcChannel.windowMaximizedChanged, window.isMaximized());
  window.on('maximize', sendMaximized);
  window.on('unmaximize', sendMaximized);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (devServerUrl) {
    await window.loadURL(devServerUrl);
  } else {
    await window.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
  }
  return window;
};

const registerDialogs = (): void => {
  ipcMain.handle(IpcChannel.pickDirectory, async (event, defaultPath: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      properties: ['openDirectory' as const],
      defaultPath: isAbsolutePath(defaultPath) ? defaultPath : app.getPath('home'),
    };
    const result =
      window === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle(IpcChannel.pickFiles, async (event, defaultPath: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      properties: ['openFile' as const, 'multiSelections' as const],
      ...(typeof defaultPath === 'string' ? { defaultPath } : {}),
    };
    const result =
      window === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options);
    return result.canceled ? [] : readPickedFiles(result.filePaths);
  });
};

const isAbsolutePath = (value: unknown): value is string => typeof value === 'string' && path.isAbsolute(value);

const registerSystem = (): void => {
  ipcMain.handle(IpcChannel.homeDirectory, () => app.getPath('home'));
  ipcMain.handle(IpcChannel.openPath, async (_event, target: unknown) => {
    if (!isAbsolutePath(target)) {
      return 'not an absolute path';
    }
    const failure = await shell.openPath(target);
    return failure === '' ? null : failure;
  });
  ipcMain.on(IpcChannel.showInFolder, (_event, target: unknown) => {
    if (isAbsolutePath(target)) {
      shell.showItemInFolder(target);
    }
  });
  ipcMain.on(IpcChannel.openExternal, (_event, url: unknown) => {
    if (isWebUrl(url)) {
      void shell.openExternal(url).catch(() => undefined);
    }
  });
};

const registerKeybindings = (): void => {
  const store = new KeybindingsStore(keybindingsPath());
  ipcMain.handle(IpcChannel.keybindingsLoad, () => store.load());
  ipcMain.handle(IpcChannel.keybindingsSave, (_event, overrides: unknown) => store.save(overrides));
};

const registerWindowCommands = (): void => {
  ipcMain.on(IpcChannel.windowReload, (event) => event.sender.reload());
  ipcMain.on(IpcChannel.windowToggleDevTools, (event) => event.sender.toggleDevTools());
  const withWindow =
    (act: (window: BrowserWindow) => void) =>
    (event: IpcMainEvent): void => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window !== null) {
        act(window);
      }
    };
  ipcMain.on(
    IpcChannel.windowMinimize,
    withWindow((window) => window.minimize()),
  );
  ipcMain.on(
    IpcChannel.windowToggleMaximize,
    withWindow((window) => (window.isMaximized() ? window.unmaximize() : window.maximize())),
  );
  ipcMain.on(
    IpcChannel.windowClose,
    withWindow((window) => window.close()),
  );
  ipcMain.handle(
    IpcChannel.windowIsMaximized,
    (event) => BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false,
  );
  ipcMain.on(IpcChannel.windowFocus, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window !== null) {
      if (window.isMinimized()) {
        window.restore();
      }
      window.show();
      window.focus();
    }
  });
};

app.setName(profileName());
app.setPath('userData', path.join(configDirectory(), 'electron'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window !== undefined) {
      if (window.isMinimized()) {
        window.restore();
      }
      window.focus();
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  Menu.setApplicationMenu(null);
  registerCoreRelay(ensureCore);
  registerDialogs();
  registerSystem();
  registerKeybindings();
  registerWindowCommands();

  app
    .whenReady()
    .then(adoptShellEnvironment)
    .then(registerUpdates)
    .then(createWindow)
    .catch((error: unknown) => {
      console.error(error);
      app.exit(1);
    });
}
