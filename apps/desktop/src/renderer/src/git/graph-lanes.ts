import type { GitCommit, GitHead, GitRef } from '@mipa/protocol';

export type GraphColor = 'ref' | 'remoteRef' | 'lane1' | 'lane2' | 'lane3' | 'lane4' | 'lane5';

export type GraphNodeKind = 'head' | 'node';

export interface Swimlane {
  readonly id: string;
  readonly color: GraphColor;
}

export interface GraphRow {
  readonly commit: GitCommit;
  readonly kind: GraphNodeKind;
  readonly inputs: readonly Swimlane[];
  readonly outputs: readonly Swimlane[];
}

export interface GraphPath {
  readonly d: string;
  readonly color: GraphColor;
}

export type GraphCircle =
  | { readonly kind: 'head'; readonly x: number; readonly color: GraphColor }
  | { readonly kind: 'merge'; readonly x: number; readonly color: GraphColor }
  | { readonly kind: 'node'; readonly x: number; readonly color: GraphColor };

export interface GraphRowDrawing {
  readonly width: number;
  readonly paths: readonly GraphPath[];
  readonly circle: GraphCircle | null;
}

export const ROW_HEIGHT = 24;
export const LANE_WIDTH = 11;
export const DEFAULT_GRAPH_WIDTH = 132;
export const MIN_GRAPH_WIDTH = 44;

const MIDDLE = ROW_HEIGHT / 2;
const SHIFT_RADIUS = 5;
const NODE_RADIUS = 3.5;
const MERGE_RADIUS = 4.5;
const HEAD_REACH = 7.25;

const LANE_COLORS: readonly GraphColor[] = ['lane1', 'lane2', 'lane3', 'lane4', 'lane5'];

export const refColors = (head: GitHead | null, upstream: GitRef | null): ReadonlyMap<string, GraphColor> => {
  const colors = new Map<string, GraphColor>();
  if (head !== null) {
    colors.set(head.branch === null ? head.revision : `refs/heads/${head.branch}`, 'ref');
  }
  if (upstream !== null) {
    colors.set(upstream.id, 'remoteRef');
  }
  return colors;
};

const labelColor = (commit: GitCommit, colors: ReadonlyMap<string, GraphColor>): GraphColor | undefined => {
  for (const ref of commit.refs) {
    const color = colors.get(ref.id);
    if (color !== undefined) {
      return color;
    }
  }
  return undefined;
};

export const buildGraphRows = (
  commits: readonly GitCommit[],
  head: GitHead | null,
  colors: ReadonlyMap<string, GraphColor>,
): GraphRow[] => {
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  let colorIndex = -1;
  let frontier: Swimlane[] = [];
  const nextColor = (): GraphColor => {
    colorIndex = (colorIndex + 1) % LANE_COLORS.length;
    return LANE_COLORS[colorIndex] ?? 'ref';
  };
  return commits.map((commit) => {
    const inputs = frontier;
    const outputs: Swimlane[] = [];
    const [firstParent] = commit.parents;
    let replaced = false;
    for (const lane of inputs) {
      if (lane.id !== commit.hash) {
        outputs.push(lane);
      } else if (!replaced && firstParent !== undefined) {
        outputs.push({ id: firstParent, color: labelColor(commit, colors) ?? lane.color });
        replaced = true;
      }
    }
    for (let index = replaced ? 1 : 0; index < commit.parents.length; index += 1) {
      const parentHash = commit.parents[index] ?? '';
      const parent = index === 0 ? commit : byHash.get(parentHash);
      const color = (parent === undefined ? undefined : labelColor(parent, colors)) ?? nextColor();
      outputs.push({ id: parentHash, color });
    }
    frontier = outputs;
    return { commit, kind: head !== null && commit.hash === head.revision ? 'head' : 'node', inputs, outputs };
  });
};

export const circleIndex = (row: GraphRow): number => {
  const index = row.inputs.findIndex((lane) => lane.id === row.commit.hash);
  return index === -1 ? row.inputs.length : index;
};

export const circleColor = (row: GraphRow): GraphColor => {
  const found = row.inputs.findIndex((lane) => lane.id === row.commit.hash);
  const index = found === -1 ? row.inputs.length : found;
  const input = found === -1 ? undefined : row.inputs[found];
  if (row.commit.parents.length === 0 && input !== undefined) {
    return input.color;
  }
  return row.outputs[index]?.color ?? row.inputs[index]?.color ?? 'ref';
};

export const rowLaneCount = (row: GraphRow): number => Math.max(row.inputs.length, row.outputs.length);

export const graphWidthLimit = (rows: readonly GraphRow[]): number =>
  rows.reduce((widest, row) => Math.max(widest, (rowLaneCount(row) + 1) * LANE_WIDTH), DEFAULT_GRAPH_WIDTH);

const lane = (index: number): number => LANE_WIDTH * (index + 1);

