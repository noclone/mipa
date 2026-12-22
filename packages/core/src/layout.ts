import {
  type FocusDirection,
  type LayoutNode,
  layoutPanes,
  MIN_SPLIT_WEIGHT,
  type PaneId,
  type PaneNode,
  type SplitDirection,
  type SplitId,
  type SplitNode,
} from '@mipa/protocol';

const EPSILON = 1e-9;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export class LayoutError extends Error {
  override readonly name = 'LayoutError';
}

const rescale = (weights: readonly number[]): number[] => {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => weight / total);
};

export const normalizeLayout = (node: LayoutNode): LayoutNode => {
  if (node.kind === 'pane') {
    return node;
  }
  const children: LayoutNode[] = [];
  const weights: number[] = [];
  node.children.forEach((child, index) => {
    const normalized = normalizeLayout(child);
    const weight = node.weights[index] ?? 0;
    if (normalized.kind === 'split' && normalized.direction === node.direction) {
      normalized.children.forEach((grandchild, grandIndex) => {
        children.push(grandchild);
        weights.push(weight * (normalized.weights[grandIndex] ?? 0));
      });
    } else {
      children.push(normalized);
      weights.push(weight);
    }
  });
  const [only] = children;
  if (children.length === 1 && only !== undefined) {
    return only;
  }
  return { ...node, children, weights: rescale(weights) };
};

const containsPane = (node: LayoutNode, paneId: PaneId): boolean =>
  node.kind === 'pane' ? node.id === paneId : node.children.some((child) => containsPane(child, paneId));

const requirePane = (root: LayoutNode, paneId: PaneId): void => {
  if (!containsPane(root, paneId)) {
    throw new LayoutError(`pane ${paneId} is not in this layout`);
  }
};

const replacePane = (node: LayoutNode, paneId: PaneId, replace: (pane: PaneNode) => LayoutNode | null) => {
  if (node.kind === 'pane') {
    return node.id === paneId ? replace(node) : node;
  }
  const children: LayoutNode[] = [];
  const weights: number[] = [];
  node.children.forEach((child, index) => {
    const replaced: LayoutNode | null = replacePane(child, paneId, replace);
    if (replaced !== null) {
      children.push(replaced);
      weights.push(node.weights[index] ?? 0);
    }
  });
  return children.length === 0 ? null : { ...node, children, weights: rescale(weights) };
};

export const insertLayout = (
  root: LayoutNode,
  targetId: PaneId,
  side: FocusDirection,
  added: LayoutNode,
  splitId: SplitId,
): LayoutNode => {
  requirePane(root, targetId);
  const shared = layoutPanes(added).find((pane) => containsPane(root, pane.id));
  if (shared !== undefined) {
    throw new LayoutError(`pane ${shared.id} is already in this layout`);
  }
  const direction: SplitDirection = side === 'left' || side === 'right' ? 'row' : 'column';
  const before = side === 'left' || side === 'up';
  const split = (pane: PaneNode): SplitNode => ({
    kind: 'split',
    id: splitId,
    direction,
    children: before ? [added, pane] : [pane, added],
    weights: [0.5, 0.5],
  });
  return normalizeLayout(replacePane(root, targetId, split) ?? root);
};

export const insertPane = (
  root: LayoutNode,
  targetId: PaneId,
  side: FocusDirection,
  newPane: PaneNode,
  splitId: SplitId,
): LayoutNode => insertLayout(root, targetId, side, newPane, splitId);

export const splitPane = (
  root: LayoutNode,
  paneId: PaneId,
  direction: SplitDirection,
  newPane: PaneNode,
  splitId: SplitId,
): LayoutNode => insertPane(root, paneId, direction === 'row' ? 'right' : 'down', newPane, splitId);

export const removePane = (root: LayoutNode, paneId: PaneId): LayoutNode | null => {
  requirePane(root, paneId);
  const remaining = replacePane(root, paneId, () => null);
  return remaining === null ? null : normalizeLayout(remaining);
};

export const paneRects = (root: LayoutNode): Map<PaneId, Rect> => {
  const rects = new Map<PaneId, Rect>();
  const walk = (node: LayoutNode, rect: Rect): void => {
    if (node.kind === 'pane') {
      rects.set(node.id, rect);
      return;
    }
    let offset = 0;
    node.children.forEach((child, index) => {
      const weight = node.weights[index] ?? 0;
      walk(
        child,
        node.direction === 'row'
          ? { x: rect.x + offset * rect.width, y: rect.y, width: weight * rect.width, height: rect.height }
          : { x: rect.x, y: rect.y + offset * rect.height, width: rect.width, height: weight * rect.height },
      );
      offset += weight;
    });
  };
  walk(root, { x: 0, y: 0, width: 1, height: 1 });
  return rects;
};

const overlap = (startA: number, lengthA: number, startB: number, lengthB: number): number =>
  Math.min(startA + lengthA, startB + lengthB) - Math.max(startA, startB);

const adjacency = (from: Rect, to: Rect, direction: FocusDirection): number => {
  switch (direction) {
    case 'right':
      return Math.abs(to.x - (from.x + from.width)) < EPSILON ? overlap(from.y, from.height, to.y, to.height) : 0;
    case 'left':
      return Math.abs(to.x + to.width - from.x) < EPSILON ? overlap(from.y, from.height, to.y, to.height) : 0;
    case 'down':
      return Math.abs(to.y - (from.y + from.height)) < EPSILON ? overlap(from.x, from.width, to.x, to.width) : 0;
    case 'up':
      return Math.abs(to.y + to.height - from.y) < EPSILON ? overlap(from.x, from.width, to.x, to.width) : 0;
  }
};

