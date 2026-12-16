export const TREE_MIN_WIDTH = 180;
export const TREE_MAX_WIDTH = 800;
export const TREE_DEFAULT_WIDTH = 320;

const STORAGE_KEY = 'mipa.explorerTab.treeWidth';

export interface WidthStorage {
  read(): string | null;
  write(value: string): void;
}

export const clampTreeWidth = (width: number): number =>
  Math.round(Math.min(TREE_MAX_WIDTH, Math.max(TREE_MIN_WIDTH, width)));

export const readTreeWidth = (storage: WidthStorage): number => {
  const saved = Number(storage.read());
  return Number.isFinite(saved) && saved > 0 ? clampTreeWidth(saved) : TREE_DEFAULT_WIDTH;
};

export const writeTreeWidth = (storage: WidthStorage, width: number): number => {
  const clamped = clampTreeWidth(width);
  storage.write(String(clamped));
  return clamped;
};

export const localWidthStorage: WidthStorage = {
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
