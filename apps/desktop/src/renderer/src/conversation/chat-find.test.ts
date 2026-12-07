import { describe, expect, it } from 'vitest';
import { findCounter, firstFromTop, stepIndex, textMatches } from './chat-find';

describe('textMatches', () => {
  it('finds every occurrence, ignoring case, without overlaps', () => {
    expect(textMatches('Image, image and IMAGE', 'image')).toEqual([
      { start: 0, end: 5 },
      { start: 7, end: 12 },
      { start: 17, end: 22 },
    ]);
    expect(textMatches('aaaa', 'aa')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  it('treats the query as plain text', () => {
    expect(textMatches('a.b axb (x) [y]', '.')).toEqual([{ start: 1, end: 2 }]);
    expect(textMatches('call (x) now', '(x)')).toEqual([{ start: 5, end: 8 }]);
  });

  it('matches accented and non-ASCII text', () => {
    expect(textMatches('Élan élan', 'ÉLAN')).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 9 },
    ]);
  });

  it('finds nothing for an empty query or text', () => {
    expect(textMatches('abc', '')).toEqual([]);
    expect(textMatches('', 'a')).toEqual([]);
  });
});

describe('stepIndex', () => {
  it('moves forward and back, wrapping around', () => {
    expect(stepIndex(3, 0, 1)).toBe(1);
    expect(stepIndex(3, 2, 1)).toBe(0);
    expect(stepIndex(3, 0, -1)).toBe(2);
    expect(stepIndex(3, -1, 1)).toBe(0);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });
});

describe('firstFromTop', () => {
  it('starts at the first match not above the view, or the first one', () => {
    expect(firstFromTop([10, 200, 400], 150)).toBe(1);
    expect(firstFromTop([10, 20], 150)).toBe(0);
    expect(firstFromTop([], 0)).toBe(-1);
  });
});

describe('findCounter', () => {
  it('shows the position, no results, or nothing before typing', () => {
    expect(findCounter('img', 4, 1)).toBe('2/4');
    expect(findCounter('img', 0, -1)).toBe('No results');
    expect(findCounter('', 0, -1)).toBeNull();
  });
});
