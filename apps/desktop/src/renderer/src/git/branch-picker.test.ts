import type { GitStatus, LocalBranch, ProjectId, RemoteBranch } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { type PickerInput, pickerBlocker, pickerRows, relativeAge } from './branch-picker';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const HOUR = 60 * 60 * 1000;

const local = (name: string, hoursAgo: number): LocalBranch => ({
  name,
  committedAt: NOW - hoursAgo * HOUR,
  checkedOutIn: null,
});
const remote = (name: string): RemoteBranch => ({
  id: `refs/remotes/${name}`,
  name,
  localName: name.slice(name.indexOf('/') + 1),
});

const input = (overrides: Partial<PickerInput>): PickerInput => ({
  current: 'main',
  locals: [local('main', 1), local('feature', 30), local('fix-feature', 80)],
  remotes: [],
  query: '',
  blocker: null,
  now: NOW,
  projects: [],
  ...overrides,
});

const rows = (picked: PickerInput): string[] =>
  pickerRows(picked).map((row) => [row.kind, row.label, row.trailing, row.disabled ? 'disabled' : ''].join('|'));

const status = (overrides: Partial<GitStatus>): GitStatus => ({
  branch: 'main',
  head: null,
  changes: [],
  staged: [],
  conflicts: [],
  submodules: [],
  operation: null,
  remoteElsewhere: false,
  upstream: null,
  ...overrides,
});

describe('pickerRows', () => {
  it('lists the current branch first, then local branches with their age', () => {
    expect(rows(input({}))).toEqual([
      'current|main||disabled',
      'local|feature|yesterday|',
      'local|fix-feature|3 days ago|',
    ]);
  });

  it('ranks exact, prefix then substring matches and offers to create a new branch', () => {
    expect(rows(input({ query: 'feat' }))).toEqual([
      'current|main||disabled',
      'local|feature|yesterday|',
      'local|fix-feature|3 days ago|',
      'create|Create branch feat from main||',
    ]);
    expect(rows(input({ query: 'feature' }))).toEqual([
      'current|main||disabled',
      'local|feature|yesterday|',
      'local|fix-feature|3 days ago|',
    ]);
    expect(rows(input({ query: 'bad..name' }))).toEqual(['current|main||disabled']);
  });

  it('adds remote branches that have no local branch yet', () => {
    expect(
      rows(input({ remotes: [remote('origin/feature'), remote('origin/topic')], locals: [local('main', 1)] })),
    ).toEqual(['current|main||disabled', 'remote|origin/feature|remote|', 'remote|origin/topic|remote|']);
    expect(rows(input({ remotes: [remote('origin/feature'), remote('origin/topic')] }))).toEqual([
      'current|main||disabled',
      'local|feature|yesterday|',
      'local|fix-feature|3 days ago|',
      'remote|origin/topic|remote|',
    ]);
    expect(rows(input({ query: 'topic', remotes: [remote('origin/topic')] }))).toEqual([
      'current|main||disabled',
      'remote|origin/topic|remote|',
    ]);
  });

  it('keeps creating a branch possible when only local changes block switching', () => {
    const dirty = { text: 'Commit or discard 2 changed files before switching branches.', allowsCreate: true };
    expect(rows(input({ query: 'new', blocker: dirty }))).toEqual([
      'current|main||disabled',
      'create|Create branch new from main||',
    ]);
    expect(rows(input({ query: 'feat', blocker: { text: 'busy', allowsCreate: false } }))).toEqual([
      'current|main||disabled',
      'local|feature|yesterday|disabled',
      'local|fix-feature|3 days ago|disabled',
      'create|Create branch feat from main||disabled',
    ]);
  });
});

describe('branches checked out in another worktree', () => {
  it('opens the workspace that has the branch, or shows where git checked it out', () => {
    const picked = pickerRows(
      input({
        locals: [
          { name: 'main', committedAt: NOW, checkedOutIn: null },
          { name: 'salmon', committedAt: NOW, checkedOutIn: '/ws/app/salmon' },
          { name: 'external', committedAt: NOW, checkedOutIn: '/tmp/other' },
        ],
        projects: [{ id: 'w' as ProjectId, rootPath: '/ws/app/salmon' }],
        blocker: { text: 'busy', allowsCreate: true },
      }),
    );
    expect(picked.slice(1).map((row) => [row.label, row.trailing, row.disabled, row.openProjectId])).toEqual([
      ['salmon', 'Open workspace', false, 'w'],
      ['external', 'Checked out in /tmp/other', true, null],
    ]);
  });
});

describe('pickerBlocker', () => {
  it('blocks on local changes, then on an operation in progress', () => {
    const change = { originalPath: null, kind: 'modified' as const, additions: 1, deletions: 0 };
    expect(pickerBlocker(status({}))).toBeNull();
    expect(pickerBlocker(status({ changes: [{ ...change, path: 'a' }], staged: [{ ...change, path: 'a' }] }))).toEqual({
      text: 'Commit or discard 1 changed file before switching branches.',
      allowsCreate: true,
    });
    expect(pickerBlocker(status({ operation: { kind: 'rebase', identity: null, index: null } }))).toEqual({
      text: 'Finish or abort the rebase before switching branches.',
      allowsCreate: false,
    });
  });
});

describe('relativeAge', () => {
  it('speaks in minutes, hours, then days', () => {
    expect(relativeAge(NOW - 5 * 60 * 1000, NOW)).toBe('5 minutes ago');
    expect(relativeAge(NOW - 3 * HOUR, NOW)).toBe('3 hours ago');
    expect(relativeAge(NOW - 4 * 24 * HOUR, NOW)).toBe('4 days ago');
  });
});
