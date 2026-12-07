import { describe, expect, it } from 'vitest';
import { fuzzyFilter, fuzzyMatch } from './fuzzy';

describe('fuzzy matching', () => {
  it('matches a subsequence, case-insensitively, ignoring spaces in the query', () => {
    expect(fuzzyMatch('spl', 'Split side by side')?.positions).toEqual([0, 1, 2]);
    expect(fuzzyMatch('s s', 'Split side')?.positions).toEqual([0, 6]);
    expect(fuzzyMatch('xyz', 'Split side')).toBeNull();
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, positions: [] });
  });

  it('prefers word starts without losing a match that only works further left', () => {
    expect(fuzzyMatch('ab', 'xab_a')?.positions).toEqual([1, 2]);
    expect(fuzzyMatch('cp', 'close pane')?.positions).toEqual([0, 6]);
    expect(fuzzyMatch('rt', 'rename the tab')?.positions).toEqual([0, 7]);
  });

  it('ranks word-start and consecutive matches first, then keeps the original order', () => {
    const items = ['Zoom the pane', 'Close pane', 'Close tab', 'New tab'];
    expect(fuzzyFilter(items, 'tab', (item) => item).map(({ item }) => item)).toEqual(['New tab', 'Close tab']);
    expect(fuzzyFilter(items, 'cp', (item) => item).map(({ item }) => item)).toEqual(['Close pane']);
    expect(fuzzyFilter(items, '', (item) => item).map(({ item }) => item)).toEqual(items);
  });
});
