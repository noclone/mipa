import { describe, expect, it } from 'vitest';
import { createTreeVisibility } from './explorer-tab-tree';
import type { ValueStorage } from './local-value-storage';

const memory = (): ValueStorage => {
  let saved: string | null = null;
  return {
    read: () => saved,
    write: (value) => {
      saved = value;
    },
  };
};

describe('tree visibility of the explorer tab', () => {
  it('shows the tree until it is hidden, and keeps the choice', () => {
    const storage = memory();
    const tree = createTreeVisibility(storage, true);
    expect(tree.shown.value).toBe(true);
    tree.toggle();
    expect(tree.shown.value).toBe(false);
    expect(createTreeVisibility(storage, true).shown.value).toBe(false);
    tree.toggle();
    expect(tree.shown.value).toBe(true);
    expect(createTreeVisibility(storage, true).shown.value).toBe(true);
  });

  it('shows a hidden tree while no file is open, until one is opened', () => {
    const storage = memory();
    createTreeVisibility(storage, true).toggle();
    const tree = createTreeVisibility(storage, false);
    expect(tree.shown.value).toBe(true);
    tree.fileOpened();
    expect(tree.shown.value).toBe(false);
  });

  it('hides a tree shown only to choose a file on the first toggle', () => {
    const storage = memory();
    createTreeVisibility(storage, true).toggle();
    const tree = createTreeVisibility(storage, false);
    tree.toggle();
    expect(tree.shown.value).toBe(false);
  });
});
