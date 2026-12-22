import { TabId } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { lastOtherTab, withRecentTab } from './recent-tabs';

const [a, b, c] = ['a', 'b', 'c'].map((id) => TabId.parse(id)) as [TabId, TabId, TabId];

describe('withRecentTab', () => {
  it('puts the tab first, once', () => {
    expect(withRecentTab([a, b, c], c)).toEqual([c, a, b]);
    expect(withRecentTab([], a)).toEqual([a]);
  });
});

describe('lastOtherTab', () => {
  it('picks the last other tab used that is still open', () => {
    expect(lastOtherTab([a, b, c], [b, c, a], b)).toBe(c);
    expect(lastOtherTab([a, b], [b, c, a], b)).toBe(a);
  });

  it('falls back to the next tab, then to the previous one', () => {
    expect(lastOtherTab([a, b, c], [b], b)).toBe(c);
    expect(lastOtherTab([a, b, c], [], c)).toBe(b);
    expect(lastOtherTab([a], [a], a)).toBeNull();
  });
});
