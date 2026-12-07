import { describe, expect, it } from 'vitest';
import { insertion, isSamePlace } from './reorder';

const slots = [
  { id: 'a', start: 0, end: 100 },
  { id: 'b', start: 100, end: 200 },
  { id: 'c', start: 200, end: 300 },
];

describe('insertion', () => {
  it('counts the other items whose middle is before the pointer', () => {
    expect(insertion(slots, 'a', 10, 0)).toEqual({ index: 0, at: 100 });
    expect(insertion(slots, 'a', 160, 0)).toEqual({ index: 1, at: 200 });
    expect(insertion(slots, 'a', 290, 0)).toEqual({ index: 2, at: 300 });
    expect(insertion(slots, 'c', 40, 0)).toEqual({ index: 0, at: 0 });
    expect(insertion(slots, 'c', 60, 0)).toEqual({ index: 1, at: 100 });
  });

  it('places an item coming from elsewhere among all the items', () => {
    expect(insertion(slots, 'x', 140, 0)).toEqual({ index: 1, at: 100 });
    expect(insertion(slots, 'x', 999, 0)).toEqual({ index: 3, at: 300 });
  });

  it('uses the given position for an empty list', () => {
    expect(insertion([], 'x', 50, 42)).toEqual({ index: 0, at: 42 });
  });
});

describe('isSamePlace', () => {
  it('tells when the item would land where it already is', () => {
    expect(isSamePlace(slots, 'b', 1)).toBe(true);
    expect(isSamePlace(slots, 'b', 0)).toBe(false);
    expect(isSamePlace(slots, 'x', 1)).toBe(false);
  });
});
