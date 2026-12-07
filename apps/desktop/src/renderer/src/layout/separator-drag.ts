import { MIN_SPLIT_WEIGHT } from '@mipa/protocol';

export const draggedWeights = (weights: readonly number[], separator: number, delta: number): number[] => {
  const before = weights[separator - 1];
  const after = weights[separator];
  if (before === undefined || after === undefined) {
    throw new RangeError(`separator ${separator} is not between two of ${weights.length} weights`);
  }
  const pair = before + after;
  const moved = Math.min(Math.max(before + delta, MIN_SPLIT_WEIGHT), pair - MIN_SPLIT_WEIGHT);
  return weights.map((weight, index) =>
    index === separator - 1 ? moved : index === separator ? pair - moved : weight,
  );
};
