import type { GitStatus, GitUpstream, RebaseOntoBaseOutcome, RemoteAction, RemoteOutcome } from '@mipa/protocol';
import type { IconName } from '../components/AppIcon.vue';
import { shortRef } from './branch-compare';

export type CommitActionKind = 'commit' | 'stageAll' | 'commitPush' | 'commitSync' | 'rebase' | RemoteAction;

export type StatusTone = 'active' | 'warning';

export interface PrimaryAction {
  readonly kind: CommitActionKind;
  readonly label: string;
  readonly title: string;
  readonly disabled: boolean;
  readonly icon: IconName | null;
  readonly spinning: boolean;
}

export interface MenuAction {
  readonly kind: CommitActionKind;
  readonly label: string;
  readonly title: string;
  readonly status: string | null;
  readonly tone: StatusTone | null;
  readonly disabled: boolean;
}

export type MenuEntry = MenuAction | 'separator';

export interface RebaseInput {
  readonly base: string | null;
  readonly behind: number | null;
  readonly autoStash: boolean;
}

export interface CommitActionInput {
  readonly status: GitStatus;
  readonly hasMessage: boolean;
  readonly committing: boolean;
  readonly running: CommitActionKind | null;
  readonly rebase: RebaseInput;
  readonly suppressPull: boolean;
}

export const NO_REBASE_INPUT: RebaseInput = { base: null, behind: null, autoStash: false };

interface Candidate extends MenuAction {
  readonly idle: boolean;
}

export const ACTION_LABELS: Record<CommitActionKind, string> = {
  commit: 'Commit',
  stageAll: 'Stage All',
  commitPush: 'Commit & Push',
  commitSync: 'Commit & Sync',
  rebase: 'Rebase',
  push: 'Push',
  forcePush: 'Force Push',
  publish: 'Publish Branch',
  pull: 'Pull',
  fastForward: 'Fast-forward',
  fetch: 'Fetch',
  sync: 'Sync',
};

const ICONS: Partial<Record<CommitActionKind, IconName>> = {
  commit: 'tick',
  stageAll: 'plus',
  push: 'arrowUp',
  forcePush: 'arrowUp',
  sync: 'arrowDownUp',
  publish: 'cloudUpload',
};

const commits = (count: number): string => (count === 1 ? '1 commit' : `${count} commits`);

const localCommits = (count: number): string => (count === 1 ? '1 local commit' : `${count} local commits`);

const olderCopies = (upstream: GitUpstream | null): boolean => upstream?.olderCopies === true;

const commitBlocker = (input: CommitActionInput): string | null => {
  if (input.status.conflicts.length > 0) {
    return 'Resolve conflicts before committing';
  }
  if (input.status.staged.length === 0) {
    return 'Stage at least one file to commit';
  }
  return input.hasMessage ? null : 'Enter a commit message to commit';
};

const REMOTE_KINDS: ReadonlySet<CommitActionKind> = new Set(['publish', 'push', 'pull', 'sync', 'forcePush']);

export const ELSEWHERE_LABEL = 'Git operation running elsewhere';
export const ELSEWHERE_TITLE =
  "Another workspace is running a Git operation, such as push, pull, or force push. Wait for it to finish before using this action, so the two operations don't overlap.";

const primary = (
  kind: CommitActionKind,
  title: string,
  disabled = false,
  label = ACTION_LABELS[kind],
): PrimaryAction => ({ kind, label, title, disabled, icon: ICONS[kind] ?? null, spinning: false });

const forcePushTitle = (upstream: GitUpstream): string =>
  upstream.ahead > 0
    ? `Remote only has older copies of local commits. Force push ${upstream.ahead} branch ${upstream.ahead === 1 ? 'commit' : 'commits'} with lease to update ${upstream.name}.`
    : `Remote only has older copies of local commits. Force push this branch with lease to update ${upstream.name}.`;

const remotePrimary = (status: GitStatus, suppressPull: boolean): PrimaryAction => {
  const upstream = status.upstream;
  if (upstream === null) {
    return status.branch === null
      ? primary('commit', 'Check out a branch before publishing commits.', true)
      : primary('publish', 'Publish this branch to origin');
  }
  if (upstream.ahead > 0 && upstream.behind > 0 && upstream.olderCopies) {
    return primary('forcePush', forcePushTitle(upstream));
  }
  if (suppressPull) {
    return primary('commit', 'Nothing to commit', true);
  }
  if (upstream.ahead > 0 && upstream.behind > 0) {
    return primary('sync', `Pull ${upstream.behind}, push ${upstream.ahead}`);
  }
  if (upstream.behind > 0) {
    return primary('pull', `Pull ${commits(upstream.behind)}`);
  }
  if (upstream.ahead > 0) {
    return primary('push', `Push ${commits(upstream.ahead)}`);
  }
  return primary('commit', 'Nothing to commit. Branch is up to date.', true);
};

