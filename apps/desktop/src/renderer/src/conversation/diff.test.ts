import { describe, expect, it } from 'vitest';
import { lineDiff, toolDiff, withContext } from './diff';

describe('lineDiff', () => {
  it('marks replaced lines between unchanged ones', () => {
    expect(lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual([
      { kind: 'context', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'context', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
  });

  it('keeps a common line in the middle of a change', () => {
    expect(lineDiff('x\nkeep\ny', 'keep\nz')).toEqual([
      { kind: 'removed', text: 'x' },
      { kind: 'context', text: 'keep' },
      { kind: 'removed', text: 'y' },
      { kind: 'added', text: 'z' },
    ]);
  });

  it('treats empty text as no lines', () => {
    expect(lineDiff('', 'new')).toEqual([{ kind: 'added', text: 'new' }]);
    expect(lineDiff('old', '')).toEqual([{ kind: 'removed', text: 'old' }]);
  });
});

describe('withContext', () => {
  it('folds unchanged lines far from any change', () => {
    const before = Array.from({ length: 20 }, (_, index) => `line ${index}`);
    const after = [...before];
    after[10] = 'changed';
    const lines = withContext(lineDiff(before.join('\n'), after.join('\n')), 2);
    expect(lines).toEqual([
      { kind: 'skipped', count: 8 },
      { kind: 'context', text: 'line 8' },
      { kind: 'context', text: 'line 9' },
      { kind: 'removed', text: 'line 10' },
      { kind: 'added', text: 'changed' },
      { kind: 'context', text: 'line 11' },
      { kind: 'context', text: 'line 12' },
      { kind: 'skipped', count: 7 },
    ]);
  });
});

describe('toolDiff', () => {
  it('shows an Edit as the change of its strings', () => {
    expect(toolDiff('Edit', { file_path: '/a', old_string: 'one', new_string: 'two' })).toEqual([
      { kind: 'removed', text: 'one' },
      { kind: 'added', text: 'two' },
    ]);
  });

  it('shows a Write as added lines', () => {
    expect(toolDiff('Write', { file_path: '/a', content: 'x\ny\n' })).toEqual([
      { kind: 'added', text: 'x' },
      { kind: 'added', text: 'y' },
    ]);
  });

  it('separates the edits of a MultiEdit', () => {
    expect(
      toolDiff('MultiEdit', {
        edits: [
          { old_string: 'a', new_string: 'b' },
          { old_string: 'c', new_string: 'd' },
        ],
      }),
    ).toEqual([
      { kind: 'removed', text: 'a' },
      { kind: 'added', text: 'b' },
      { kind: 'skipped', count: 0 },
      { kind: 'removed', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
  });

  it('has no diff for other tools or malformed input', () => {
    expect(toolDiff('Bash', { command: 'ls' })).toBeNull();
    expect(toolDiff('Edit', { old_string: 1 })).toBeNull();
    expect(toolDiff('Write', null)).toBeNull();
  });
});
