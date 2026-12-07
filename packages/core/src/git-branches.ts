import { access } from 'node:fs/promises';
import path from 'node:path';
import {
  type BranchTarget,
  type GitOperationKind,
  type GitStatus,
  isValidBranchName,
  type LocalBranch,
  type RemoteBranch,
  type SwitchOutcome,
} from '@mipa/protocol';
import { CommandError } from './errors';
import { runGit } from './git-command';
import { listWorktrees } from './worktrees/worktree-git';

export interface SwitchContext {
  readonly root: string;
  readonly gitDirectory: string;
  readonly hasHead: boolean;
  readonly status: GitStatus;
}

const OPERATION_NAMES: Record<GitOperationKind, string> = {
  merge: 'merge',
  rebase: 'rebase',
  cherryPick: 'cherry-pick',
  revert: 'revert',
};

const INVALID_NAME = 'This branch name is invalid. Choose a different name.';
const SWITCH_FAILED = "mipa couldn't switch branches. Check this repository in a terminal, then try again.";
const GONE = 'This branch is no longer available. Refresh the branch list and choose another branch.';

const otherCheckouts = async (root: string): Promise<Map<string, string>> => {
  const [worktrees, top] = await Promise.all([
    listWorktrees(root).catch(() => []),
    runGit(root, ['rev-parse', '--show-toplevel']).then((output) => output.stdout.trim()),
  ]);
  return new Map(
    worktrees
      .filter((entry) => entry.branch !== null && entry.path !== top)
      .map((entry) => [entry.branch ?? '', entry.path] as const),
  );
};

export const listLocalBranches = async (root: string): Promise<LocalBranch[]> => {
  const checkouts = await otherCheckouts(root);
  const listed = await runGit(root, [
    'for-each-ref',
    '--sort=refname',
    '--sort=-committerdate',
    '--format=%(refname:strip=2)%00%(committerdate:unix)',
    'refs/heads',
  ]);
  if (listed.code !== 0) {
    throw new CommandError('conflict', "mipa couldn't list local branches. Try reopening the picker.");
  }
  return listed.stdout
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [name = '', committedAt = '0'] = line.split('\0');
      return { name, committedAt: Number(committedAt) * 1000, checkedOutIn: checkouts.get(name) ?? null };
    })
    .filter((branch) => branch.name !== '');
};

const remoteNames = async (root: string): Promise<string[]> => {
  const listed = await runGit(root, ['remote']);
  if (listed.code !== 0) {
    throw new CommandError(
      'conflict',
      "mipa couldn't read this repository's remotes. Check its remote settings in a terminal, then try again.",
    );
  }
  return listed.stdout.split('\n').filter((name) => name !== '');
};

const localNameOf = (name: string, remotes: readonly string[]): string | null => {
  const remote = remotes
    .filter((candidate) => name.startsWith(`${candidate}/`))
    .sort((left, right) => right.length - left.length)[0];
  const local = remote === undefined ? '' : name.slice(remote.length + 1);
  return isValidBranchName(local) ? local : null;
};

export const searchRemoteBranches = async (root: string, query: string, limit: number): Promise<RemoteBranch[]> => {
  const [listed, remotes] = await Promise.all([
    runGit(root, ['for-each-ref', '--sort=refname', '--format=%(refname)%00%(symref)', 'refs/remotes']),
    remoteNames(root),
  ]);
  if (listed.code !== 0) {
    throw new CommandError(
      'conflict',
      "mipa couldn't find remote branches. You can still switch local branches or create a branch.",
    );
  }
  const needle = query.trim().toLowerCase();
  const branches: RemoteBranch[] = [];
  for (const line of listed.stdout.split('\n')) {
    const [id = '', symref = ''] = line.split('\0');
    if (id === '' || symref !== '') {
      continue;
    }
    const name = id.slice('refs/remotes/'.length);
    const localName = localNameOf(name, remotes);
    if (localName !== null && name.toLowerCase().includes(needle)) {
      branches.push({ id, name, localName });
    }
    if (branches.length >= limit) {
      break;
    }
  }
  return branches;
};

const exists = async (file: string): Promise<boolean> =>
  await access(file).then(
    () => true,
    () => false,
  );

const changedPaths = (status: GitStatus): string[] => [
  ...new Set([
    ...status.conflicts.map((entry) => entry.path),
    ...status.staged.map((entry) => entry.path),
    ...status.changes.map((entry) => entry.path),
  ]),
];

const refuseSwitch = async (context: SwitchContext, target: BranchTarget): Promise<void> => {
  if (!context.hasHead) {
    throw new CommandError('conflict', 'Make a first commit on this branch before switching branches.');
  }
  if (context.status.operation !== null) {
    throw new CommandError(
      'conflict',
      `Finish or abort the ${OPERATION_NAMES[context.status.operation.kind]} in progress before switching branches.`,
    );
  }
  if (await exists(path.join(context.gitDirectory, 'index.lock'))) {
    throw new CommandError(
      'conflict',
      'Another git action is still running in this checkout. Try again when it finishes.',
    );
  }
  if (context.status.branch === null) {
    const unreachable = await runGit(context.root, [
      'rev-list',
      '-n1',
      'HEAD',
      '--not',
      '--branches',
      '--remotes',
      '--tags',
    ]);
    if (unreachable.code !== 0 || unreachable.stdout.trim() !== '') {
      throw new CommandError(
        'conflict',
        'This checkout is on a detached commit. Switch branches from a terminal so commits made here are not lost.',
      );
    }
  }
  const dirty = changedPaths(context.status);
  if (target.kind !== 'new' && dirty.length > 0) {
    throw new CommandError(
      'conflict',
      dirty.length === 1
        ? `Commit or discard 1 changed file (${dirty[0]}) before switching branches.`
        : `Commit or discard ${dirty.length} changed files before switching branches.`,
    );
  }
};