export const drawGraphRow = (row: GraphRow, visibleWidth?: number): GraphRowDrawing => {
  const visible = (from: number, to: number, reach = 0.5): boolean =>
    visibleWidth === undefined || (to + reach >= 0 && from - reach <= visibleWidth);
  const { commit, inputs, outputs } = row;
  const circle = circleIndex(row);
  const color = circleColor(row);
  const paths: GraphPath[] = [];
  let output = 0;
  inputs.forEach((input, index) => {
    if (input.id === commit.hash) {
      if (index !== circle) {
        if (visible(LANE_WIDTH * Math.min(index, circle + 1), lane(index), 11.5)) {
          paths.push({
            color: input.color,
            d: `M ${lane(index)} 0 A ${LANE_WIDTH} ${LANE_WIDTH} 0 0 1 ${LANE_WIDTH * index} ${MIDDLE} H ${lane(circle)}`,
          });
        }
      } else if (commit.parents.length > 0) {
        output += 1;
      }
      return;
    }
    const next = outputs[output];
    if (next === undefined || input.id !== next.id) {
      return;
    }
    if (index === output) {
      if (visible(lane(index), lane(index))) {
        paths.push({ color: input.color, d: `M ${lane(index)} 0 V ${ROW_HEIGHT}` });
      }
    } else if (visible(Math.min(lane(index), lane(output)), Math.max(lane(index), lane(output)), 5.5)) {
      paths.push({
        color: input.color,
        d: [
          `M ${lane(index)} 0`,
          'V 6',
          `A ${SHIFT_RADIUS} ${SHIFT_RADIUS} 0 0 1 ${lane(index) - SHIFT_RADIUS} ${MIDDLE}`,
          `H ${lane(output) + SHIFT_RADIUS}`,
          `A ${SHIFT_RADIUS} ${SHIFT_RADIUS} 0 0 0 ${lane(output)} 17`,
          `V ${ROW_HEIGHT}`,
        ].join(' '),
      });
    }
    output += 1;
  });
  const outputIndex = new Map(outputs.map((entry, index) => [entry.id, index]));
  for (const parent of commit.parents.slice(1)) {
    const index = outputIndex.get(parent);
    const target = index === undefined ? undefined : outputs[index];
    if (
      index !== undefined &&
      target !== undefined &&
      visible(LANE_WIDTH * Math.min(index, circle + 1), LANE_WIDTH * Math.max(index + 1, circle + 1), 11.5)
    ) {
      paths.push({
        color: target.color,
        d: [
          `M ${LANE_WIDTH * index} ${MIDDLE}`,
          `A ${LANE_WIDTH} ${LANE_WIDTH} 0 0 1 ${lane(index)} ${ROW_HEIGHT}`,
          `M ${LANE_WIDTH * index} ${MIDDLE}`,
          `H ${lane(circle)}`,
        ].join(' '),
      });
    }
  }
  const x = lane(circle);
  const own = inputs.findIndex((entry) => entry.id === commit.hash);
  const ownLane = own === -1 ? undefined : inputs[own];
  if (ownLane !== undefined && visible(x, x)) {
    paths.push({ color: ownLane.color, d: `M ${x} 0 V ${MIDDLE}` });
  }
  if (commit.parents.length > 0 && visible(x, x)) {
    paths.push({ color, d: `M ${x} ${MIDDLE} V ${ROW_HEIGHT}` });
  }
  const merge = commit.parents.length > 1;
  const reach = row.kind === 'head' ? HEAD_REACH : merge ? MERGE_RADIUS : NODE_RADIUS;
  return {
    width: LANE_WIDTH * (Math.max(inputs.length, outputs.length, 1) + 1),
    paths,
    circle: visible(x, x, reach) ? { kind: row.kind === 'head' ? 'head' : merge ? 'merge' : 'node', x, color } : null,
  };
};

export const sortRefs = (refs: readonly GitRef[], head: GitHead | null, upstream: GitRef | null): GitRef[] => {
  const current = head === null || head.branch === null ? null : `refs/heads/${head.branch}`;
  const rank = (ref: GitRef): number => (ref.id === current ? 1 : ref.id === upstream?.id ? 2 : 99);
  return [...refs].sort((left, right) => rank(left) - rank(right));
};

export const MAX_SHOWN_REFS = 2;

export const shownRefs = (
  refs: readonly GitRef[],
  currentRefId: string | null,
): { readonly shown: readonly GitRef[]; readonly hidden: readonly GitRef[] } => {
  const current = refs.find((ref) => ref.id === currentRefId);
  const shown: GitRef[] = current === undefined ? [] : [current];
  for (const ref of refs) {
    if (shown.length === MAX_SHOWN_REFS) {
      break;
    }
    if (!shown.includes(ref)) {
      shown.push(ref);
    }
  }
  return { shown, hidden: refs.filter((ref) => !shown.includes(ref)) };
};
