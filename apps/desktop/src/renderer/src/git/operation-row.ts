import type { GitStatus, SequencerAction, SequencerOperation, SequencerOutcome } from '@mipa/protocol';
import { NO_REBASE, type RebaseState, rebaseRowParts } from './rebase-step';

export const ABORT_ARM_MS = 3000;

export interface OperationRow {
  readonly operation: SequencerOperation;
  readonly identity: string | null;
  readonly verb: string;
  readonly branch: string | null;
  readonly detail: string | null;
  readonly notes: readonly string[];
  readonly tooltip: string;
  readonly primary: 'continue' | 'retry' | null;
  readonly busy: boolean;
  readonly abortLabel: string;
  readonly abortBlockedReason: string | null;
}

const LABELS: Record<SequencerOperation, { readonly verb: string; readonly abort: string }> = {
  merge: { verb: 'Merging', abort: 'Abort merge' },
  rebase: { verb: 'Rebasing', abort: 'Abort rebase' },
  cherryPick: { verb: 'Cherry-picking', abort: 'Abort Cherry-pick' },
  revert: { verb: 'Reverting', abort: 'Abort Revert' },
};

const UNKNOWN_RUN =
  "Can't tell which run is paused, so Abort is off here. Refresh Source Control, or abort it in a terminal.";

export const operationRow = (status: GitStatus, rebase: RebaseState = NO_REBASE): OperationRow | null => {
  const operation = status.operation;
  if (operation === null) {
    return null;
  }
  const labels = LABELS[operation.kind];
  const unresolved = [...status.changes, ...status.staged].filter((change) => change.kind === 'conflicted').length;
  const parts =
    operation.kind === 'rebase'
      ? rebaseRowParts(rebase, status, unresolved, false)
      : {
          branch: status.branch,
          detail: null,
          primary: unresolved > 0 ? null : ('continue' as const),
          busy: false,
          note: unresolved > 0 ? 'Resolve conflicts first' : null,
          failureMessage: null,
        };
  const notes = [
    ...(operation.kind !== 'rebase' && status.branch === null ? ['Detached HEAD'] : []),
    ...(parts.note === null ? [] : [parts.note]),
    ...(parts.failureMessage === null ? [] : [parts.failureMessage]),
  ];
  const second = parts.detail ?? parts.branch;
  return {
    operation: operation.kind,
    identity: operation.identity,
    verb: labels.verb,
    branch: parts.branch,
    detail: parts.detail,
    notes,
    tooltip: [[labels.verb, second].filter((part) => part !== null).join(' '), ...notes].join('\n'),
    primary: parts.primary,
    busy: parts.busy,
    abortLabel: labels.abort,
    abortBlockedReason: operation.identity === null ? UNKNOWN_RUN : null,
  };
};

export const emptyOutcomeMessage = (operation: SequencerOperation): string =>
  operation === 'revert'
    ? 'Nothing to revert; the changes are already undone.'
    : 'Already applied, nothing to cherry-pick';

export const FAILURE_FALLBACK = 'Could not finish the operation. Refresh Source Control and try again.';

export const CHANGED_TOAST = {
  title: 'Nothing was aborted',
  description: 'The operation changed after Abort was chosen. Check its current state and try again.',
} as const;

export interface SequencerToast {
  readonly kind: 'message' | 'warning' | 'error';
  readonly title: string;
  readonly description?: string;
}

export const outcomeToast = (operation: SequencerOperation, outcome: SequencerOutcome): SequencerToast | null => {
  if (outcome === 'empty') {
    return { kind: 'message', title: emptyOutcomeMessage(operation) };
  }
  if (outcome === 'changed') {
    return { kind: 'warning', ...CHANGED_TOAST };
  }
  return null;
};

export const failureToast = (
  operation: SequencerOperation,
  action: SequencerAction,
  message: string,
): SequencerToast => {
  const text = message.trim();
  if (operation === 'rebase') {
    return { kind: 'error', title: 'Abort rebase failed', description: text || 'Failed to abort rebase' };
  }
  if (operation !== 'merge') {
    return { kind: 'error', title: text || FAILURE_FALLBACK };
  }
  return action === 'continue'
    ? { kind: 'error', title: 'Complete merge failed', description: text || 'Commit failed' }
    : { kind: 'error', title: 'Abort merge failed', description: text || 'Failed to abort merge' };
};

export const sidebarOperation = (status: GitStatus | null): string | null =>
  status?.operation?.kind === 'cherryPick' ? 'Cherry-picking' : null;
