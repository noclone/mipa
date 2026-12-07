import { describe, expect, it } from 'vitest';
import {
  applySide,
  computeMerge,
  ignoreSide,
  initialState,
  isResolved,
  mapLine,
  remaining,
  splitLines,
} from './merge-model';

const lines = (...values: string[]): string => values.map((value) => `${value}\n`).join('');

describe('splitLines', () => {
  it('keeps line endings so joining gives the text back', () => {
    expect(splitLines('a\nb\n')).toEqual(['a\n', 'b\n']);
    expect(splitLines('a\nb')).toEqual(['a\n', 'b']);
    expect(splitLines('')).toEqual([]);
  });
});

describe('computeMerge', () => {
  it('applies the changes of one side and leaves real conflicts at the base', () => {
    const base = lines('one', 'two', 'three', 'four', 'five', 'six', 'seven');
    const left = lines('one', 'TWO', 'three', 'four', 'five', 'left six', 'seven');
    const right = lines('one', 'two', 'three', 'FOUR', 'five', 'right six', 'seven');
    const merge = computeMerge(base, left, right);
    expect(merge.chunks.map((chunk) => chunk.kind)).toEqual(['left', 'right', 'conflict']);
    expect(merge.result).toBe(lines('one', 'TWO', 'three', 'FOUR', 'five', 'six', 'seven'));
    const at = (start: number) => ({ start, end: start + 1 });
    expect(merge.chunks.map((chunk) => [chunk.base, chunk.left, chunk.right, chunk.result])).toEqual([
      [at(1), at(1), at(1), at(1)],
      [at(3), at(3), at(3), at(3)],
      [at(5), at(5), at(5), at(5)],
    ]);
  });

  it('keeps changes that only touch apart, like PyCharm, and joins those that overlap', () => {
    expect(computeMerge(lines('a', 'b'), lines('A', 'b'), lines('a', 'B')).chunks.map((chunk) => chunk.kind)).toEqual([
      'left',
      'right',
    ]);
    const touching = computeMerge(lines('a', 'gone', 'b'), lines('a', 'b'), lines('a', 'gone', 'added', 'b'));
    expect(touching.chunks.map((chunk) => chunk.kind)).toEqual(['left', 'right']);
    expect(touching.result).toBe(lines('a', 'added', 'b'));
    const atStart = computeMerge(lines('a', 'b'), lines('new', 'a', 'b'), lines('A', 'b'));
    expect(atStart.chunks.map((chunk) => chunk.kind)).toEqual(['conflict']);
    expect(
      computeMerge(lines('a', 'b', 'c'), lines('a', 'B', 'C'), lines('a', 'X', 'c')).chunks.map((c) => c.kind),
    ).toEqual(['conflict']);
  });

  it('places one-sided insertions and deletions in all three versions', () => {
    const base = lines('a', 'b', 'c');
    const left = lines('a', 'inserted', 'b', 'c');
    const right = lines('a', 'b');
    const merge = computeMerge(base, left, right);
    expect(merge.chunks.map((chunk) => [chunk.kind, chunk.base, chunk.left, chunk.right])).toEqual([
      ['left', { start: 1, end: 1 }, { start: 1, end: 2 }, { start: 1, end: 1 }],
      ['right', { start: 2, end: 3 }, { start: 3, end: 4 }, { start: 2, end: 2 }],
    ]);
    expect(merge.result).toBe(lines('a', 'inserted', 'b'));
  });

  it('takes an identical change on both sides without a conflict', () => {
    const merge = computeMerge(lines('x'), lines('y'), lines('y'));
    expect(merge.chunks.map((chunk) => chunk.kind)).toEqual(['same']);
    expect(merge.result).toBe(lines('y'));
  });

  it('treats two insertions at the same place as a conflict', () => {
    const merge = computeMerge('', lines('left'), lines('right'));
    expect(merge.chunks.map((chunk) => chunk.kind)).toEqual(['conflict']);
    expect(merge.result).toBe('');
  });
});

describe('resolving a conflict', () => {
  const merge = computeMerge(lines('base'), lines('left'), lines('right'));
  const chunk = merge.chunks[0];

  it('replaces the base with the first side applied, then appends the other', () => {
    if (chunk === undefined) {
      throw new Error('no chunk');
    }
    const start = initialState(chunk);
    expect(isResolved(chunk, start)).toBe(false);
    const first = applySide(merge, chunk, start, 'left', lines('base'));
    expect(first.text).toBe(lines('left'));
    expect(isResolved(chunk, first.state)).toBe(true);
    const both = applySide(merge, chunk, first.state, 'right', first.text);
    expect(both.text).toBe(lines('left', 'right'));
    expect(both.state).toEqual({ left: 'applied', right: 'applied' });
  });

  it('resolves a conflict whose two sides are ignored, keeping the base', () => {
    if (chunk === undefined) {
      throw new Error('no chunk');
    }
    const ignored = ignoreSide(ignoreSide(initialState(chunk), 'left'), 'right');
    expect(isResolved(chunk, ignored)).toBe(true);
    expect(isResolved(chunk, ignoreSide(initialState(chunk), 'left'))).toBe(false);
    expect(remaining(merge.chunks, [initialState(chunk)])).toEqual({ changes: 0, conflicts: 1 });
    expect(remaining(merge.chunks, [ignored])).toEqual({ changes: 0, conflicts: 0 });
  });
});

describe('mapLine', () => {
  it('follows the blocks so that aligned lines face each other', () => {
    const aligned = [
      { from: { start: 2, end: 4 }, to: { start: 2, end: 3 } },
      { from: { start: 6, end: 6 }, to: { start: 5, end: 8 } },
    ];
    expect(mapLine(aligned, 0)).toBe(0);
    expect(mapLine(aligned, 2)).toBe(2);
    expect(mapLine(aligned, 3)).toBe(2);
    expect(mapLine(aligned, 4)).toBe(3);
    expect(mapLine(aligned, 6)).toBe(8);
    expect(mapLine(aligned, 9)).toBe(11);
  });
});
