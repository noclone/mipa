import { describe, expect, it } from 'vitest';
import { submoduleSummary } from './submodule-move';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

describe('submoduleSummary', () => {
  it('lists the commits added and removed between the two commits', () => {
    expect(
      submoduleSummary({
        from: A,
        to: B,
        commits: {
          kind: 'listed',
          added: [{ hash: B, subject: 'New' }],
          removed: [{ hash: C, subject: 'Old' }],
          more: false,
        },
      }),
    ).toEqual({
      title: 'Submodule moved from aaaaaaa to bbbbbbb · 1 commit added, 1 commit removed',
      lines: [
        { sign: '+', hash: 'bbbbbbb', subject: 'New' },
        { sign: '-', hash: 'ccccccc', subject: 'Old' },
      ],
      note: null,
    });
  });

  it('says when the list is cut or the commits cannot be read', () => {
    const cut = submoduleSummary({
      from: A,
      to: B,
      commits: { kind: 'listed', added: [{ hash: B, subject: 'New' }], removed: [], more: true },
    });
    expect([cut.title, cut.note]).toEqual([
      'Submodule moved from aaaaaaa to bbbbbbb · 1 commit added and more',
      'Only the first commits are listed.',
    ]);
    expect(submoduleSummary({ from: A, to: B, commits: { kind: 'unavailable' } }).note).toMatch(/not available/);
  });

  it('names an added, removed or only modified submodule', () => {
    expect(submoduleSummary({ from: null, to: B, commits: null }).title).toBe('Submodule added at bbbbbbb');
    expect(submoduleSummary({ from: A, to: null, commits: null }).title).toBe('Submodule removed, was at aaaaaaa');
    expect(submoduleSummary({ from: A, to: A, commits: null })).toEqual({
      title: 'Submodule at aaaaaaa',
      lines: [],
      note: null,
    });
  });
});
