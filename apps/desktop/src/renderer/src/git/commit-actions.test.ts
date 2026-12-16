import type { GitChange, GitStatus, GitUpstream } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  type CommitActionInput,
  type MenuEntry,
  menuEntries,
  NO_REBASE_INPUT,
  primaryAction,
  rebaseFailureText,
  remoteFailureText,
} from './commit-actions';

const change = (path: string): GitChange => ({
  path,
  originalPath: null,
  kind: 'modified',
  additions: 1,
  deletions: 0,
});

const upstream = (ahead: number, behind: number, olderCopies = false): GitUpstream => ({
  name: 'origin/main',
  revision: 'abc',
  ahead,
  behind,
  olderCopies,
});

const input = (status: Partial<GitStatus>, overrides: Partial<CommitActionInput> = {}): CommitActionInput => ({
  status: {
    branch: 'main',
    head: null,
    changes: [],
    staged: [],
    conflicts: [],
    submodules: [],
    operation: null,
    remoteElsewhere: false,
    upstream: upstream(0, 0),
    ...status,
  },
  hasMessage: false,
  committing: false,
  running: null,
  rebase: NO_REBASE_INPUT,
  suppressPull: false,
  ...overrides,
});

const menu = (entries: readonly MenuEntry[]): string[] =>
  entries.map((entry) =>
    entry === 'separator'
      ? '---'
      : [entry.label, entry.status, entry.disabled ? '(disabled)' : null].filter(Boolean).join(' '),
  );

describe('primaryAction', () => {
  it('commits, stages or explains why it cannot, before any remote action', () => {
    expect(primaryAction(input({ staged: [change('a')] }, { hasMessage: true }))).toMatchObject({
      kind: 'commit',
      disabled: false,
      title: 'Commit staged changes',
    });
    expect(primaryAction(input({ staged: [change('a')], upstream: upstream(2, 0) }))).toMatchObject({
      kind: 'commit',
      disabled: true,
      title: 'Enter a commit message to commit',
    });
    expect(primaryAction(input({ changes: [change('a')], upstream: upstream(2, 0) }))).toMatchObject({
      kind: 'stageAll',
      label: 'Stage All',
      icon: 'plus',
    });
    expect(
      primaryAction(input({ conflicts: [{ path: 'a', kind: 'bothModified', deleted: false }] }, { hasMessage: true })),
    ).toMatchObject({ kind: 'commit', disabled: true, title: 'Resolve conflicts before committing' });
  });

  it('picks the remote action from the upstream state like Orca', () => {
    expect(primaryAction(input({ upstream: null, remoteElsewhere: false }))).toMatchObject({
      kind: 'publish',
      label: 'Publish Branch',
      title: 'Publish this branch to origin',
      icon: 'cloudUpload',
    });
    expect(primaryAction(input({ branch: null, upstream: null, remoteElsewhere: false }))).toMatchObject({
      kind: 'commit',
      disabled: true,
      title: 'Check out a branch before publishing commits.',
    });
    expect(primaryAction(input({ upstream: upstream(1, 1, true) }))).toMatchObject({
      kind: 'forcePush',
      title:
        'Remote only has older copies of local commits. Force push 1 branch commit with lease to update origin/main.',
    });
    expect(primaryAction(input({ upstream: upstream(2, 3) }))).toMatchObject({ kind: 'sync', title: 'Pull 3, push 2' });
    expect(primaryAction(input({ upstream: upstream(0, 1) }))).toMatchObject({
      kind: 'pull',
      title: 'Pull 1 commit',
      icon: null,
    });
    expect(primaryAction(input({ upstream: upstream(2, 0) }))).toMatchObject({ kind: 'push', title: 'Push 2 commits' });
    expect(primaryAction(input({}))).toMatchObject({
      kind: 'commit',
      disabled: true,
      title: 'Nothing to commit. Branch is up to date.',
    });
  });

  it('disables itself while an action runs, spinning when it is that action', () => {
    expect(primaryAction(input({ upstream: upstream(2, 0) }, { running: 'forcePush' }))).toMatchObject({
      kind: 'push',
      disabled: true,
      spinning: true,
      title: 'Force Push in progress…',
    });
    expect(primaryAction(input({ upstream: upstream(2, 0) }, { running: 'fetch' }))).toMatchObject({
      kind: 'push',
      disabled: true,
      spinning: false,
    });
    expect(primaryAction(input({ staged: [change('a')] }, { committing: true, hasMessage: true }))).toMatchObject({
      kind: 'commit',
      spinning: true,
      title: 'Commit in progress…',
    });
  });
});

describe('remote action in another worktree', () => {
  it('disables the remote primary action, like Orca, but keeps committing possible', () => {
    expect(primaryAction(input({ upstream: upstream(2, 0), remoteElsewhere: true }))).toMatchObject({
      label: 'Git operation running elsewhere',
      disabled: true,
    });
    expect(primaryAction(input({ staged: [change('a')], remoteElsewhere: true }, { hasMessage: true }))).toMatchObject({
      kind: 'commit',
      disabled: false,
    });
  });
});

