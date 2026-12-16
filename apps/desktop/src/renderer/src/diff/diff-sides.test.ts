import type { FileDiff } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { diffContent, wholeFileTint } from './diff-sides';

const file = (original: FileDiff['original'], modified: FileDiff['modified']): FileDiff => ({
  path: 'a.ts',
  originalPath: null,
  kind: 'modified',
  original,
  modified,
  submodule: null,
});

describe('wholeFileTint', () => {
  it('marks a diff whose one side is empty as a whole file added or deleted', () => {
    expect(wholeFileTint('', 'fix\n')).toBe('added');
    expect(wholeFileTint('fix\n', '')).toBe('deleted');
    expect(wholeFileTint('a\n', 'b\n')).toBeNull();
    expect(wholeFileTint('', '')).toBeNull();
  });
});

describe('diffContent', () => {
  it('shows a missing side as an empty text', () => {
    expect(diffContent(file({ kind: 'missing' }, { kind: 'text', text: 'new' }))).toEqual({
      kind: 'text',
      original: '',
      modified: 'new',
    });
  });

  it('replaces binary and too large files with a notice', () => {
    expect(diffContent(file({ kind: 'binary' }, { kind: 'missing' }))).toEqual({
      kind: 'notice',
      message: 'Binary file not shown.',
    });
    expect(diffContent(file({ kind: 'text', text: '' }, { kind: 'tooLarge' }))).toEqual({
      kind: 'notice',
      message: 'This file is too large to show.',
    });
  });
});
