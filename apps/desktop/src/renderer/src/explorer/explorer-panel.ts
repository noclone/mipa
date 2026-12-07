import { type InjectionKey, inject, type Ref, readonly, ref } from 'vue';

export const EXPLORER_MIN_WIDTH = 200;
export const EXPLORER_MAX_WIDTH = 640;
export const EXPLORER_DEFAULT_WIDTH = 280;
export const EXPLORER_ELEMENT_CLASS = 'file-explorer';
export const SOURCE_CONTROL_ELEMENT_CLASS = 'source-control';
export const TODO_ELEMENT_CLASS = 'todo-panel';

export type PanelView = 'explorer' | 'sourceControl' | 'todo';

const VIEW_CLASSES: Readonly<Record<PanelView, string>> = {
  explorer: EXPLORER_ELEMENT_CLASS,
  sourceControl: SOURCE_CONTROL_ELEMENT_CLASS,
  todo: TODO_ELEMENT_CLASS,
};

export const panelViewHasFocus = (view: PanelView): boolean =>
  (document.activeElement?.closest(`.${VIEW_CLASSES[view]}`) ?? null) !== null;

export interface PanelStorage {
  read(): string | null;
  write(value: string): void;
}

export type ExplorerFocus = 'tree' | 'filter' | 'message' | 'todo';

const FOCUS_OF_VIEW: Readonly<Record<PanelView, ExplorerFocus>> = {
  explorer: 'tree',
  sourceControl: 'message',
  todo: 'todo',
};

export interface ExplorerPanel {
  readonly visible: Readonly<Ref<boolean>>;
  readonly width: Readonly<Ref<number>>;
  readonly view: Readonly<Ref<PanelView>>;
  readonly changesAsTree: Readonly<Ref<boolean>>;
  readonly pendingFocus: Readonly<Ref<ExplorerFocus | null>>;
  focusHandled(): void;
  find(): void;
  setVisible(visible: boolean): void;
  setWidth(width: number): void;
  setView(view: PanelView): void;
  setChangesAsTree(asTree: boolean): void;
  toggleFromKeyboard(view: PanelView, hasFocus: boolean): 'shown' | 'focused' | 'hidden';
}

const clampWidth = (width: number): number =>
  Math.round(Math.min(EXPLORER_MAX_WIDTH, Math.max(EXPLORER_MIN_WIDTH, width)));

interface SavedPanel {
  readonly visible: boolean;
  readonly width: number;
  readonly view: PanelView;
  readonly changesAsTree: boolean;
}

const parseSaved = (saved: string | null): SavedPanel => {
  const fallback: SavedPanel = {
    visible: true,
    width: EXPLORER_DEFAULT_WIDTH,
    view: 'explorer',
    changesAsTree: false,
  };
  if (saved === null) {
    return fallback;
  }
  try {
    const value: unknown = JSON.parse(saved);
    if (typeof value !== 'object' || value === null) {
      return fallback;
    }
    const visible = 'visible' in value && typeof value.visible === 'boolean' ? value.visible : fallback.visible;
    const width =
      'width' in value && typeof value.width === 'number' && Number.isFinite(value.width)
        ? clampWidth(value.width)
        : fallback.width;
    const view =
      'view' in value && (value.view === 'sourceControl' || value.view === 'todo') ? value.view : fallback.view;
    const changesAsTree =
      'changesAsTree' in value && typeof value.changesAsTree === 'boolean' ? value.changesAsTree : false;
    return { visible, width, view, changesAsTree };
  } catch {
    return fallback;
  }
};

const STORAGE_KEY = 'mipa.explorer';

export const localPanelStorage: PanelStorage = {
  read: () => {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  },
  write: (value) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      return;
    }
  },
};

export const createExplorerPanel = (storage: PanelStorage): ExplorerPanel => {
  const saved = parseSaved(storage.read());
  const visible = ref(saved.visible);
  const width = ref(saved.width);
  const view = ref<PanelView>(saved.view);
  const changesAsTree = ref(saved.changesAsTree);
  const pendingFocus = ref<ExplorerFocus | null>(null);
  const save = (): void =>
    storage.write(
      JSON.stringify({
        visible: visible.value,
        width: width.value,
        view: view.value,
        changesAsTree: changesAsTree.value,
      }),
    );
  const setVisible = (next: boolean): void => {
    visible.value = next;
    save();
  };
  return {
    visible: readonly(visible),
    width: readonly(width),
    view: readonly(view),
    changesAsTree: readonly(changesAsTree),
    pendingFocus: readonly(pendingFocus),
    focusHandled: () => {
      pendingFocus.value = null;
    },
    find: () => {
      view.value = 'explorer';
      setVisible(true);
      pendingFocus.value = 'filter';
    },
    setVisible,
    setWidth: (next) => {
      width.value = clampWidth(next);
      save();
    },
    setChangesAsTree: (asTree) => {
      changesAsTree.value = asTree;
      save();
    },
    setView: (next) => {
      view.value = next;
      setVisible(true);
    },
    toggleFromKeyboard: (next, hasFocus) => {
      if (visible.value && view.value === next && hasFocus) {
        pendingFocus.value = null;
        setVisible(false);
        return 'hidden';
      }
      const shown = !visible.value || view.value !== next;
      view.value = next;
      setVisible(true);
      pendingFocus.value = FOCUS_OF_VIEW[next];
      return shown ? 'shown' : 'focused';
    },
  };
};

export const ExplorerPanelKey: InjectionKey<ExplorerPanel> = Symbol('ExplorerPanel');

export const useExplorerPanel = (): ExplorerPanel => {
  const panel = inject(ExplorerPanelKey);
  if (panel === undefined) {
    throw new Error('the explorer panel is not provided');
  }
  return panel;
};
