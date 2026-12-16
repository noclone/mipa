import type { BranchCompare, GitChange, GitCommit, GitStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  allChangesDetail,
  commitDetail,
  compareChips,
  filterCommits,
  followRebaseMark,
  markAfterRebase,
  suppressesPull,
  uncommittedDetail,
} from './branch-compare';

const HASH = 'a'.repeat(40);
const change = (path: string): GitChange => ({
  path,
  originalPath: null,
  kind: 'modified',
  additions: 1,
  deletions: 0,
});

const status = (overrides: Partial<GitStatus> = {}): GitStatus => ({
  branch: 'feature',
  head: HASH,
  changes: [],
  staged: [],
  conflicts: [],
  submodules: [],
  operation: null,
  upstream: null,
  remoteElsewhere: false,
  ...overrides,
});

const ready = (overrides: Partial<Extract<BranchCompare, { status: 'ready' }>> = {}): BranchCompare => ({
  status: 'ready',
  baseRef: 'refs/remotes/origin/main',
  base: HASH,
  head: HASH,
  mergeBase: HASH,
  ahead: 0,
  behind: 0,
  changes: [],
  ...overrides,
});

const commit = (subject: string, hash: string, authorName: string): GitCommit => ({
  hash,
  parents: [],
  subject,
  message: subject,
  authorName,
  authorEmail: 'a@example.com',
  authoredAt: Date.parse('2026-12-06T10:00:00Z') / 1000,
  refs: [],
});

describe('compareChips', () => {
  it('counts the commits ahead of and behind the base, singular and plural', () => {
    expect(compareChips(ready({ ahead: 1, behind: 3 }))).toEqual([
      { text: '↑1', title: '1 commit ahead of origin/main' },
      { text: '↓3', title: '3 commits behind origin/main' },
    ]);
    expect(compareChips(ready())).toEqual([]);
    expect(compareChips(null)).toEqual([]);
  });
});

describe('scope details', () => {
  it('counts files across uncommitted and committed changes', () => {
    const current = status({ changes: [change('a')], staged: [change('a'), change('b')] });
    expect(allChangesDetail(current, ready({ ahead: 2, changes: [change('b'), change('c')] }))).toBe(
      '3 files · 2 commits',
    );
    expect(allChangesDetail(current, null)).toBe('2 files');
    expect(allChangesDetail(current, { status: 'noMergeBase', baseRef: 'origin/main', message: 'x' })).toBe(
      'No shared history with origin/main',
    );
    expect(uncommittedDetail(current)).toBe('2 files');
    expect(uncommittedDetail(status())).toBe('None');
  });
});

describe('commit list', () => {
  const commits = [
    commit('Fix login', `abc${'0'.repeat(37)}`, 'Ada'),
    commit('Add tests', `def${'0'.repeat(37)}`, 'Bob'),
  ];

  it('describes a commit by hash, author and age', () => {
    expect(commitDetail(commits[0] as GitCommit, Date.parse('2026-12-06T12:00:00Z'))).toBe(
      'abc0000 · Ada · 2 hours ago',
    );
  });

  it('filters by subject, hash prefix or author', () => {
    expect(filterCommits(commits, 'login').map((entry) => entry.subject)).toEqual(['Fix login']);
    expect(filterCommits(commits, 'DEF').map((entry) => entry.subject)).toEqual(['Add tests']);
    expect(filterCommits(commits, 'def').map((entry) => entry.subject)).toEqual(['Add tests']);
    expect(filterCommits(commits, 'bob').map((entry) => entry.subject)).toEqual(['Add tests']);
    expect(filterCommits(commits, ' ')).toHaveLength(2);
  });
});

describe('rebase mark', () => {
  const upstream = (ahead: number, behind: number, revision = 'up1') => ({
    name: 'origin/feature',
    revision,
    ahead,
    behind,
    olderCopies: false,
  });

  it('suppresses pulling while the branch only diverged because of the rebase', () => {
    const mark = markAfterRebase('feature', 'up1');
    expect(suppressesPull(mark)).toBe(false);
    const active = followRebaseMark(mark, status({ upstream: upstream(2, 1) }));
    expect(active).toEqual({ branch: 'feature', upstreamRevision: 'up1', behind: 1 });
    expect(suppressesPull(active)).toBe(true);
    expect(followRebaseMark(active, status({ upstream: upstream(3, 1) }))).toEqual(active);
  });

  it('forgets the rebase once the branch, the upstream or the divergence changes', () => {
    const active = { branch: 'feature', upstreamRevision: 'up1', behind: 1 };
    expect(followRebaseMark(active, status({ branch: 'main', upstream: upstream(2, 1) }))).toBeNull();
    expect(followRebaseMark(active, status({ upstream: upstream(2, 1, 'up2') }))).toBeNull();
    expect(followRebaseMark(active, status({ upstream: upstream(2, 0) }))).toBeNull();
    expect(followRebaseMark(active, status({ upstream: upstream(2, 2) }))).toBeNull();
    expect(markAfterRebase('feature', null)).toBeNull();
  });
});
