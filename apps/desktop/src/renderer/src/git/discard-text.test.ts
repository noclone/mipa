import type { GitChange } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { discardFileText, discardSectionText } from './discard-text';

const change = (path: string, kind: GitChange['kind']): GitChange => ({
  path,
  originalPath: null,
  kind,
  additions: null,
  deletions: null,
});

describe('discard texts', () => {
  it('words a file discard like Orca, and an untracked file as a deletion', () => {
    expect(discardFileText('changes', change('README.md', 'modified'))).toEqual({
      title: 'Discard changes to "README.md"?',
      message: 'This will revert the unstaged changes to this file. This cannot be undone.',
      subject: 'README.md',
      confirmLabel: 'Discard',
    });
    expect(discardFileText('changes', change('docs/new.md', 'untracked')).title).toBe('Delete "new.md"?');
    expect(discardFileText('staged', change('src/main.ts', 'modified')).message).toContain('unstage and revert');
  });

  it('counts the files of a section', () => {
    expect(discardSectionText('staged', [change('a', 'added'), change('b', 'modified')])).toEqual({
      title: 'Discard all staged changes?',
      message:
        'This will unstage and revert all staged changes. Staged new files will be deleted. This cannot be undone.',
      subject: '2 files',
      confirmLabel: 'Discard all',
    });
    expect(discardSectionText('changes', [change('a', 'untracked')]).message).toBe(
      'This will revert unstaged changes and permanently delete any untracked files among these 1 file. This cannot be undone.',
    );
  });
});
