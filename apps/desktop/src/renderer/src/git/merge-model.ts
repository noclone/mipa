import { diffIndices } from 'node-diff3';

export type MergeSide = 'left' | 'right';

export type ChunkKind = 'left' | 'right' | 'same' | 'conflict';

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export interface MergeChunk {
  readonly kind: ChunkKind;
  readonly base: LineRange;
  readonly left: LineRange;
  readonly right: LineRange;
  readonly result: LineRange;
}

export interface MergeDocument {
  readonly base: readonly string[];
  readonly left: readonly string[];
  readonly right: readonly string[];
  readonly result: string;
  readonly chunks: readonly MergeChunk[];
}

export type SideState = 'pending' | 'applied' | 'ignored';

export interface ChunkState {
  readonly left: SideState;
  readonly right: SideState;
}

export const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

interface Hunk {
  readonly side: MergeSide;
  readonly baseStart: number;
  readonly baseEnd: number;
  readonly start: number;
  readonly end: number;
}

const hunksOf = (base: readonly string[], other: readonly string[], side: MergeSide): Hunk[] =>
  diffIndices(base as string[], other as string[]).map((hunk) => ({
    side,
    baseStart: hunk.buffer1[0],
    baseEnd: hunk.buffer1[0] + hunk.buffer1[1],
    start: hunk.buffer2[0],
    end: hunk.buffer2[0] + hunk.buffer2[1],
  }));

const overlaps = (start: number, end: number, hunk: Hunk): boolean => {
  const empty = start === end;
  const hunkEmpty = hunk.baseStart === hunk.baseEnd;
  if (empty && hunkEmpty) {
    return start === hunk.baseStart;
  }
  if (empty) {
    return hunk.baseStart <= start && start < hunk.baseEnd;
  }
  if (hunkEmpty) {
    return start <= hunk.baseStart && hunk.baseStart < end;
  }
  return start < hunk.baseEnd && hunk.baseStart < end;
};

const sameLines = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((line, index) => line === right[index]);

const sideRange = (hunks: readonly Hunk[], baseStart: number, baseEnd: number, delta: number): LineRange => {
  if (hunks.length === 0) {
    return { start: baseStart + delta, end: baseEnd + delta };
  }
  const first = Math.min(...hunks.map((hunk) => hunk.start));
  const firstBase = Math.min(...hunks.map((hunk) => hunk.baseStart));
  const last = Math.max(...hunks.map((hunk) => hunk.end));
  const lastBase = Math.max(...hunks.map((hunk) => hunk.baseEnd));
  return { start: first + (baseStart - firstBase), end: last + (baseEnd - lastBase) };
};

export const computeMerge = (baseText: string, leftText: string, rightText: string): MergeDocument => {
  const base = splitLines(baseText);
  const left = splitLines(leftText);
  const right = splitLines(rightText);
  const hunks = [...hunksOf(base, left, 'left'), ...hunksOf(base, right, 'right')].sort(
    (first, second) => first.baseStart - second.baseStart || first.baseEnd - second.baseEnd,
  );
  const chunks: MergeChunk[] = [];
  const result: string[] = [];
  let leftDelta = 0;
  let rightDelta = 0;
  let copied = 0;
  let index = 0;
  while (index < hunks.length) {
    const first = hunks[index] as Hunk;
    const group = [first];
    let baseEnd = first.baseEnd;
    index += 1;
    while (index < hunks.length && overlaps(first.baseStart, baseEnd, hunks[index] as Hunk)) {
      const next = hunks[index] as Hunk;
      baseEnd = Math.max(baseEnd, next.baseEnd);
      group.push(next);
      index += 1;
    }
    const baseStart = first.baseStart;
    const leftRange = sideRange(
      group.filter((hunk) => hunk.side === 'left'),
      baseStart,
      baseEnd,
      leftDelta,
    );
    const rightRange = sideRange(
      group.filter((hunk) => hunk.side === 'right'),
      baseStart,
      baseEnd,
      rightDelta,
    );
    leftDelta = leftRange.end - baseEnd;
    rightDelta = rightRange.end - baseEnd;
    const sides = new Set(group.map((hunk) => hunk.side));
    const leftLines = left.slice(leftRange.start, leftRange.end);
    const rightLines = right.slice(rightRange.start, rightRange.end);
    const kind: ChunkKind =
      sides.size === 1
        ? sides.has('left')
          ? 'left'
          : 'right'
        : sameLines(leftLines, rightLines)
          ? 'same'
          : 'conflict';
    result.push(...base.slice(copied, baseStart));
    const resultStart = result.length;
    result.push(...(kind === 'right' ? rightLines : kind === 'conflict' ? base.slice(baseStart, baseEnd) : leftLines));
    chunks.push({
      kind,
      base: { start: baseStart, end: baseEnd },
      left: leftRange,
      right: rightRange,
      result: { start: resultStart, end: result.length },
    });
    copied = baseEnd;
  }
  result.push(...base.slice(copied));
  return { base, left, right, result: result.join(''), chunks };
};

