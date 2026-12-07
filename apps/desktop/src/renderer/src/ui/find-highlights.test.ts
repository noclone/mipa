import { describe, expect, it } from 'vitest';
import { ACTIVE_HIGHLIGHT, createFindHighlights, type HighlightStore, MATCH_HIGHLIGHT } from './find-highlights';

const range = (label: string): Range => ({ label }) as unknown as Range;

const memoryStore = (): HighlightStore & { readonly shown: Map<string, readonly Range[]> } => {
  const shown = new Map<string, readonly Range[]>();
  return { shown, set: (name, ranges) => shown.set(name, ranges), delete: (name) => shown.delete(name) };
};

describe('createFindHighlights', () => {
  it('keeps the active match apart and merges the matches of every owner', () => {
    const store = memoryStore();
    const highlights = createFindHighlights(store);
    const [a, b, c] = [range('a'), range('b'), range('c')];
    highlights.show('left', [a, b], b);
    highlights.show('right', [c], null);
    expect(store.shown.get(MATCH_HIGHLIGHT)).toEqual([a, c]);
    expect(store.shown.get(ACTIVE_HIGHLIGHT)).toEqual([b]);

    highlights.clear('left');
    expect(store.shown.get(MATCH_HIGHLIGHT)).toEqual([c]);
    expect(store.shown.has(ACTIVE_HIGHLIGHT)).toBe(false);
    highlights.clear('right');
    expect(store.shown.size).toBe(0);
  });

  it('does nothing without a highlight registry', () => {
    const highlights = createFindHighlights(null);
    expect(() => highlights.show('pane', [range('a')], null)).not.toThrow();
  });
});