const localExists = async (root: string, name: string): Promise<boolean> =>
  (await runGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;

type Plan = { readonly kind: 'checkout'; readonly branch: string; readonly args: string[] } | SwitchOutcome;

const planRemote = async (root: string, ref: string): Promise<Plan> => {
  const [heads, remotes, found] = await Promise.all([
    runGit(root, ['for-each-ref', '--format=%(refname:strip=2)%00%(upstream)', 'refs/heads']),
    remoteNames(root),
    runGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]),
  ]);
  if (found.code !== 0) {
    throw new CommandError('not_found', GONE);
  }
  const tracking = heads.stdout
    .split('\n')
    .map((line) => line.split('\0'))
    .find(([, upstream]) => upstream === ref)?.[0];
  if (tracking !== undefined && tracking !== '') {
    return { kind: 'checkout', branch: tracking, args: ['checkout', tracking, '--'] };
  }
  const name = ref.slice('refs/remotes/'.length);
  if (!remotes.some((remote) => name.startsWith(`${remote}/`))) {
    throw new CommandError(
      'conflict',
      'This remote is no longer configured. Fetch from a configured remote, then try again.',
    );
  }
  const branch = localNameOf(name, remotes);
  if (branch === null) {
    throw new CommandError('invalid_params', INVALID_NAME);
  }
  if (await localExists(root, branch)) {
    return { kind: 'localExists', branch };
  }
  return { kind: 'checkout', branch, args: ['checkout', '--track', '-b', branch, ref, '--'] };
};

const planSwitch = async (root: string, target: BranchTarget): Promise<Plan> => {
  switch (target.kind) {
    case 'local':
      if (!isValidBranchName(target.name) || !(await localExists(root, target.name))) {
        throw new CommandError('not_found', GONE);
      }
      return { kind: 'checkout', branch: target.name, args: ['checkout', target.name, '--'] };
    case 'remote':
      return await planRemote(root, target.ref);
    case 'new': {
      const checked = await runGit(root, ['check-ref-format', '--branch', target.name]);
      if (!isValidBranchName(target.name) || checked.code !== 0) {
        throw new CommandError('invalid_params', INVALID_NAME);
      }
      if (await localExists(root, target.name)) {
        return { kind: 'localExists', branch: target.name };
      }
      return { kind: 'checkout', branch: target.name, args: ['checkout', '--no-track', '-b', target.name, '--'] };
    }
  }
};

const currentBranch = async (root: string): Promise<string | null> => {
  const result = await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return result.code === 0 ? result.stdout.trim() : null;
};

const lastLine = (text: string): string | null =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .at(-1) ?? null;

const failedCheckout = (stderr: string, branch: string): CommandError => {
  const elsewhere = /already (?:checked out|used by worktree) at '([^']+)'/.exec(stderr);
  if (elsewhere !== null) {
    return new CommandError(
      'conflict',
      `Checked out in ${elsewhere[1]}. Open that workspace or switch its branch in a terminal, then try again.`,
    );
  }
  if (/already exists/.test(stderr)) {
    return new CommandError(
      'conflict',
      `A local branch named ${branch} already exists. Switch to that branch instead.`,
    );
  }
  return new CommandError('conflict', SWITCH_FAILED);
};

const switchedWithWarning = (branch: string, stderr: string): SwitchOutcome => {
  const line = lastLine(stderr);
  const warning =
    line === null
      ? `Switched to ${branch}. A git hook or git step in this repository failed afterwards. The switch itself worked.`
      : /hook/i.test(stderr)
        ? `Switched to ${branch}. A git hook in this repository failed afterwards and said: ${line}. The switch itself worked.`
        : `Switched to ${branch}, but git reported: ${line}`;
  return { kind: 'switched', branch, warning };
};

export const switchBranch = async (context: SwitchContext, target: BranchTarget): Promise<SwitchOutcome> => {
  if (target.kind === 'local' && context.status.branch === target.name) {
    return { kind: 'switched', branch: target.name, warning: null };
  }
  await refuseSwitch(context, target);
  const plan = await planSwitch(context.root, target);
  if (plan.kind !== 'checkout') {
    return plan;
  }
  if (plan.branch === context.status.branch) {
    return { kind: 'switched', branch: plan.branch, warning: null };
  }
  const result = await runGit(context.root, plan.args, { readOnly: false });
  if (result.code === 0) {
    return { kind: 'switched', branch: plan.branch, warning: null };
  }
  if ((await currentBranch(context.root)) === plan.branch) {
    return switchedWithWarning(plan.branch, result.stderr);
  }
  throw failedCheckout(result.stderr, plan.branch);
};
