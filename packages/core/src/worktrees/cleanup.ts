import type { WorkspaceCleanup } from '@mipa/protocol';

const DAY = 24 * 60 * 60 * 1000;

export interface CleanupCandidate {
  readonly edited: boolean;
  readonly commitsBeyondBase: number | null;
  readonly ownCommits: number | null;
  readonly merged: boolean;
  readonly unpushed: number | null;
  readonly lastActivity: number;
}

export type CleanupRule = 'merged' | 'unchanged' | 'inactive';

export const cleanupVerdict = (
  candidate: CleanupCandidate,
  rules: WorkspaceCleanup,
  now: number,
): CleanupRule | null => {
  if (candidate.edited) {
    return null;
  }
  const ownCommits = candidate.ownCommits ?? candidate.commitsBeyondBase ?? 0;
  if (rules.deleteUnchanged && candidate.commitsBeyondBase === 0 && ownCommits === 0) {
    return 'unchanged';
  }
  if (rules.deleteMerged && candidate.merged && ownCommits > 0) {
    return 'merged';
  }
  if (
    rules.inactiveDays !== null &&
    candidate.unpushed === 0 &&
    now - candidate.lastActivity >= rules.inactiveDays * DAY
  ) {
    return 'inactive';
  }
  return null;
};