const idlePrimary = (input: CommitActionInput): PrimaryAction => {
  const { status } = input;
  if (status.conflicts.length > 0) {
    return primary('commit', 'Resolve conflicts before committing', true);
  }
  if (status.staged.length > 0) {
    return input.hasMessage
      ? primary('commit', 'Commit staged changes')
      : primary('commit', 'Enter a commit message to commit', true);
  }
  if (status.changes.length > 0) {
    return primary('stageAll', 'Stage all changes');
  }
  return remotePrimary(status, input.suppressPull);
};

const RUNNING_AS: Partial<Record<CommitActionKind, CommitActionKind>> = {
  commitPush: 'commit',
  commitSync: 'commit',
  forcePush: 'push',
};

const sameKind = (left: CommitActionKind, right: CommitActionKind): boolean =>
  (RUNNING_AS[left] ?? left) === (RUNNING_AS[right] ?? right);

export const primaryAction = (input: CommitActionInput): PrimaryAction => {
  const idle = idlePrimary(input);
  if (input.committing) {
    return { ...primary('commit', 'Commit in progress…', true), spinning: true };
  }
  if (input.running !== null) {
    return {
      ...idle,
      title: `${ACTION_LABELS[input.running]} in progress…`,
      disabled: true,
      spinning: sameKind(idle.kind, input.running),
    };
  }
  if (input.status.remoteElsewhere && REMOTE_KINDS.has(idle.kind)) {
    return { ...idle, label: ELSEWHERE_LABEL, title: ELSEWHERE_TITLE, disabled: true, icon: null };
  }
  return idle;
};

const candidate = (
  kind: CommitActionKind,
  title: string,
  disabled: boolean,
  idle: boolean,
  status: string | null = null,
  tone: StatusTone | null = null,
): Candidate => ({ kind, label: ACTION_LABELS[kind], title, disabled, idle, status, tone });

const commitAndPush = (input: CommitActionInput, busy: boolean, blocker: string | null): Candidate => {
  const { branch, upstream } = input.status;
  const lease = olderCopies(upstream);
  const title =
    branch === null
      ? 'Check out a branch before pushing commits'
      : upstream === null
        ? 'Publish the branch first to push commits'
        : (blocker ??
          (lease
            ? 'Commit staged changes and force push with lease'
            : upstream.behind > 0
              ? 'Commit staged changes and try to push'
              : 'Commit staged changes and push'));
  return {
    ...candidate('commitPush', title, busy || branch === null || upstream === null || blocker !== null, false),
    label: lease ? 'Commit & Force Push' : ACTION_LABELS.commitPush,
  };
};

const commitAndSync = (input: CommitActionInput, busy: boolean, blocker: string | null): Candidate => {
  const { branch, upstream } = input.status;
  const lease = olderCopies(upstream);
  const title =
    branch === null
      ? 'Check out a branch before syncing commits'
      : upstream === null
        ? 'Publish the branch first to sync commits'
        : lease
          ? 'Use Commit & Force Push — remote only has older copies of local commits'
          : (blocker ?? 'Commit, then pull and push');
  return candidate(
    'commitSync',
    title,
    busy || branch === null || upstream === null || lease || blocker !== null,
    false,
  );
};

const tracksChanges = (status: GitStatus): boolean =>
  status.conflicts.length > 0 ||
  status.staged.length > 0 ||
  status.changes.some((change) => change.kind !== 'untracked');

const rebase = (input: CommitActionInput, busy: boolean): Candidate => {
  const { base, behind, autoStash } = input.rebase;
  const dirty = tracksChanges(input.status);
  const label = base === null ? 'Rebase from Base' : `Rebase onto ${shortRef(base)}`;
  const remoteBase = base !== null && shortRef(base).includes('/');
  const title = !remoteBase
    ? 'Choose a remote base branch to rebase from'
    : dirty && !autoStash
      ? 'Commit or stash changes first'
      : dirty
        ? 'Try rebasing; git may require committing or stashing local changes first'
        : `Rebase current branch with latest commits from ${shortRef(base)}`;
  return {
    ...candidate(
      'rebase',
      title,
      busy || !remoteBase || (dirty && !autoStash),
      behind === 0,
      behind !== null && behind > 0 ? `↓${behind}` : null,
      behind !== null && behind > 0 ? 'warning' : null,
    ),
    label,
  };
};