describe('menuEntries', () => {
  it('lists only the useful actions, then Force Push and Fetch', () => {
    expect(menu(menuEntries(input({})))).toEqual(['Force Push', 'Fetch']);
    expect(menu(menuEntries(input({ upstream: null, remoteElsewhere: false })))).toEqual([
      'Push',
      '---',
      'Force Push',
      'Fetch',
    ]);
    expect(menu(menuEntries(input({ upstream: upstream(2, 0) })))).toEqual([
      'Sync ↓0 ↑2',
      '---',
      'Force Push ↑2',
      'Fetch',
    ]);
    expect(menu(menuEntries(input({ upstream: upstream(0, 3) })))).toEqual([
      'Sync ↓3 ↑0',
      'Fast-forward ↓3',
      '---',
      'Force Push Replaces ↓3',
      'Fetch',
    ]);
    expect(menu(menuEntries(input({ upstream: upstream(1, 1, true) })))).toEqual(['Push ↑1', '---', 'Fetch']);
  });

  it('offers commit-and-push actions and publishing while changes are staged', () => {
    expect(menu(menuEntries(input({ staged: [change('a')], upstream: null, remoteElsewhere: false })))).toEqual([
      'Push',
      'Publish Branch',
      '---',
      'Force Push',
      'Fetch',
    ]);
    expect(menu(menuEntries(input({ staged: [change('a')], upstream: upstream(1, 0) }, { hasMessage: true })))).toEqual(
      ['Commit & Push', 'Commit & Sync', 'Push ↑1', 'Sync ↓0 ↑1', '---', 'Force Push ↑1', 'Fetch'],
    );
    expect(
      menu(menuEntries(input({ staged: [change('a')], upstream: upstream(1, 1, true) }, { hasMessage: true }))),
    ).toEqual(['Commit & Force Push', 'Push ↑1', '---', 'Force Push ↑1', 'Fetch']);
  });

  it('leaves only a disabled Fetch while an action runs', () => {
    expect(menu(menuEntries(input({ upstream: upstream(2, 0) }, { running: 'push' })))).toEqual(['Fetch (disabled)']);
  });
});

describe('remoteFailureText', () => {
  const failed = (
    reason: Parameters<typeof remoteFailureText>[1]['reason'],
    detail: string | null = null,
    pushStage = false,
  ) => ({ kind: 'failed', reason, detail, pushStage }) as const;

  it('explains each failure for the action that hit it', () => {
    expect(remoteFailureText('push', failed('rejected'))).toBe(
      'Push rejected — remote has changes. Pull first, then try again.',
    );
    expect(remoteFailureText('sync', failed('rejected', null, true))).toBe(
      'Sync failed — remote moved while syncing. Try again.',
    );
    expect(remoteFailureText('forcePush', failed('staleLease'))).toBe(
      'Force push rejected — remote changed since last fetch. Fetch first, then try again.',
    );
    expect(remoteFailureText('fastForward', failed('localChanges'))).toBe(
      'Fast-forward blocked — commit or stash your local changes first.',
    );
    expect(remoteFailureText('pull', failed('conflicts'))).toBe(
      'Pull stopped with merge conflicts. Resolve them in Source Control, then commit the merge.',
    );
    expect(remoteFailureText('fetch', failed('authentication'))).toBe(
      'Fetch failed. Authentication failed. Check your remote credentials.',
    );
    expect(remoteFailureText('push', failed('other', "fatal: 'origin' does not appear to be a git repository."))).toBe(
      "Push failed. fatal: 'origin' does not appear to be a git repository. Check your remote access and try again.",
    );
    expect(remoteFailureText('publish', failed('other', 'whatever'))).toBe(
      'Publish Branch failed. Check your remote access and try again.',
    );
    expect(remoteFailureText('pull', failed('other', 'fatal: refusing'))).toBe('fatal: refusing');
  });
});

describe('rebase onto the base', () => {
  const rebase = { base: 'origin/main', behind: 2, autoStash: false };

  it('offers the rebase when the branch is behind a remote base and the tree is clean', () => {
    expect(menu(menuEntries(input({}, { rebase })))).toEqual([
      'Rebase onto origin/main ↓2',
      '---',
      'Force Push',
      'Fetch',
    ]);
    expect(menu(menuEntries(input({}, { rebase: { ...rebase, behind: 0 } })))).toEqual(['Force Push', 'Fetch']);
    expect(menu(menuEntries(input({}, { rebase: { ...rebase, base: 'main' } })))).toEqual(['Force Push', 'Fetch']);
    expect(menu(menuEntries(input({ changes: [change('a')] }, { rebase })))).toEqual(['Force Push', 'Fetch']);
    expect(menu(menuEntries(input({ changes: [change('a')] }, { rebase: { ...rebase, autoStash: true } })))).toEqual([
      'Rebase onto origin/main ↓2',
      '---',
      'Force Push',
      'Fetch',
    ]);
  });

  it('stops offering to pull back the old remote copy after a rebase', () => {
    const diverged = input({ upstream: upstream(2, 3) }, { suppressPull: true });
    expect(primaryAction(diverged)).toMatchObject({ kind: 'commit', disabled: true, title: 'Nothing to commit' });
    expect(menu(menuEntries(diverged))).toEqual(['Force Push Replaces ↓3', 'Fetch']);
  });

  it('explains rebase failures', () => {
    expect(rebaseFailureText({ kind: 'failed', reason: 'conflicts', detail: null })).toBe(
      'Rebase stopped with conflicts. Resolve them in Source Control, then continue the rebase.',
    );
    expect(rebaseFailureText({ kind: 'failed', reason: 'other', detail: 'fatal: nope.' })).toBe(
      'Rebase failed. fatal: nope.',
    );
  });
});
