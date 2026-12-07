import { type LayoutNode, layoutProblems, MIN_SPLIT_WEIGHT, PaneId, type PaneNode, SplitId } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  findNeighbor,
  insertPane,
  LayoutError,
  normalizeLayout,
  paneRects,
  removePane,
  resizePane,
  setSplitWeights,
  splitPane,
  swapPanes,
} from './layout';

const p = (id: string): PaneId => PaneId.parse(id);
const pane = (id: string): PaneNode => ({ kind: 'pane', id: p(id), content: { kind: 'launcher' } });
const split = (id: string, direction: 'row' | 'column', children: LayoutNode[], weights?: number[]): LayoutNode => ({
  kind: 'split',
  id: SplitId.parse(id),
  direction,
  children,
  weights: weights ?? children.map(() => 1 / children.length),
});

const shape = (node: LayoutNode | null): unknown => {
  if (node === null) {
    return null;
  }
  if (node.kind === 'pane') {
    return node.id;
  }
  return {
    [node.direction]: node.children.map(shape),
    weights: node.weights.map((weight) => Math.round(weight * 1000) / 1000),
  };
};

const expectValid = (node: LayoutNode | null): void => {
  if (node !== null) {
    expect(layoutProblems(node)).toEqual([]);
  }
};

describe('normalizeLayout', () => {
  it('flattens a nested split of the same direction, multiplying the weights', () => {
    const nested = split('s', 'row', [pane('a'), split('n', 'row', [pane('b'), pane('c')], [0.25, 0.75])], [0.6, 0.4]);
    expect(shape(normalizeLayout(nested))).toEqual({ row: ['a', 'b', 'c'], weights: [0.6, 0.1, 0.3] });
  });

  it('replaces a split of one child by that child, then merges it into its parent', () => {
    const tree = split('s', 'row', [pane('a'), split('c', 'column', [split('r', 'row', [pane('b'), pane('c')])], [1])]);
    expect(shape(normalizeLayout(tree))).toEqual({ row: ['a', 'b', 'c'], weights: [0.5, 0.25, 0.25] });
  });
});

describe('splitPane', () => {
  it('splits a lone pane into two halves', () => {
    const tree = splitPane(pane('a'), p('a'), 'row', pane('b'), SplitId.parse('s'));
    expect(shape(tree)).toEqual({ row: ['a', 'b'], weights: [0.5, 0.5] });
    expectValid(tree);
  });

  it('splits a pane in the direction of its parent by sharing its own space', () => {
    const tree = splitPane(split('s', 'row', [pane('a'), pane('b')]), p('b'), 'row', pane('c'), SplitId.parse('n'));
    expect(shape(tree)).toEqual({ row: ['a', 'b', 'c'], weights: [0.5, 0.25, 0.25] });
    expectValid(tree);
  });

  it('nests a split across the direction of its parent', () => {
    const tree = splitPane(split('s', 'row', [pane('a'), pane('b')]), p('a'), 'column', pane('c'), SplitId.parse('n'));
    expect(shape(tree)).toEqual({ row: [{ column: ['a', 'c'], weights: [0.5, 0.5] }, 'b'], weights: [0.5, 0.5] });
    expectValid(tree);
  });

  it('rejects an unknown pane', () => {
    expect(() => splitPane(pane('a'), p('x'), 'row', pane('b'), SplitId.parse('s'))).toThrow(LayoutError);
  });
});

