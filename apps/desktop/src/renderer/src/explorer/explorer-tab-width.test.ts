import { describe, expect, it } from 'vitest';
import {
  readTreeWidth,
  TREE_DEFAULT_WIDTH,
  TREE_MAX_WIDTH,
  TREE_MIN_WIDTH,
  writeTreeWidth,
} from './explorer-tab-width';
import type { ValueStorage } from './local-value-storage';

const memory = (initial: string | null): ValueStorage & { value: string | null } => {
  const storage = {
    value: initial,
    read: () => storage.value,
    write: (value: string) => {
      storage.value = value;
    },
  };
  return storage;
};

describe('tree width of the explorer tab', () => {
  it('reads the saved width, clamped, or the default one', () => {
    expect(readTreeWidth(memory(null))).toBe(TREE_DEFAULT_WIDTH);
    expect(readTreeWidth(memory('oops'))).toBe(TREE_DEFAULT_WIDTH);
    expect(readTreeWidth(memory('400'))).toBe(400);
    expect(readTreeWidth(memory('5000'))).toBe(TREE_MAX_WIDTH);
  });

  it('saves a clamped, rounded width', () => {
    const storage = memory(null);
    expect(writeTreeWidth(storage, 10)).toBe(TREE_MIN_WIDTH);
    expect(writeTreeWidth(storage, 333.6)).toBe(334);
    expect(storage.value).toBe('334');
  });
});