const SUPPRESSED_AFTER_REBASE = new Set<CommitActionKind>(['pull', 'sync', 'fastForward', 'push', 'commitSync']);

const push = (status: GitStatus, busy: boolean): Candidate => {
  const { branch, upstream } = status;
  if (branch === null) {
    return candidate('push', 'Check out a branch before pushing commits', true, false);
  }
  if (upstream === null) {
    return candidate('push', 'Push this branch and set an upstream if needed', busy, false);
  }
  if (upstream.ahead === 0) {
    return candidate('push', `Nothing to push to ${upstream.name}`, busy, true);
  }
  const title = upstream.olderCopies
    ? 'Try a regular push; git may require force push'
    : upstream.behind > 0
      ? 'Push local commits; git may require syncing first'
      : `Push ${commits(upstream.ahead)}`;
  return candidate('push', title, busy, false, `↑${upstream.ahead}`, 'active');
};

const forcePush = (status: GitStatus, busy: boolean): Candidate => {
  const { branch, upstream } = status;
  if (branch === null) {
    return candidate('forcePush', 'Check out a branch before force pushing commits', true, false);
  }
  if (upstream === null) {
    return candidate('forcePush', 'Force push this branch with lease and set an upstream if needed.', busy, false);
  }
  if (upstream.olderCopies) {
    return candidate('forcePush', forcePushTitle(upstream), busy, false, `↑${upstream.ahead}`, 'active');
  }
  if (upstream.behind > 0) {
    return candidate(
      'forcePush',
      `Force push ${localCommits(upstream.ahead)} with lease to update ${upstream.name} and replace remote-only commits.`,
      busy,
      false,
      `Replaces ↓${upstream.behind}`,
      'warning',
    );
  }
  if (upstream.ahead > 0) {
    return candidate(
      'forcePush',
      `Force push ${localCommits(upstream.ahead)} with lease to update ${upstream.name}.`,
      busy,
      false,
      `↑${upstream.ahead}`,
      'active',
    );
  }
  return candidate('forcePush', `Nothing to force push to ${upstream.name}`, busy, true);
};

const incoming = (kind: 'pull' | 'fastForward', status: GitStatus, busy: boolean): Candidate => {
  const { branch, upstream } = status;
  const verb = kind === 'pull' ? 'pull' : 'fast-forward';
  if (branch === null) {
    return candidate(
      kind,
      kind === 'pull' ? 'Check out a branch before pulling commits' : 'Check out a branch before fast-forwarding',
      true,
      false,
    );
  }
  if (upstream === null) {
    return candidate(kind, `Publish the branch first to ${verb}`, true, false);
  }
  if (upstream.olderCopies) {
    return candidate(kind, `Nothing new to ${verb} — remote only has older copies of local commits`, busy, true);
  }
  if (upstream.behind === 0) {
    return candidate(kind, `Nothing to ${verb}`, busy, true);
  }
  if (kind === 'fastForward' && upstream.ahead > 0) {
    return candidate(kind, 'Try a fast-forward pull; git may reject local commits', busy, false, 'May fail', 'warning');
  }
  const label = kind === 'pull' ? 'Pull' : 'Fast-forward';
  return candidate(kind, `${label} ${commits(upstream.behind)}`, busy, false, `↓${upstream.behind}`, 'active');
};

const sync = (status: GitStatus, busy: boolean): Candidate => {
  const { branch, upstream } = status;
  if (branch === null) {
    return candidate('sync', 'Check out a branch before syncing commits', true, false);
  }
  if (upstream === null) {
    return candidate('sync', 'Publish the branch first to sync commits', true, false);
  }
  if (upstream.olderCopies) {
    return candidate('sync', 'Use Force Push — remote only has older copies of local commits', true, false);
  }
  if (upstream.ahead === 0 && upstream.behind === 0) {
    return candidate('sync', 'Branch is up to date', busy, true);
  }
  return candidate(
    'sync',
    `Pull ${upstream.behind}, push ${upstream.ahead}`,
    busy,
    false,
    `↓${upstream.behind} ↑${upstream.ahead}`,
    'active',
  );
};

const publish = (status: GitStatus, busy: boolean): Candidate => {
  if (status.branch === null) {
    return { ...candidate('publish', 'Check out a branch before publishing commits', true, false), label: 'No Branch' };
  }
  return status.upstream === null
    ? candidate('publish', 'Publish this branch to origin', busy, false)
    : candidate('publish', 'Branch is already published', true, false);
};