describe('insertPane', () => {
  it('puts the new pane before the target on the left and above', () => {
    const left = insertPane(pane('a'), p('a'), 'left', pane('b'), SplitId.parse('s'));
    expect(shape(left)).toEqual({ row: ['b', 'a'], weights: [0.5, 0.5] });
    const up = insertPane(pane('a'), p('a'), 'up', pane('b'), SplitId.parse('s'));
    expect(shape(up)).toEqual({ column: ['b', 'a'], weights: [0.5, 0.5] });
    expectValid(up);
  });

  it('puts the new pane after the target on the right and below', () => {
    const tree = split('s', 'row', [pane('a'), pane('b')]);
    expect(shape(insertPane(tree, p('a'), 'right', pane('c'), SplitId.parse('n')))).toEqual({
      row: ['a', 'c', 'b'],
      weights: [0.25, 0.25, 0.5],
    });
    expect(shape(insertPane(tree, p('b'), 'down', pane('c'), SplitId.parse('n')))).toEqual({
      row: ['a', { column: ['b', 'c'], weights: [0.5, 0.5] }],
      weights: [0.5, 0.5],
    });
  });

  it('refuses a pane that is already laid out, and an unknown target', () => {
    const tree = split('s', 'row', [pane('a'), pane('b')]);
    expect(() => insertPane(tree, p('a'), 'left', pane('b'), SplitId.parse('n'))).toThrow(LayoutError);
    expect(() => insertPane(tree, p('x'), 'left', pane('c'), SplitId.parse('n'))).toThrow(LayoutError);
  });
});

describe('removePane', () => {
  it('gives the freed space to the siblings in proportion', () => {
    const tree = removePane(split('s', 'row', [pane('a'), pane('b'), pane('c')], [0.5, 0.25, 0.25]), p('b'));
    expect(shape(tree)).toEqual({ row: ['a', 'c'], weights: [0.667, 0.333] });
    expectValid(tree);
  });

  it('collapses a split left with one child and merges it into its parent', () => {
    const tree = split('s', 'row', [
      pane('a'),
      split('c', 'column', [pane('b'), split('r', 'row', [pane('c'), pane('d')])]),
    ]);
    const result = removePane(tree, p('b'));
    expect(shape(result)).toEqual({ row: ['a', 'c', 'd'], weights: [0.5, 0.25, 0.25] });
    expectValid(result);
  });

  it('returns null when the last pane goes', () => {
    expect(removePane(pane('a'), p('a'))).toBeNull();
  });
});

describe('paneRects', () => {
  it('lays panes out in the unit square', () => {
    const rects = paneRects(
      split('s', 'row', [pane('a'), split('c', 'column', [pane('b'), pane('c')], [0.25, 0.75])], [0.4, 0.6]),
    );
    expect(rects.get(p('a'))).toEqual({ x: 0, y: 0, width: 0.4, height: 1 });
    expect(rects.get(p('b'))).toEqual({ x: 0.4, y: 0, width: 0.6, height: 0.25 });
    expect(rects.get(p('c'))).toEqual({ x: 0.4, y: 0.25, width: 0.6, height: 0.75 });
  });
});

describe('findNeighbor', () => {
  const tree = split('s', 'row', [pane('a'), split('c', 'column', [pane('b'), pane('c')])]);

  it('moves to the adjacent pane in each direction', () => {
    expect(findNeighbor(tree, p('b'), 'left', [])).toBe('a');
    expect(findNeighbor(tree, p('b'), 'down', [])).toBe('c');
    expect(findNeighbor(tree, p('c'), 'up', [])).toBe('b');
  });

  it('returns null at the edge', () => {
    expect(findNeighbor(tree, p('a'), 'left', [])).toBeNull();
    expect(findNeighbor(tree, p('b'), 'up', [])).toBeNull();
    expect(findNeighbor(tree, p('b'), 'right', [])).toBeNull();
  });

  it('prefers the most recently focused of several adjacent panes', () => {
    expect(findNeighbor(tree, p('a'), 'right', [p('a'), p('c'), p('b')])).toBe('c');
    expect(findNeighbor(tree, p('a'), 'right', [p('a'), p('b'), p('c')])).toBe('b');
  });

  it('falls back to the largest shared edge when no candidate has been focused', () => {
    const uneven = split('s', 'row', [pane('a'), split('c', 'column', [pane('b'), pane('c')], [0.3, 0.7])]);
    expect(findNeighbor(uneven, p('a'), 'right', [])).toBe('c');
  });

  it('does not treat a pane touching only at a corner as adjacent', () => {
    const grid = split('s', 'column', [
      split('top', 'row', [pane('a'), pane('b')], [0.5, 0.5]),
      split('bottom', 'row', [pane('c'), pane('d')], [0.5, 0.5]),
    ]);
    expect(findNeighbor(grid, p('a'), 'down', [p('d'), p('c')])).toBe('c');
  });
});

