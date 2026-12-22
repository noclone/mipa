import { localValueStorage, type ValueStorage } from './local-value-storage';

export const TREE_MIN_WIDTH = 180;
export const TREE_MAX_WIDTH = 800;
export const TREE_DEFAULT_WIDTH = 320;

export const clampTreeWidth = (width: number): number =>
  Math.round(Math.min(TREE_MAX_WIDTH, Math.max(TREE_MIN_WIDTH, width)));

export const readTreeWidth = (storage: ValueStorage): number => {
  const saved = Number(storage.read());
  return Number.isFinite(saved) && saved > 0 ? clampTreeWidth(saved) : TREE_DEFAULT_WIDTH;
};

export const writeTreeWidth = (storage: ValueStorage, width: number): number => {
  const clamped = clampTreeWidth(width);
  storage.write(String(clamped));
  return clamped;
};

export const localWidthStorage = localValueStorage('mipa.explorerTab.treeWidth');
