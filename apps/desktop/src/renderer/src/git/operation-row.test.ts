import type { GitChange, GitStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { failureToast, operationRow, outcomeToast, sidebarOperation } from './operation-row';

const change = (path: string, kind: GitChange['kind']): GitChange => ({
  path,
  originalPath: null,
  kind,
  additions: 0,
  deletions: 0,
});

const status = (overrides: Partial<GitStatus>): GitStatus => ({
  branch: 'main',
  head: null,
  changes: [],
  staged: [],
  conflicts: [],
  submodules: [],
  operation: { kind: 'cherryPick', identity: 'CHERRY_PICK_HEAD:1:2:3:4', index: null },
  upstream: null,
  remoteElsewhere: false,
  ...overrides,
});

describe('operationRow', () => {
  it('shows nothing without an operation in progress', () => {
    expect(operationRow(status({ operation: null }))).toBeNull();
  });

  it('names a merge like Orca', () => {
    expect(
      operationRow(status({ operation: { kind: 'merge', identity: 'MERGE_HEAD:1:2:3:4', index: null } })),
    ).toMatchObject({
      operation: 'merge',
      verb: 'Merging',
      tooltip: 'Merging main',
      abortLabel: 'Abort merge',
    });
  });

  it('offers Continue once no file is conflicted', () => {
    expect(operationRow(status({ staged: [change('e.ts', 'added')] }))).toEqual({
      operation: 'cherryPick',
      identity: 'CHERRY_PICK_HEAD:1:2:3:4',
      verb: 'Cherry-picking',
      branch: 'main',
      detail: null,
      notes: [],
      tooltip: 'Cherry-picking main',
      primary: 'continue',
      busy: false,
      abortLabel: 'Abort Cherry-pick',
      abortBlockedReason: null,
    });
  });

  it('asks to resolve conflicts first and names a detached HEAD', () => {
    const row = operationRow(
      status({
        branch: null,
        changes: [change('e.ts', 'conflicted')],
        operation: { kind: 'revert', identity: 'REVERT_HEAD:1:2:3:4', index: null },
      }),
    );
    expect(row).toMatchObject({
      verb: 'Reverting',
      branch: null,
      notes: ['Detached HEAD', 'Resolve conflicts first'],
      tooltip: 'Reverting\nDetached HEAD\nResolve conflicts first',
      primary: null,
      abortLabel: 'Abort Revert',
    });
  });

  it('turns Abort off when the paused run cannot be identified', () => {
    expect(
      operationRow(status({ operation: { kind: 'cherryPick', identity: null, index: null } }))?.abortBlockedReason,
    ).toBe("Can't tell which run is paused, so Abort is off here. Refresh Source Control, or abort it in a terminal.");
  });
});

describe('outcomeToast', () => {
  it('words the empty and changed outcomes like Orca and stays quiet otherwise', () => {
    expect(outcomeToast('cherryPick', 'empty')).toEqual({
      kind: 'message',
      title: 'Already applied, nothing to cherry-pick',
    });
    expect(outcomeToast('revert', 'empty')).toEqual({
      kind: 'message',
      title: 'Nothing to revert; the changes are already undone.',
    });
    expect(outcomeToast('revert', 'changed')).toEqual({
      kind: 'warning',
      title: 'Nothing was aborted',
      description: 'The operation changed after Abort was chosen. Check its current state and try again.',
    });
    expect(outcomeToast('cherryPick', 'done')).toBeNull();
  });
});

describe('failureToast', () => {
  it("titles merge failures like Orca and shows git's message for the others", () => {
    expect(failureToast('merge', 'continue', 'error: unmerged files\n')).toEqual({
      kind: 'error',
      title: 'Complete merge failed',
      description: 'error: unmerged files',
    });
    expect(failureToast('merge', 'abort', '')).toEqual({
      kind: 'error',
      title: 'Abort merge failed',
      description: 'Failed to abort merge',
    });
    expect(failureToast('cherryPick', 'continue', '')).toEqual({
      kind: 'error',
      title: 'Could not finish the operation. Refresh Source Control and try again.',
    });
  });
});

describe('sidebarOperation', () => {
  it("names only a cherry-pick in progress, as Orca's sidebar does", () => {
    expect(sidebarOperation(status({}))).toBe('Cherry-picking');
    expect(sidebarOperation(status({ operation: { kind: 'revert', identity: null, index: null } }))).toBeNull();
    expect(sidebarOperation(status({ operation: { kind: 'merge', identity: null, index: null } }))).toBeNull();
    expect(sidebarOperation(status({ operation: null }))).toBeNull();
    expect(sidebarOperation(null)).toBeNull();
  });
});