describe('swapPanes', () => {
  it('exchanges two panes and keeps the structure', () => {
    const tree = split('s', 'row', [pane('a'), split('c', 'column', [pane('b'), pane('c')])]);
    expect(shape(swapPanes(tree, p('a'), p('c')))).toEqual({
      row: ['c', { column: ['b', 'a'], weights: [0.5, 0.5] }],
      weights: [0.5, 0.5],
    });
  });
});

describe('resizePane', () => {
  const pair = split('s', 'row', [pane('a'), pane('b')]);

  it('moves the border on the side of the arrow', () => {
    expect(shape(resizePane(pair, p('a'), 'right', 0.1))).toEqual({ row: ['a', 'b'], weights: [0.6, 0.4] });
    expect(shape(resizePane(pair, p('b'), 'left', 0.1))).toEqual({ row: ['a', 'b'], weights: [0.4, 0.6] });
  });

  it('grows a middle pane towards the arrow', () => {
    const triple = split('s', 'row', [pane('a'), pane('b'), pane('c')], [0.3, 0.4, 0.3]);
    expect(shape(resizePane(triple, p('b'), 'left', 0.1))).toEqual({ row: ['a', 'b', 'c'], weights: [0.2, 0.5, 0.3] });
    expect(shape(resizePane(triple, p('b'), 'right', 0.1))).toEqual({ row: ['a', 'b', 'c'], weights: [0.3, 0.5, 0.2] });
  });

  it('moves the opposite border when the pane has none on that side', () => {
    expect(shape(resizePane(pair, p('b'), 'right', 0.1))).toEqual({ row: ['a', 'b'], weights: [0.6, 0.4] });
    expect(shape(resizePane(pair, p('a'), 'left', 0.1))).toEqual({ row: ['a', 'b'], weights: [0.4, 0.6] });
  });

  it('measures the amount against the whole tab, not the inner split', () => {
    const tree = split('s', 'column', [
      pane('a'),
      split('r', 'row', [pane('b'), split('c', 'column', [pane('c'), pane('d')])]),
    ]);
    const resized = resizePane(tree, p('c'), 'down', 0.1);
    expect(shape(resized)).toEqual({
      column: ['a', { row: ['b', { column: ['c', 'd'], weights: [0.7, 0.3] }], weights: [0.5, 0.5] }],
      weights: [0.5, 0.5],
    });
  });

  it('keeps every pane above the minimum size', () => {
    const resized = resizePane(pair, p('a'), 'right', 0.9);
    expect(shape(resized)).toEqual({ row: ['a', 'b'], weights: [1 - MIN_SPLIT_WEIGHT, MIN_SPLIT_WEIGHT] });
    expectValid(resized);
  });

  it('returns the same tree when no split runs along the axis', () => {
    expect(resizePane(pair, p('a'), 'down', 0.1)).toBe(pair);
    const single = pane('a');
    expect(resizePane(single, p('a'), 'left', 0.1)).toBe(single);
  });
});

describe('setSplitWeights', () => {
  const pair = split('s', 'row', [pane('a'), pane('b')]);

  it('rescales the given weights', () => {
    expect(shape(setSplitWeights(pair, SplitId.parse('s'), [3, 1]))).toEqual({
      row: ['a', 'b'],
      weights: [0.75, 0.25],
    });
  });

  it('rejects a wrong count, a weight below the minimum and an unknown split', () => {
    expect(() => setSplitWeights(pair, SplitId.parse('s'), [1, 1, 1])).toThrow(LayoutError);
    expect(() => setSplitWeights(pair, SplitId.parse('s'), [0.99, 0.01])).toThrow(LayoutError);
    expect(() => setSplitWeights(pair, SplitId.parse('x'), [1, 1])).toThrow(LayoutError);
  });
});
