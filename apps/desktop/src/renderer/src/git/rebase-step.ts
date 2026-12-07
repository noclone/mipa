import type { GitStatus, RebaseContinueResult, RebaseInspection, RebaseStop } from '@mipa/protocol';
import type { SequencerToast } from './operation-row';

export interface PausedStep {
  readonly token: RebaseStop;
  readonly index: string | null;
  readonly branch: string | null;
  readonly blocked: 'empty' | 'stopped' | null;
}

export interface InspectFailure {
  readonly head: string | null;
  readonly message: string | null;
}

export interface RebaseState {
  readonly step: PausedStep | null;
  readonly failure: InspectFailure | null;
  readonly retrying: boolean;
  readonly continuing: boolean;
}

export const NO_REBASE: RebaseState = { step: null, failure: null, retrying: false, continuing: false };

export type ContinueState = 'ready' | 'empty' | 'blocked' | 'unreadable' | 'unknown';

const complete = (token: RebaseStop): boolean =>
  token.head !== null && token.step !== null && token.incarnation !== null;

export const continueState = (state: RebaseState, head: string | null): ContinueState => {
  if (state.failure !== null && state.failure.head === head) {
    return 'unreadable';
  }
  const step = state.step;
  if (step === null) {
    return 'unknown';
  }
  if (!complete(step.token)) {
    return 'unreadable';
  }
  if (head !== null && step.token.head !== head) {
    return 'unknown';
  }
  if (step.blocked === 'empty') {
    return 'empty';
  }
  return step.blocked === null ? 'ready' : 'blocked';
};

const rebasing = (status: GitStatus | null): status is GitStatus => status?.operation?.kind === 'rebase';

export const changedIndex = (state: RebaseState, status: GitStatus | null): string | null => {
  const index = status?.operation?.index ?? null;
  const step = state.step;
  return step?.blocked === 'empty' && index !== null && step.index !== null && index !== step.index ? index : null;
};

export const shouldInspect = (state: RebaseState, status: GitStatus | null): boolean =>
  rebasing(status) &&
  !(state.failure !== null && state.failure.head === status.head) &&
  (continueState(state, status.head) === 'unknown' || changedIndex(state, status) !== null);

type StepResult =
  | (RebaseContinueResult & { readonly staged?: boolean })
  | {
      readonly outcome: 'inspected';
      readonly stop: RebaseStop;
      readonly branch: string | null;
      readonly index: string;
    };

const fromResult = (state: RebaseState, result: StepResult): RebaseState => ({
  ...state,
  step:
    result.stop === null
      ? null
      : {
          token: result.stop,
          index: result.index,
          branch: result.branch,
          blocked: result.outcome === 'empty' || result.outcome === 'stopped' ? result.outcome : null,
        },
  failure: null,
});

const sameToken = (left: RebaseStop, right: RebaseStop): boolean =>
  left.head === right.head && left.step === right.step && left.incarnation === right.incarnation;

export const afterInspection = (
  state: RebaseState,
  head: string | null,
  reinspectedIndex: string | null,
  inspection: RebaseInspection,
): RebaseState => {
  if (inspection.outcome === 'failed') {
    return {
      ...state,
      step: reinspectedIndex === null ? null : state.step,
      failure: { head, message: inspection.message },
    };
  }
  if (inspection.outcome === 'notRebasing') {
    return { ...state, step: null, failure: null };
  }
  if (reinspectedIndex === null) {
    return fromResult(state, inspection);
  }
  if (inspection.index !== reinspectedIndex) {
    return { ...state, failure: { head, message: null } };
  }
  const current = state.step?.token;
  const moved = current === undefined || !sameToken(inspection.stop, current);
  return moved || inspection.staged
    ? fromResult(state, inspection)
    : fromResult(state, {
        outcome: 'empty',
        message: null,
        stop: inspection.stop,
        branch: inspection.branch,
        index: inspection.index,
      });
};

export const afterInspectionError = (state: RebaseState, head: string | null, message: string | null): RebaseState => ({
  ...state,
  failure: { head, message },
});

export const afterContinue = (state: RebaseState, result: RebaseContinueResult): RebaseState =>
  fromResult(state, result);

export const CONTINUE_FAILED = 'Continue rebase failed';

export const continueToast = (result: RebaseContinueResult): SequencerToast | null => {
  switch (result.outcome) {
    case 'completed':
      return null;
    case 'completedAutostashConflict':
      return {
        kind: 'warning',
        title: "Rebased. Your uncommitted changes didn't reapply cleanly; they're saved in the stash.",
      };
    case 'conflicted':
      return { kind: 'message', title: 'Rebase paused at the next conflict' };
    case 'empty':
      return {
        kind: 'message',
        title: 'Nothing to commit in this step. Abort the rebase or finish it in a terminal.',
      };
    case 'stopped':
      return {
        kind: 'message',
        title: 'Git paused the rebase',
        ...(result.message ? { description: result.message } : {}),
      };
    case 'notRebasing':
      return { kind: 'message', title: 'No rebase is in progress' };
    case 'stale':
      return {
        kind: 'error',
        title: CONTINUE_FAILED,
        description: 'The rebase already moved on. Check the panel and try again.',
      };
    case 'failed':
      return { kind: 'error', title: CONTINUE_FAILED, ...(result.message ? { description: result.message } : {}) };
  }
};

export const continueErrorToast = (message: string): SequencerToast => ({
  kind: 'error',
  title: CONTINUE_FAILED,
  description: message || "Couldn't confirm the result. Source Control refreshed to show the current state.",
});

export const canContinue = (state: RebaseState): RebaseStop | null => {
  const step = state.step;
  return step !== null && step.blocked === null && complete(step.token) && !state.continuing ? step.token : null;
};

export interface RebaseRowParts {
  readonly branch: string | null;
  readonly detail: string | null;
  readonly primary: 'continue' | 'retry' | null;
  readonly busy: boolean;
  readonly note: string | null;
  readonly failureMessage: string | null;
}

export const rebaseRowParts = (
  state: RebaseState,
  status: GitStatus,
  unresolved: number,
  aborting: boolean,
): RebaseRowParts => {
  const continuation = continueState(state, status.head);
  let primary: RebaseRowParts['primary'] = null;
  let note: string | null = null;
  if (continuation === 'unreadable' || state.retrying) {
    primary = 'retry';
  } else if (unresolved > 0) {
    note = 'Resolve conflicts first';
  } else if (continuation === 'ready' || state.continuing) {
    primary = 'continue';
  } else {
    note =
      continuation === 'unknown'
        ? 'Checking the rebase step'
        : 'Git paused this step. Finish it in a terminal or abort.';
  }
  return {
    branch: state.step?.branch ?? status.branch,
    detail:
      continuation === 'unreadable'
        ? 'Check failed'
        : continuation === 'empty' && unresolved === 0
          ? 'Empty step'
          : null,
    primary: aborting ? null : primary,
    busy: primary === 'retry' ? state.retrying : state.continuing,
    note,
    failureMessage: continuation === 'unreadable' ? (state.failure?.message ?? null) : null,
  };
};
