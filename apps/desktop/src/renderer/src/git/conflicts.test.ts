import type { GitChange, GitStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { listRows } from './change-rows';
import { conflictBadge, conflictRank, NO_TRACKING, nextTracking, splitConflicts, trackConflict } from './conflicts';

const change = (path: string, kind: GitChange['kind']): GitChange => ({
  path,
  originalPath: null,
  kind,
  additions: null,
  deletions: null,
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

describe('splitConflicts', () => {
  it('pins unresolved conflicts and the files resolved from Source Control, leaving the rest', () => {
    const tracking = trackConflict(NO_TRACKING, 'b.ts', 'bothAdded');
    const split = splitConflicts(
      status({
        changes: [change('a.ts', 'conflicted'), change('c.ts', 'modified')],
        staged: [change('b.ts', 'added'), change('d.ts', 'modified')],
        conflicts: [{ path: 'a.ts', kind: 'deletedByThem', deleted: false }],
      }),
      tracking,
    );
    expect(
      split.conflicts.map((entry) => [entry.change.path, entry.section, entry.kind, entry.state, entry.resolutions]),
    ).toEqual([
      ['a.ts', 'changes', 'deletedByThem', 'unresolved', ['keepFile', 'keepDeletion']],
      ['b.ts', 'staged', 'bothAdded', 'resolvedLocally', []],
    ]);
    expect(split.changes.map((entry) => entry.path)).toEqual(['c.ts']);
    expect(split.staged.map((entry) => entry.path)).toEqual(['d.ts']);
  });

  it('lists unresolved conflicts before resolved ones', () => {
    const tracking = trackConflict(NO_TRACKING, 'a.ts', 'bothModified');
    const split = splitConflicts(
      status({
        changes: [change('b.ts', 'conflicted')],
        staged: [change('a.ts', 'modified')],
        conflicts: [{ path: 'b.ts', kind: 'bothModified', deleted: false }],
      }),
      tracking,
    );
    const changes = split.conflicts.map((entry) => entry.change);
    expect(listRows(changes, conflictRank(split.conflicts)).map((row) => row.key)).toEqual(['b.ts', 'a.ts']);
  });
});

describe('nextTracking', () => {
  it('forgets files that left the status, and everything once the operation ends', () => {
    let tracking = trackConflict(trackConflict(NO_TRACKING, 'a.ts', 'bothModified'), 'gone.ts', 'bothAdded');
    tracking = nextTracking(tracking, status({ staged: [change('a.ts', 'modified')] }));
    expect([...tracking.paths.keys()]).toEqual(['a.ts']);
    expect(tracking.operation).toBe('cherryPick');
    tracking = nextTracking(tracking, status({ staged: [change('a.ts', 'modified')], operation: null }));
    expect(tracking.paths.size).toBe(0);
  });

  it('keeps the tracked files while conflicts remain without an operation', () => {
    const tracking = nextTracking(
      { operation: null, paths: new Map([['a.ts', 'bothModified']]) },
      status({
        operation: null,
        staged: [change('a.ts', 'modified')],
        changes: [change('b.ts', 'conflicted')],
        conflicts: [{ path: 'b.ts', kind: 'bothModified', deleted: false }],
      }),
    );
    expect([...tracking.paths.keys()]).toEqual(['a.ts']);
  });
});

describe('conflictBadge', () => {
  it('words the badge and its tooltip like Orca', () => {
    expect(conflictBadge({ kind: 'deletedByThem', state: 'unresolved' })).toEqual({
      label: 'Unresolved',
      title: 'Unresolved conflict (deleted by them)',
    });
    expect(conflictBadge({ kind: 'bothModified', state: 'resolvedLocally' })).toEqual({
      label: 'Resolved locally',
      title: 'Conflict resolved locally (both modified)',
    });
  });
});