const visible = ({ idle: _idle, ...action }: Candidate): MenuAction => action;

export const menuEntries = (input: CommitActionInput): MenuEntry[] => {
  const { status } = input;
  const busy = input.committing || input.running !== null;
  const shown = primaryAction(input).kind;
  const blocker = commitBlocker(input);
  const main = [
    candidate('commit', blocker ?? 'Commit staged changes', busy || blocker !== null, false),
    commitAndPush(input, busy, blocker),
    commitAndSync(input, busy, blocker),
    rebase(input, busy),
    push(status, busy),
    incoming('pull', status, busy),
    sync(status, busy),
    incoming('fastForward', status, busy),
    publish(status, busy),
  ]
    .filter((action) => !action.disabled && !action.idle && action.kind !== shown)
    .filter((action) => !input.suppressPull || !SUPPRESSED_AFTER_REBASE.has(action.kind))
    .map(visible);
  const force = forcePush(status, busy);
  const fallbacks = [
    ...(force.disabled || force.kind === shown ? [] : [visible(force)]),
    visible(candidate('fetch', 'Fetch from remote without merging', busy, false)),
  ];
  return main.length === 0 ? fallbacks : [...main, 'separator', ...fallbacks];
};

const withoutPeriod = (text: string): string => text.replace(/\.+$/, '');

export const remoteFailureText = (
  action: RemoteAction,
  outcome: Extract<RemoteOutcome, { kind: 'failed' }>,
): string => {
  const label = ACTION_LABELS[action];
  const detail = outcome.detail === null ? null : withoutPeriod(outcome.detail);
  switch (outcome.reason) {
    case 'unmerged':
      return `${label} blocked — resolve existing merge conflicts first.`;
    case 'conflicts':
      return `${label} stopped with merge conflicts. Resolve them in Source Control, then commit the merge.`;
    case 'localChanges':
      return `${label} blocked — commit or stash your local changes first.`;
    case 'untrackedFiles':
      return `${label} blocked — move, remove, or add untracked files first.`;
    case 'authentication':
      return `${label} failed. Authentication failed. Check your remote credentials.`;
    case 'network':
      return `${label} failed. Network error. Check your connection.`;
    case 'noUpstream':
      return 'Branch has no upstream. Publish the branch first.';
    case 'divergent':
      return 'Pull needs a Git pull policy for divergent branches. Configure one for this repository or host, then try again: git config pull.rebase false (merge), git config pull.rebase true (rebase), or git config pull.ff only (fast-forward only).';
    case 'staleLease':
      return 'Force push rejected — remote changed since last fetch. Fetch first, then try again.';
    case 'rejected':
      if (action === 'sync' && outcome.pushStage) {
        return 'Sync failed — remote moved while syncing. Try again.';
      }
      return action === 'forcePush'
        ? 'Force push rejected — remote changed since last fetch. Fetch first, then try again.'
        : 'Push rejected — remote has changes. Pull first, then try again.';
    case 'other':
      if (action === 'publish') {
        return 'Publish Branch failed. Check your remote access and try again.';
      }
      if (action === 'push') {
        return detail === null
          ? 'Push failed. Check your connection and try again.'
          : `Push failed. ${detail}. Check your remote access and try again.`;
      }
      if (action === 'pull') {
        return detail ?? 'Pull failed.';
      }
      return detail === null ? `${label} failed. Check your connection and try again.` : `${label} failed. ${detail}.`;
  }
};

export const rebaseFailureText = (outcome: Extract<RebaseOntoBaseOutcome, { kind: 'failed' }>): string => {
  switch (outcome.reason) {
    case 'notRemote':
      return 'Choose a remote base branch to rebase from.';
    case 'localChanges':
      return 'Rebase blocked — commit or stash your local changes first.';
    case 'untrackedFiles':
      return 'Rebase blocked — move, remove, or add untracked files first.';
    case 'unmerged':
      return 'Rebase blocked — resolve existing conflicts first.';
    case 'conflicts':
      return 'Rebase stopped with conflicts. Resolve them in Source Control, then continue the rebase.';
    case 'other':
      return outcome.detail === null ? 'Rebase failed.' : `Rebase failed. ${outcome.detail.replace(/\.+$/, '')}.`;
  }
};

export const AUTOSTASH_CONFLICT =
  "Rebased. Your uncommitted changes didn't reapply cleanly; they're saved in the stash.";
