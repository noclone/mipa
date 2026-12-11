import { describe, expect, it } from 'vitest';
import {
  ageLabel,
  branchExample,
  deleteToast,
  forgottenToast,
  isValidPrefix,
  lossSummary,
  noticeToast,
} from './worktree-texts';

const NOW = Date.parse('2026-12-06T12:00:00Z');

describe('worktree texts', () => {
  it('names the workspaces forgotten because their folder is gone', () => {
    expect(forgottenToast(['krill'])).toEqual({
      title: 'Workspace krill removed',
      description: 'Its folder no longer exists, so mipa removed it from the sidebar.',
    });
    expect(forgottenToast(['krill', 'prawn'])).toEqual({
      title: '2 workspaces removed',
      description: 'Their folders no longer exist, so mipa removed them from the sidebar: krill, prawn.',
    });
  });

  it('summarizes what a delete would lose, like Orca', () => {
    const loss = { changes: 0, localOnly: [], localOnlyCount: 0, conflict: false };
    expect(lossSummary(loss)).toBe('No uncommitted changes');
    expect(lossSummary({ ...loss, changes: 2 })).toBe('2 uncommitted changes will be lost');
    expect(lossSummary({ ...loss, localOnlyCount: 1 })).toBe('1 local-only file will be lost');
    expect(lossSummary({ ...loss, changes: 1, localOnlyCount: 3 })).toBe(
      '1 uncommitted change and 3 local-only files will be lost',
    );
    expect(lossSummary({ ...loss, changes: 1, conflict: true })).toBe('Unresolved conflict');
  });

  it('formats ages like Orca cards', () => {
    expect(ageLabel(NOW - 30_000, NOW)).toBe('now');
    expect(ageLabel(NOW - 5 * 60_000, NOW)).toBe('5m');
    expect(ageLabel(NOW - 3 * 3_600_000, NOW)).toBe('3h');
    expect(ageLabel(NOW - 49 * 3_600_000, NOW)).toBe('2d');
  });

  it('previews branch prefixes and rejects the ones git refuses', () => {
    expect(branchExample({ kind: 'gitUsername' }, 'ada')).toBe('ada/my-feature');
    expect(branchExample({ kind: 'gitUsername' }, null)).toBeNull();
    expect(branchExample({ kind: 'custom', prefix: 'feature' }, null)).toBe('feature/my-feature');
    expect(branchExample({ kind: 'none' }, 'ada')).toBeNull();
    expect(isValidPrefix('feature')).toBe(true);
    expect(isValidPrefix('team/feature')).toBe(true);
    expect(['fea ture', 'a..b', 'x~', '-x', 'x.lock', '.x'].map(isValidPrefix)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it('turns creation notices into toasts', () => {
    expect(noticeToast({ kind: 'mainBehind', branch: 'main', behind: 3 })).toEqual({
      kind: 'message',
      title: 'Keep main up to date?',
      description: 'Local main is 3 commits behind. mipa can sync it so AI diffs stay accurate.',
      offerKeepUpToDate: true,
    });
    expect(noticeToast({ kind: 'mainNotUpdated', branch: 'main', reason: 'localCommits' })).toMatchObject({
      title: 'main not updated',
      description: 'Local-only commits on main.',
    });
    expect(noticeToast({ kind: 'mainNotUpdated', branch: 'main', reason: 'shallow' }).title).toBe(
      'Local main not updated: shallow clone',
    );
  });

  it('reports a kept branch and failed deletes, and stays quiet otherwise', () => {
    expect(deleteToast({ kind: 'deleted', name: 'Salmon', branch: 'deleted', branchName: 'salmon' })).toBeNull();
    expect(deleteToast({ kind: 'deleted', name: 'Salmon', branch: 'kept', branchName: 'salmon' })).toMatchObject({
      title: 'Workspace deleted, branch kept',
      forceBranch: 'salmon',
    });
    expect(deleteToast({ kind: 'failed', name: 'Salmon', reason: 'changes', detail: null })).toMatchObject({
      title: 'Failed to delete workspace Salmon',
      description: 'It has changed files. Use Force Delete to delete it anyway.',
    });
  });
});
