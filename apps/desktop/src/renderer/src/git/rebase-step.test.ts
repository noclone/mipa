import type { GitChange, GitStatus, RebaseContinueResult, RebaseStop } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { operationRow } from './operation-row';
import {
  afterContinue,
  afterInspection,
  canContinue,
  continueState,
  continueToast,
  NO_REBASE,
  type RebaseState,
  shouldInspect,
} from './rebase-step';

const TOKEN: RebaseStop = { head: 'h1', step: '1', incarnation: 'rebase-merge:1:2:onto:orig' };

const status = (overrides: Partial<GitStatus> = {}, index: string | null = 'i1'): GitStatus => ({
  branch: null,
  head: 'h1',
  changes: [],
  staged: [],
  conflicts: [],
  submodules: [],
  operation: { kind: 'rebase', identity: 'rebase-merge:1:2', index },
  upstream: null,
  remoteElsewhere: false,
  ...overrides,
});

const conflicted: GitChange = {
  path: 'e.ts',
  originalPath: null,
  kind: 'conflicted',
  additions: null,
  deletions: null,
};

const result = (overrides: Partial<RebaseContinueResult>): RebaseContinueResult => ({
  outcome: 'completed',
  message: null,
  stop: null,
  branch: null,
  index: null,
  ...overrides,
});

const inspected = (stop: RebaseStop = TOKEN, staged = true, index = 'i1') =>
  ({ outcome: 'inspected', stop, branch: 'feature', index, staged }) as const;

describe('continueState', () => {
  it('reads the paused step like Orca', () => {
    expect(continueState(NO_REBASE, 'h1')).toBe('unknown');
    const ready = afterInspection(NO_REBASE, 'h1', null, inspected());
    expect(continueState(ready, 'h1')).toBe('ready');
    expect(continueState(ready, 'h2')).toBe('unknown');
    const partial = afterInspection(NO_REBASE, 'h1', null, inspected({ ...TOKEN, step: null }));
    expect(continueState(partial, 'h1')).toBe('unreadable');
    expect(continueState({ ...NO_REBASE, failure: { head: 'h1', message: 'x' } }, 'h1')).toBe('unreadable');
    const empty = afterContinue(ready, result({ outcome: 'empty', stop: TOKEN, branch: 'feature', index: 'i1' }));
    expect(continueState(empty, 'h1')).toBe('empty');
    const stopped = afterContinue(ready, result({ outcome: 'stopped', stop: TOKEN, branch: 'feature' }));
    expect(continueState(stopped, 'h1')).toBe('blocked');
  });
});

describe('shouldInspect', () => {
  it('inspects an unknown step, and an empty step once the index changes', () => {
    expect(shouldInspect(NO_REBASE, status())).toBe(true);
    expect(shouldInspect(NO_REBASE, status({ operation: null }))).toBe(false);
    const ready = afterInspection(NO_REBASE, 'h1', null, inspected());
    expect(shouldInspect(ready, status())).toBe(false);
    const empty = afterContinue(ready, result({ outcome: 'empty', stop: TOKEN, index: 'i1' }));
    expect(shouldInspect(empty, status())).toBe(false);
    expect(shouldInspect(empty, status({}, 'i2'))).toBe(true);
    const failed: RebaseState = { ...NO_REBASE, failure: { head: 'h1', message: null } };
    expect(shouldInspect(failed, status())).toBe(false);
    expect(shouldInspect(failed, status({ head: 'h2' }))).toBe(true);
  });

  it('keeps an empty step empty when the index changed but nothing is staged', () => {
    const empty = afterContinue(NO_REBASE, result({ outcome: 'empty', stop: TOKEN, index: 'i1' }));
    expect(continueState(afterInspection(empty, 'h1', 'i2', inspected(TOKEN, false, 'i2')), 'h1')).toBe('empty');
    expect(continueState(afterInspection(empty, 'h1', 'i2', inspected(TOKEN, true, 'i2')), 'h1')).toBe('ready');
    expect(afterInspection(empty, 'h1', 'i2', inspected(TOKEN, true, 'i3')).failure).toEqual({
      head: 'h1',
      message: null,
    });
  });
});

describe('canContinue', () => {
  it('continues only from a complete step that git did not block', () => {
    const ready = afterInspection(NO_REBASE, 'h1', null, inspected());
    expect(canContinue(ready)).toEqual(TOKEN);
    expect(canContinue({ ...ready, continuing: true })).toBeNull();
    expect(canContinue(afterContinue(ready, result({ outcome: 'empty', stop: TOKEN })))).toBeNull();
  });
});

describe('continueToast', () => {
  it('words each outcome like Orca', () => {
    expect(continueToast(result({ outcome: 'completed' }))).toBeNull();
    expect(continueToast(result({ outcome: 'conflicted' }))).toEqual({
      kind: 'message',
      title: 'Rebase paused at the next conflict',
    });
    expect(continueToast(result({ outcome: 'stale' }))).toEqual({
      kind: 'error',
      title: 'Continue rebase failed',
      description: 'The rebase already moved on. Check the panel and try again.',
    });
    expect(continueToast(result({ outcome: 'failed', message: 'boom' }))).toEqual({
      kind: 'error',
      title: 'Continue rebase failed',
      description: 'boom',
    });
    expect(continueToast(result({ outcome: 'completedAutostashConflict' }))?.kind).toBe('warning');
  });
});

describe('operationRow for a rebase', () => {
  it('shows the rebased branch, then Continue, Retry or the reason it cannot continue', () => {
    expect(operationRow(status())).toMatchObject({
      verb: 'Rebasing',
      branch: null,
      primary: null,
      notes: ['Checking the rebase step'],
      abortLabel: 'Abort rebase',
    });
    const ready = afterInspection(NO_REBASE, 'h1', null, inspected());
    expect(operationRow(status(), ready)).toMatchObject({
      branch: 'feature',
      primary: 'continue',
      notes: [],
      tooltip: 'Rebasing feature',
    });
    expect(operationRow(status({ changes: [conflicted] }), ready)).toMatchObject({
      primary: null,
      notes: ['Resolve conflicts first'],
    });
    const empty = afterContinue(ready, result({ outcome: 'empty', stop: TOKEN, branch: 'feature', index: 'i1' }));
    expect(operationRow(status(), empty)).toMatchObject({
      detail: 'Empty step',
      primary: null,
      notes: ['Git paused this step. Finish it in a terminal or abort.'],
      tooltip: 'Rebasing Empty step\nGit paused this step. Finish it in a terminal or abort.',
    });
    const failed: RebaseState = {
      ...NO_REBASE,
      failure: { head: 'h1', message: 'Rebase state changed while checking.' },
    };
    expect(operationRow(status(), failed)).toMatchObject({
      detail: 'Check failed',
      primary: 'retry',
      notes: ['Rebase state changed while checking.'],
    });
  });
});