export const initialState = (chunk: MergeChunk): ChunkState => {
  switch (chunk.kind) {
    case 'left':
      return { left: 'applied', right: 'ignored' };
    case 'right':
      return { left: 'ignored', right: 'applied' };
    case 'same':
      return { left: 'applied', right: 'applied' };
    case 'conflict':
      return { left: 'pending', right: 'pending' };
  }
};

export const isResolved = (chunk: MergeChunk, state: ChunkState): boolean =>
  chunk.kind === 'conflict'
    ? state.left === 'applied' || state.right === 'applied' || (state.left === 'ignored' && state.right === 'ignored')
    : true;

const other = (side: MergeSide): MergeSide => (side === 'left' ? 'right' : 'left');

export interface SideChange {
  readonly text: string;
  readonly state: ChunkState;
}

export const applySide = (
  document: MergeDocument,
  chunk: MergeChunk,
  state: ChunkState,
  side: MergeSide,
  current: string,
): SideChange => {
  const lines = (side === 'left' ? document.left : document.right).slice(chunk[side].start, chunk[side].end).join('');
  const appended = state[other(side)] === 'applied';
  const joined = appended && current !== '' && !current.endsWith('\n') ? `${current}\n${lines}` : `${current}${lines}`;
  return { text: appended ? joined : lines, state: { ...state, [side]: 'applied' } };
};

export const ignoreSide = (state: ChunkState, side: MergeSide): ChunkState => ({ ...state, [side]: 'ignored' });

export const canAct = (state: ChunkState, side: MergeSide): boolean => state[side] === 'pending';

export interface MergeCounts {
  readonly changes: number;
  readonly conflicts: number;
}

export const remaining = (chunks: readonly MergeChunk[], states: readonly ChunkState[]): MergeCounts => {
  let changes = 0;
  let conflicts = 0;
  chunks.forEach((chunk, index) => {
    const state = states[index] ?? initialState(chunk);
    if (chunk.kind === 'conflict' && !isResolved(chunk, state)) {
      conflicts += 1;
    } else if (state.left === 'pending' || state.right === 'pending') {
      changes += 1;
    }
  });
  return { changes, conflicts };
};

export interface AlignedRanges {
  readonly from: LineRange;
  readonly to: LineRange;
}

export const mapLine = (aligned: readonly AlignedRanges[], line: number): number => {
  let offset = 0;
  for (const pair of aligned) {
    if (line < pair.from.start) {
      break;
    }
    if (line < pair.from.end) {
      const length = pair.to.end - pair.to.start;
      return length === 0 ? pair.to.start : pair.to.start + Math.min(line - pair.from.start, length - 1);
    }
    offset = pair.to.end - pair.from.end;
  }
  return Math.max(0, line + offset);
};
