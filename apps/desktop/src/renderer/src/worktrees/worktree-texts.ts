import type {
  BranchPrefix,
  MainNotUpdatedReason,
  Project,
  WorkspaceState,
  WorktreeCreationStep,
  WorktreeDeleteOutcome,
  WorktreeLoss,
  WorktreeNotice,
} from '@mipa/protocol';

export const CREATION_STEPS: Record<WorktreeCreationStep, string> = {
  preparing: 'Preparing workspace…',
  fetching: 'Fetching base branch…',
  creating: 'Creating worktree…',
  settingUp: 'Setting up your workspace…',
};

export const CREATION_FAILED = 'Creation failed';

const count = (value: number, one: string, many: string): string => `${value} ${value === 1 ? one : many}`;

export const lossSummary = (loss: WorktreeLoss): string => {
  if (loss.conflict) {
    return 'Unresolved conflict';
  }
  const changes = loss.changes > 0 ? count(loss.changes, 'uncommitted change', 'uncommitted changes') : null;
  const files = loss.localOnlyCount > 0 ? count(loss.localOnlyCount, 'local-only file', 'local-only files') : null;
  if (changes !== null && files !== null) {
    return `${changes} and ${files} will be lost`;
  }
  if (changes !== null) {
    return `${changes} will be lost`;
  }
  if (files !== null) {
    return `${files} will be lost`;
  }
  return 'No uncommitted changes';
};

export const worktreesOf = (state: WorkspaceState, parent: Project): Project[] =>
  state.projects.filter((project) => project.worktree?.parentId === parent.id);

export const parentOf = (state: WorkspaceState, project: Project): Project | null =>
  project.worktree === null
    ? null
    : (state.projects.find((candidate) => candidate.id === project.worktree?.parentId) ?? null);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const worktreeActivity = (state: WorkspaceState, project: Project): number =>
  Math.max(
    project.worktree?.createdAt ?? 0,
    ...state.conversations
      .filter((conversation) => conversation.projectId === project.id)
      .map((conversation) => conversation.lastActiveAt),
  );

export const ageLabel = (at: number, now: number): string => {
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) {
    return 'now';
  }
  if (elapsed < HOUR) {
    return `${Math.floor(elapsed / MINUTE)}m`;
  }
  if (elapsed < DAY) {
    return `${Math.floor(elapsed / HOUR)}h`;
  }
  return `${Math.floor(elapsed / DAY)}d`;
};

export const branchExample = (prefix: BranchPrefix, username: string | null): string | null => {
  const value = prefix.kind === 'gitUsername' ? username : prefix.kind === 'custom' ? prefix.prefix.trim() : null;
  return value === null || value === '' ? null : `${value}/my-feature`;
};

const PREFIX_INVALID = /[\s~^:?*[\\]|\.\.|@\{|^-|\.$|\.lock$/;

export const isValidPrefix = (prefix: string): boolean => {
  const trimmed = prefix.trim().replace(/^\/+|\/+$/g, '');
  return trimmed === '' || (!PREFIX_INVALID.test(trimmed) && !trimmed.split('/').some((part) => part.startsWith('.')));
};

export interface NoticeToast {
  readonly kind: 'message' | 'success' | 'warning';
  readonly title: string;
  readonly description: string | null;
  readonly offerKeepUpToDate: boolean;
}

const NOT_UPDATED: Record<MainNotUpdatedReason, (branch: string) => string> = {
  uncommittedChanges: (branch) => `Uncommitted changes in ${branch}.`,
  localCommits: (branch) => `Local-only commits on ${branch}.`,
  shallow: () => 'Shallow clone.',
  failed: () => 'Git could not fast-forward it.',
};

export const noticeToast = (notice: WorktreeNotice): NoticeToast => {
  switch (notice.kind) {
    case 'localBase':
      return {
        kind: 'warning',
        title: 'Workspace created from a local base',
        description: `The remote-tracking ref "${notice.remoteRef}" was unavailable, so mipa used local "${notice.localRef}" instead. This workspace may not include the latest remote changes.`,
        offerKeepUpToDate: false,
      };
    case 'mainUpdated':
      return { kind: 'success', title: `Updated ${notice.branch}`, description: null, offerKeepUpToDate: false };
    case 'mainNotUpdated':
      return notice.reason === 'shallow'
        ? {
            kind: 'warning',
            title: `Local ${notice.branch} not updated: shallow clone`,
            description: null,
            offerKeepUpToDate: false,
          }
        : {
            kind: 'warning',
            title: `${notice.branch} not updated`,
            description: NOT_UPDATED[notice.reason](notice.branch),
            offerKeepUpToDate: false,
          };
    case 'mainBehind':
      return {
        kind: 'message',
        title: `Keep ${notice.branch} up to date?`,
        description: `Local ${notice.branch} is ${count(notice.behind, 'commit', 'commits')} behind. mipa can sync it so AI diffs stay accurate.`,
        offerKeepUpToDate: true,
      };
  }
};

export interface DeleteToast {
  readonly kind: 'warning' | 'error';
  readonly title: string;
  readonly description: string | null;
  readonly forceBranch: string | null;
}

const FAILURES: Record<Exclude<WorktreeDeleteOutcome, { kind: 'deleted' }>['reason'], string> = {
  changes: 'It has changed files. Use Force Delete to delete it anyway.',
  locked:
    'This workspace is locked by Git. Run git worktree unlock <worktree-path> from its repository, then retry deletion.',
  archiveFailed: 'The archive script failed. Use Force Delete to delete it anyway.',
  other: 'Git could not remove it.',
};

export const deleteFailureText = (outcome: Extract<WorktreeDeleteOutcome, { kind: 'failed' }>): string =>
  FAILURES[outcome.reason];

export const deleteToast = (outcome: WorktreeDeleteOutcome): DeleteToast | null => {
  if (outcome.kind === 'failed') {
    return {
      kind: 'error',
      title: `Failed to delete workspace ${outcome.name}`,
      description: deleteFailureText(outcome),
      forceBranch: null,
    };
  }
  if (outcome.branch === 'kept' && outcome.branchName !== null) {
    return {
      kind: 'warning',
      title: 'Workspace deleted, branch kept',
      description: `Git could not safely delete branch "${outcome.branchName}" after deleting workspace "${outcome.name}", so mipa kept it to avoid losing local commits.`,
      forceBranch: outcome.branchName,
    };
  }
  return null;
};

export const forgottenToast = (names: readonly string[]): { title: string; description: string } =>
  names.length === 1
    ? {
        title: `Workspace ${names[0]} removed`,
        description: 'Its folder no longer exists, so mipa removed it from the sidebar.',
      }
    : {
        title: `${names.length} workspaces removed`,
        description: `Their folders no longer exist, so mipa removed them from the sidebar: ${names.join(', ')}.`,
      };
