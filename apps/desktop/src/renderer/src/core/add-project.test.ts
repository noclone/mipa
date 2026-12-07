import { describe, expect, it } from 'vitest';
import { commonProjectsParent } from './add-project';

const project = (rootPath: string, worktree = false) => ({
  rootPath,
  worktree: worktree ? {} : null,
});

describe('commonProjectsParent', () => {
  it('is null without projects', () => {
    expect(commonProjectsParent([])).toBeNull();
  });

  it('picks the most frequent parent folder', () => {
    expect(commonProjectsParent([project('/home/u/other/a'), project('/home/u/dev/b'), project('/home/u/dev/c')])).toBe(
      '/home/u/dev',
    );
  });

  it('ignores worktrees', () => {
    expect(
      commonProjectsParent([
        project('/home/u/dev/a'),
        project('/home/u/wt/a-1', true),
        project('/home/u/wt/a-2', true),
      ]),
    ).toBe('/home/u/dev');
  });

  it('prefers the latest project on a tie', () => {
    expect(commonProjectsParent([project('/home/u/one/a'), project('/home/u/two/b')])).toBe('/home/u/two');
  });

  it('handles a project at the root of the file system', () => {
    expect(commonProjectsParent([project('/srv')])).toBe('/');
  });
});