export const findNeighbor = (
  root: LayoutNode,
  paneId: PaneId,
  direction: FocusDirection,
  panesByRecency: readonly PaneId[],
): PaneId | null => {
  const rects = paneRects(root);
  const from = rects.get(paneId);
  if (from === undefined) {
    throw new LayoutError(`pane ${paneId} is not in this layout`);
  }
  const rank = (id: PaneId): number => {
    const index = panesByRecency.indexOf(id);
    return index === -1 ? Number.POSITIVE_INFINITY : index;
  };
  let best: { id: PaneId; rank: number; shared: number } | null = null;
  for (const [id, rect] of rects) {
    const shared = id === paneId ? 0 : adjacency(from, rect, direction);
    if (shared <= EPSILON) {
      continue;
    }
    const candidate = { id, rank: rank(id), shared };
    if (
      best === null ||
      candidate.rank < best.rank ||
      (candidate.rank === best.rank && candidate.shared > best.shared)
    ) {
      best = candidate;
    }
  }
  return best === null ? null : best.id;
};

export const swapPanes = (root: LayoutNode, first: PaneId, second: PaneId): LayoutNode => {
  const panes = new Map<PaneId, PaneNode>();
  const collect = (node: LayoutNode): void => {
    if (node.kind === 'pane') {
      panes.set(node.id, node);
    } else {
      node.children.forEach(collect);
    }
  };
  collect(root);
  const firstPane = panes.get(first);
  const secondPane = panes.get(second);
  if (firstPane === undefined || secondPane === undefined) {
    throw new LayoutError(`panes ${first} and ${second} are not both in this layout`);
  }
  const swap = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'pane') {
      return node.id === first ? secondPane : node.id === second ? firstPane : node;
    }
    return { ...node, children: node.children.map(swap) };
  };
  return swap(root);
};

interface PathStep {
  readonly split: SplitNode;
  readonly index: number;
}

const pathTo = (node: LayoutNode, paneId: PaneId): PathStep[] | null => {
  if (node.kind === 'pane') {
    return node.id === paneId ? [] : null;
  }
  for (const [index, child] of node.children.entries()) {
    const rest = pathTo(child, paneId);
    if (rest !== null) {
      return [{ split: node, index }, ...rest];
    }
  }
  return null;
};

const withSplitWeights = (node: LayoutNode, splitId: SplitId, weights: number[]): LayoutNode => {
  if (node.kind === 'pane') {
    return node;
  }
  if (node.id === splitId) {
    return { ...node, weights };
  }
  return { ...node, children: node.children.map((child) => withSplitWeights(child, splitId, weights)) };
};

export const resizePane = (root: LayoutNode, paneId: PaneId, direction: FocusDirection, amount: number): LayoutNode => {
  const path = pathTo(root, paneId);
  if (path === null) {
    throw new LayoutError(`pane ${paneId} is not in this layout`);
  }
  const axis: SplitDirection = direction === 'left' || direction === 'right' ? 'row' : 'column';
  const sign = direction === 'right' || direction === 'down' ? 1 : -1;
  const extents: number[] = [];
  let extent = 1;
  for (const step of path) {
    extents.push(extent);
    if (step.split.direction === axis) {
      extent *= step.split.weights[step.index] ?? 0;
    }
  }
  const onAxis = path
    .map((step, depth) => ({ ...step, extent: extents[depth] ?? 1 }))
    .filter((step) => step.split.direction === axis)
    .reverse();
  const trailingStep = onAxis.find((step) => step.index < step.split.children.length - 1);
  const leadingStep = onAxis.find((step) => step.index > 0);
  const trailing = trailingStep && { ...trailingStep, border: trailingStep.index };
  const leading = leadingStep && { ...leadingStep, border: leadingStep.index - 1 };
  const chosen = sign > 0 ? (trailing ?? leading) : (leading ?? trailing);
  if (chosen === undefined) {
    return root;
  }
  const { border } = chosen;
  const weights = [...chosen.split.weights];
  const before = weights[border] ?? 0;
  const after = weights[border + 1] ?? 0;
  const requested = (sign * amount) / chosen.extent;
  const delta = Math.max(MIN_SPLIT_WEIGHT - before, Math.min(after - MIN_SPLIT_WEIGHT, requested));
  weights[border] = before + delta;
  weights[border + 1] = after - delta;
  return withSplitWeights(root, chosen.split.id, weights);
};

const findSplit = (node: LayoutNode, splitId: SplitId): SplitNode | null => {
  if (node.kind === 'pane') {
    return null;
  }
  if (node.id === splitId) {
    return node;
  }
  for (const child of node.children) {
    const found = findSplit(child, splitId);
    if (found !== null) {
      return found;
    }
  }
  return null;
};

export const containsSplit = (root: LayoutNode, splitId: SplitId): boolean => findSplit(root, splitId) !== null;

export const setSplitWeights = (root: LayoutNode, splitId: SplitId, weights: readonly number[]): LayoutNode => {
  const split = findSplit(root, splitId);
  if (split === null) {
    throw new LayoutError(`split ${splitId} is not in this layout`);
  }
  if (weights.length !== split.children.length) {
    throw new LayoutError(`split ${splitId} has ${split.children.length} children, got ${weights.length} weights`);
  }
  const scaled = rescale(weights);
  if (scaled.some((weight) => !(weight >= MIN_SPLIT_WEIGHT - EPSILON))) {
    throw new LayoutError(`every weight must be at least ${MIN_SPLIT_WEIGHT} of the split`);
  }
  return withSplitWeights(root, splitId, scaled);
};
