export const IpcChannel = {
  coreConnect: 'core:connect',
  coreSend: 'core:send',
  coreDisconnect: 'core:disconnect',
  coreMessage: 'core:message',
  coreClosed: 'core:closed',
  pickDirectory: 'dialog:pick-directory',
  pickFiles: 'dialog:pick-files',
  homeDirectory: 'system:home-directory',
  openPath: 'system:open-path',
  showInFolder: 'system:show-in-folder',
  openExternal: 'system:open-external',
  keybindingsLoad: 'keybindings:load',
  keybindingsSave: 'keybindings:save',
  windowReload: 'window:reload',
  windowToggleDevTools: 'window:toggle-dev-tools',
  windowFocus: 'window:focus',
  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggle-maximize',
  windowClose: 'window:close',
  windowIsMaximized: 'window:is-maximized',
  windowMaximizedChanged: 'window:maximized-changed',
  updateState: 'update:state',
  updateChanged: 'update:changed',
  updateApply: 'update:apply',
} as const;

export type KeybindingOverrides = Readonly<Record<string, readonly string[]>>;

export interface LoadedKeybindings {
  readonly overrides: KeybindingOverrides;
  readonly problem: string | null;
}

export interface KeybindingsBridge {
  load(): Promise<LoadedKeybindings>;
  save(overrides: KeybindingOverrides): Promise<void>;
}

export interface WindowBridge {
  reload(): void;
  toggleDevTools(): void;
  focus(): void;
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  isMaximized(): Promise<boolean>;
  onMaximizedChange(listener: (maximized: boolean) => void): () => void;
}

export interface CoreBridge {
  connect(): Promise<number>;
  send(connectionId: number, message: string): void;
  disconnect(connectionId: number): void;
  onMessage(listener: (connectionId: number, message: string) => void): () => void;
  onClosed(listener: (connectionId: number, reason: string | null) => void): () => void;
}

export type PickedImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface PickedFile {
  readonly path: string;
  readonly name: string;
  readonly image: { readonly mediaType: PickedImageType; readonly data: string } | null;
}

export interface FilesBridge {
  open(absolutePath: string): Promise<string | null>;
  showInFolder(absolutePath: string): void;
}

export interface UpdateState {
  readonly current: string | null;
  readonly available: string | null;
}

export interface UpdatesBridge {
  state(): Promise<UpdateState>;
  onChange(listener: (state: UpdateState) => void): () => void;
  apply(): Promise<void>;
}

export interface MipaBridge {
  readonly core: CoreBridge;
  readonly keybindings: KeybindingsBridge;
  readonly window: WindowBridge;
  readonly files: FilesBridge;
  readonly updates: UpdatesBridge;
  pickDirectory(defaultPath: string | null): Promise<string | null>;
  pickFiles(defaultPath: string | null): Promise<PickedFile[]>;
  homeDirectory(): Promise<string>;
  openExternal(url: string): void;
}
