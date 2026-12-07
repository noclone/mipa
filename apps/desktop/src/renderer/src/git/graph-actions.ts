import type { CommitApplyOutcome, GitCommit, GitRef } from '@mipa/protocol';

export type GraphAction = 'checkoutBranch' | 'createBranch' | 'checkout' | 'cherryPick' | 'revert';

export const COMMIT_ACTIONS: readonly GraphAction[] = ['checkout', 'createBranch', 'cherryPick', 'revert'];

export type ActionResult =
  | { readonly kind: 'landed'; readonly commit: string | null; readonly branch: string | null }
  | {
      readonly kind: 'landedWithWarning';
      readonly commit: string | null;
      readonly branch: string | null;
      readonly message: string;
    }
  | { readonly kind: 'empty' }
  | { readonly kind: 'conflicted' }
  | { readonly kind: 'refused'; readonly message: string };

export interface ToastText {
  readonly title: string;
  readonly description: string | null;
}

export const MERGE_REASON = "Can't cherry-pick/revert a merge commit from here";

export const actionLabel = (action: GraphAction): string => {
  switch (action) {
    case 'checkoutBranch':
      return 'Check out branch';
    case 'createBranch':
      return 'Create branch here';
    case 'checkout':
      return 'Check out commit';
    case 'cherryPick':
      return 'Cherry-pick';
    case 'revert':
      return 'Revert';
  }
};

export const isMerge = (commit: GitCommit): boolean => commit.parents.length > 1;

export const actionDisabled = (action: GraphAction, commit: GitCommit, running: boolean): boolean =>
  running || (isMerge(commit) && (action === 'cherryPick' || action === 'revert'));

export const shortHash = (hash: string): string => hash.slice(0, 7);

export const confirmQuestion = (action: GraphAction, commit: GitCommit, branch: GitRef | null): string =>
  `${actionLabel(action)} ${branch?.name ?? shortHash(commit.hash)}?`;

export const fromApplyOutcome = (outcome: CommitApplyOutcome): ActionResult => {
  switch (outcome.kind) {
    case 'landed':
      return outcome.warning === null
        ? { kind: 'landed', commit: outcome.commit, branch: outcome.branch }
        : { kind: 'landedWithWarning', commit: outcome.commit, branch: outcome.branch, message: outcome.warning };
    case 'empty':
      return { kind: 'empty' };
    case 'conflicted':
      return { kind: 'conflicted' };
  }
};

const landedTitle = (action: GraphAction, commit: string | null, branch: string | null): string =>
  action === 'createBranch'
    ? `Created ${branch ?? ''} at ${shortHash(commit ?? '')}`
    : `Now at ${shortHash(commit ?? '')} on ${branch === null || branch === '' ? 'detached HEAD' : branch}`;

const OPERATION_IN_PROGRESS =
  /^Finish or abort the (merge|rebase|cherry-pick|revert) in progress before trying again\.$/;

const OPERATION_NAMES: Record<string, string> = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert',
};

const refusalText = (message: string): string => {
  const operation = OPERATION_IN_PROGRESS.exec(message)?.[1];
  return operation === undefined
    ? message
    : `Finish or abort the ${OPERATION_NAMES[operation] ?? operation} in progress before trying again.`;
};

export const resultToast = (action: GraphAction, result: ActionResult): ToastText => {
  switch (result.kind) {
    case 'landed':
      return { title: landedTitle(action, result.commit, result.branch), description: null };
    case 'landedWithWarning':
      return {
        title: 'The action completed, but Git reported a problem.',
        description: [landedTitle(action, result.commit, result.branch), result.message].join('\n'),
      };
    case 'conflicted':
      return {
        title: 'Resolve the conflicts in Source Control, then continue or abort the operation.',
        description: null,
      };
    case 'empty':
      return {
        title:
          action === 'revert'
            ? 'Nothing to revert; the changes are already undone.'
            : 'Already applied, nothing to cherry-pick',
        description: null,
      };
    case 'refused':
      return { title: 'The action did not complete.', description: refusalText(result.message) };
  }
};

export const landedCommit = (result: ActionResult): string | null =>
  result.kind === 'landed' || result.kind === 'landedWithWarning' ? result.commit : null;
