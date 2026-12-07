import { MIN_SPLIT_WEIGHT } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { draggedWeights } from './separator-drag';

describe('separator drag', () => {
  it('moves weight between the two panes around the separator only', () => {
    const weights = draggedWeights([0.25, 0.25, 0.5], 1, 0.1);
    expect(weights[0]).toBeCloseTo(0.35);
    expect(weights[1]).toBeCloseTo(0.15);
    expect(weights[2]).toBe(0.5);
  });

  it('keeps both panes at the minimum weight or more', () => {
    const grown = draggedWeights([0.5, 0.3, 0.2], 2, 0.5);
    expect(grown[0]).toBe(0.5);
    expect(grown[1]).toBeCloseTo(0.5 - MIN_SPLIT_WEIGHT);
    expect(grown[2]).toBeCloseTo(MIN_SPLIT_WEIGHT);
    const shrunk = draggedWeights([0.5, 0.5], 1, -0.9);
    expect(shrunk[0]).toBe(MIN_SPLIT_WEIGHT);
    expect(shrunk[1]).toBeCloseTo(1 - MIN_SPLIT_WEIGHT);
  });

  it('rejects a separator that does not exist', () => {
    expect(() => draggedWeights([0.5, 0.5], 0, 0.1)).toThrow(RangeError);
    expect(() => draggedWeights([0.5, 0.5], 2, 0.1)).toThrow(RangeError);
  });
});
