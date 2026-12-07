import { contextBridge, type IpcRendererEvent, ipcRenderer } from 'electron';
import { IpcChannel, type MipaBridge } from '../shared/bridge';

const subscribe = <A extends unknown[]>(channel: string, listener: (...args: A) => void): (() => void) => {
  const handler = (_event: IpcRendererEvent, ...args: unknown[]) => listener(...(args as A));
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.off(channel, handler);
  };
};

const bridge: MipaBridge = {
  core: {
    connect: () => ipcRenderer.invoke(IpcChannel.coreConnect),
    send: (connectionId, message) => ipcRenderer.send(IpcChannel.coreSend, connectionId, message),
    disconnect: (connectionId) => ipcRenderer.send(IpcChannel.coreDisconnect, connectionId),
    onMessage: (listener) => subscribe(IpcChannel.coreMessage, listener),
    onClosed: (listener) => subscribe(IpcChannel.coreClosed, listener),
  },
  keybindings: {
    load: () => ipcRenderer.invoke(IpcChannel.keybindingsLoad),
    save: (overrides) => ipcRenderer.invoke(IpcChannel.keybindingsSave, overrides),
  },
  window: {
    reload: () => ipcRenderer.send(IpcChannel.windowReload),
    toggleDevTools: () => ipcRenderer.send(IpcChannel.windowToggleDevTools),
    focus: () => ipcRenderer.send(IpcChannel.windowFocus),
    minimize: () => ipcRenderer.send(IpcChannel.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(IpcChannel.windowToggleMaximize),
    close: () => ipcRenderer.send(IpcChannel.windowClose),
    isMaximized: () => ipcRenderer.invoke(IpcChannel.windowIsMaximized),
    onMaximizedChange: (listener) => subscribe(IpcChannel.windowMaximizedChanged, listener),
  },
  files: {
    open: (absolutePath) => ipcRenderer.invoke(IpcChannel.openPath, absolutePath),
    showInFolder: (absolutePath) => ipcRenderer.send(IpcChannel.showInFolder, absolutePath),
  },
  updates: {
    state: () => ipcRenderer.invoke(IpcChannel.updateState),
    onChange: (listener) => subscribe(IpcChannel.updateChanged, listener),
    apply: () => ipcRenderer.invoke(IpcChannel.updateApply),
  },
  pickDirectory: (defaultPath) => ipcRenderer.invoke(IpcChannel.pickDirectory, defaultPath),
  pickFiles: (defaultPath) => ipcRenderer.invoke(IpcChannel.pickFiles, defaultPath),
  homeDirectory: () => ipcRenderer.invoke(IpcChannel.homeDirectory),
  openExternal: (url) => ipcRenderer.send(IpcChannel.openExternal, url),
};

contextBridge.exposeInMainWorld('mipa', bridge);
