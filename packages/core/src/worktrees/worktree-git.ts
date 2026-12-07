import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { MAX_LOCAL_ONLY_PATHS, type MainNotUpdatedReason, type WorktreeLoss } from '@mipa/protocol';
import { type GitOutput, nulSeparated, runGit } from '../git-command';
import { defaultBaseRef } from '../git-compare';
import { networkOptions } from '../git-remote';
import { usableUsername } from './names';

const WRITE = { readOnly: false } as const;

export interface WorktreeEntry {
  readonly path: string;
  readonly branch: string | null;
  readonly main: boolean;
}

export class WorktreeGitError extends Error {
  override readonly name = 'WorktreeGitError';
}

const failure = (message: string, output: GitOutput<string>): WorktreeGitError =>
  new WorktreeGitError(`${message}${output.stderr.trim() === '' ? '' : `\n${output.stderr.trim()}`}`);

export const listWorktrees = async (root: string): Promise<WorktreeEntry[]> => {
  const listed = await runGit(root, ['worktree', 'list', '--porcelain', '-z']);
  if (listed.code !== 0) {
    throw failure("mipa couldn't list this repository's worktrees.", listed);
  }
  const entries: WorktreeEntry[] = [];
  let current: { path: string; branch: string | null; bare: boolean } | null = null;
  const flush = (): void => {
    if (current !== null && !current.bare) {
      entries.push({ path: current.path, branch: current.branch, main: entries.length === 0 });
    }
    current = null;
  };
  for (const field of listed.stdout.split('\0')) {
    if (field === '') {
      flush();
    } else if (field.startsWith('worktree ')) {
      flush();
      current = { path: field.slice('worktree '.length), branch: null, bare: false };
    } else if (current !== null && field.startsWith('branch refs/heads/')) {
      current.branch = field.slice('branch refs/heads/'.length);
    } else if (current !== null && field === 'bare') {
      current.bare = true;
    }
  }
  flush();
  return entries;
};

export const mainWorktreePath = async (root: string): Promise<string> => {
  const common = await runGit(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common.code !== 0) {
    throw failure('This project is not in a git repository.', common);
  }
  const directory = common.stdout.trim();
  return path.basename(directory) === '.git' ? path.dirname(directory) : directory;
};

export const commonDirectory = async (root: string): Promise<string | null> => {
  const common = await runGit(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return common.code === 0 ? common.stdout.trim() : null;
};

export const projectPrefix = async (root: string): Promise<string> => {
  const prefix = await runGit(root, ['rev-parse', '--show-prefix']);
  if (prefix.code !== 0) {
    throw failure('This project is not in a git repository.', prefix);
  }
  return prefix.stdout.trim();
};

const configValue = async (root: string, key: string): Promise<string | null> => {
  const value = await runGit(root, ['config', '--get', key]);
  return value.code === 0 ? value.stdout.trim() || null : null;
};

export const gitUsername = async (root: string): Promise<string | null> => {
  for (const key of ['github.user', 'user.username']) {
    const value = usableUsername(await configValue(root, key));
    if (value !== null) {
      return value;
    }
  }
  return usableUsername(await configValue(root, 'user.name'));
};

const refExists = async (root: string, ref: string): Promise<boolean> =>
  (await runGit(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).code === 0;

const remotes = async (root: string): Promise<string[]> =>
  (await runGit(root, ['remote'])).stdout.split('\n').filter((name) => name !== '');

export interface RemoteRef {
  readonly remote: string;
  readonly branch: string;
}

export const remoteRefOf = async (root: string, ref: string): Promise<RemoteRef | null> => {
  if (!ref.startsWith('refs/remotes/')) {
    return null;
  }
  const rest = ref.slice('refs/remotes/'.length);
  const remote = (await remotes(root))
    .filter((name) => rest.startsWith(`${name}/`))
    .sort((left, right) => right.length - left.length)[0];
  return remote === undefined ? null : { remote, branch: rest.slice(remote.length + 1) };
};

export const qualifyBase = async (root: string, base: string): Promise<string | null> => {
  if (base.startsWith('refs/')) {
    return (await refExists(root, base)) ? base : null;
  }
  const candidates = base.includes('/') ? [`refs/remotes/${base}`, `refs/heads/${base}`] : [`refs/heads/${base}`];
  for (const candidate of candidates) {
    if (await refExists(root, candidate)) {
      return candidate;
    }
  }
  return base.includes('/') && (await remoteRefOf(root, `refs/remotes/${base}`)) !== null
    ? `refs/remotes/${base}`
    : null;
};

export const shortRef = (ref: string): string => ref.replace(/^refs\/(?:remotes|heads|tags)\//, '');

export const repositoryDefaultBase = async (root: string): Promise<string | null> => (await defaultBaseRef(root)).ref;

export const chooseBase = async (
  root: string,
  explicit: string | null,
  projectDefault: string | null,
): Promise<string | null> => {
  if (explicit !== null) {
    return explicit;
  }
  const repositoryDefault = await repositoryDefaultBase(root);
  if (projectDefault !== null && (await qualifyBase(root, projectDefault)) !== null) {
    return projectDefault;
  }
  return repositoryDefault;
};

export type RefreshedBase =
  | { readonly kind: 'ready'; readonly ref: string }
  | { readonly kind: 'localFallback'; readonly ref: string; readonly remoteRef: string };

export const refreshBase = async (root: string, ref: string): Promise<RefreshedBase> => {
  const tracking = await remoteRefOf(root, ref);
  if (tracking === null) {
    if (!(await refExists(root, ref))) {
      throw new WorktreeGitError(`Base ref "${shortRef(ref)}" was not found after fetching.`);
    }
    return { kind: 'ready', ref };
  }
  const fetched = await runGit(
    root,
    [
      '-c',
      'maintenance.auto=false',
      '-c',
      'maintenance.commit-graph.auto=0',
      '-c',
      'gc.auto=0',
      'fetch',
      '--no-tags',
      tracking.remote,
      `+refs/heads/${tracking.branch}:refs/remotes/${tracking.remote}/${tracking.branch}`,
    ],
    await networkOptions(root),
  );
  if (await refExists(root, ref)) {
    return { kind: 'ready', ref };
  }
  const local = `refs/heads/${tracking.branch}`;
  if (await refExists(root, local)) {
    return { kind: 'localFallback', ref: local, remoteRef: ref };
  }
  if (fetched.code !== 0) {
    throw failure(
      `Could not refresh base ref "${shortRef(ref)}" from "${tracking.remote}". Check your network and try again.`,
      fetched,
    );
  }
  throw new WorktreeGitError(`Base ref "${shortRef(ref)}" was not found after fetching.`);
};

export const localBranchExists = (root: string, branch: string): Promise<boolean> =>
  refExists(root, `refs/heads/${branch}`);

export const remoteBranchExists = async (root: string, branch: string): Promise<boolean> => {
  for (const remote of await remotes(root)) {
    if (await refExists(root, `refs/remotes/${remote}/${branch}`)) {
      return true;
    }
  }
  return false;
};

export const isValidRefName = async (root: string, branch: string): Promise<boolean> =>
  !branch.startsWith('-') && (await runGit(root, ['check-ref-format', '--branch', branch])).code === 0;

export const pathExists = async (target: string): Promise<boolean> => {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
};

export const addNewBranchWorktree = async (
  root: string,
  worktreePath: string,
  branch: string,
  baseRef: string,
): Promise<void> => {
  const workers = (await configValue(root, 'checkout.workers')) === null ? ['-c', 'checkout.workers=4'] : [];
  const added = await runGit(
    root,
    [...workers, 'worktree', 'add', '--no-track', '-b', branch, '--', worktreePath, baseRef],
    WRITE,
  );
  if (added.code !== 0) {
    throw failure(`mipa couldn't create the worktree for "${branch}".`, added);
  }
  const base = await runGit(
    worktreePath,
    ['config', '--local', '--replace-all', `branch.${branch}.base`, baseRef],
    WRITE,
  );
  if (base.code !== 0) {
    await runGit(worktreePath, ['config', '--local', '--unset-all', `branch.${branch}.base`], WRITE);
  }
  if ((await configValue(worktreePath, 'push.autoSetupRemote')) === null) {
    await runGit(worktreePath, ['config', '--local', 'push.autoSetupRemote', 'true'], WRITE);
  }
};

export const addExistingBranchWorktree = async (root: string, worktreePath: string, branch: string): Promise<void> => {
  const added = await runGit(root, ['worktree', 'add', '--', worktreePath, branch], WRITE);
  if (added.code !== 0) {
    throw failure(`mipa couldn't create the worktree for "${branch}".`, added);
  }
};

const isClean = async (worktreePath: string): Promise<boolean> => {
  const status = await runGit(worktreePath, ['status', '--porcelain', '--untracked-files=no']);
  return status.code === 0 && status.stdout.trim() === '';
};

const aheadBehind = async (root: string, left: string, right: string): Promise<{ ahead: number; behind: number }> => {
  const counted = await runGit(root, ['rev-list', '--left-right', '--count', `${left}...${right}`]);
  const [ahead = 0, behind = 0] = counted.stdout.trim().split(/\s+/).map(Number);
  return { ahead, behind };
};

export type LocalBaseUpdate =
  | { readonly kind: 'none' }
  | { readonly kind: 'behind'; readonly branch: string; readonly behind: number }
  | { readonly kind: 'updated'; readonly branch: string }
  | { readonly kind: 'skipped'; readonly branch: string; readonly reason: MainNotUpdatedReason };

export const localBaseState = async (root: string, remoteRef: string): Promise<LocalBaseUpdate> => {
  const tracking = await remoteRefOf(root, remoteRef);
  if (tracking === null || !(await localBranchExists(root, tracking.branch))) {
    return { kind: 'none' };
  }
  const { behind } = await aheadBehind(root, `refs/heads/${tracking.branch}`, remoteRef);
  return behind > 0 ? { kind: 'behind', branch: tracking.branch, behind } : { kind: 'none' };
};

export const fastForwardLocalBase = async (root: string, remoteRef: string): Promise<LocalBaseUpdate> => {
  const tracking = await remoteRefOf(root, remoteRef);
  if (tracking === null || !(await localBranchExists(root, tracking.branch))) {
    return { kind: 'none' };
  }
  const branch = tracking.branch;
  const local = `refs/heads/${branch}`;
  if ((await runGit(root, ['rev-parse', '--is-shallow-repository'])).stdout.trim() === 'true') {
    return { kind: 'skipped', branch, reason: 'shallow' };
  }
  const { ahead, behind } = await aheadBehind(root, local, remoteRef);
  if (behind === 0) {
    return { kind: 'none' };
  }
  if (ahead > 0) {
    return { kind: 'skipped', branch, reason: 'localCommits' };
  }
  const [oldOid, newOid] = await Promise.all([
    runGit(root, ['rev-parse', '--verify', local]).then((output) => output.stdout.trim()),
    runGit(root, ['rev-parse', '--verify', `${remoteRef}^{commit}`]).then((output) => output.stdout.trim()),
  ]);
  const checkout = (await listWorktrees(root)).find((entry) => entry.branch === branch);
  if (checkout === undefined) {
    const updated = await runGit(
      root,
      ['update-ref', '-m', `mipa: fast-forward to ${remoteRef}`, local, newOid, oldOid],
      WRITE,
    );
    return updated.code === 0 ? { kind: 'updated', branch } : { kind: 'skipped', branch, reason: 'failed' };
  }
  if (!(await isClean(checkout.path))) {
    return { kind: 'skipped', branch, reason: 'uncommittedChanges' };
  }
  const merged = await runGit(
    checkout.path,
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'gc.auto=0',
      '-c',
      'maintenance.auto=false',
      '-c',
      'merge.autoStash=false',
      '-c',
      `branch.${branch}.mergeOptions=`,
      'merge',
      '--ff-only',
      '--no-verify-signatures',
      '--no-overwrite-ignore',
      '--no-stat',
      '-q',
      newOid,
    ],
    WRITE,
  );
  return merged.code === 0 ? { kind: 'updated', branch } : { kind: 'skipped', branch, reason: 'failed' };
};

export const removeWorktree = async (
  root: string,
  worktreePath: string,
  force: boolean,
): Promise<GitOutput<string>> => {
  if (!(await pathExists(worktreePath))) {
    return await runGit(root, ['worktree', 'prune'], WRITE);
  }
  const removed = await runGit(root, ['worktree', 'remove', ...(force ? ['--force'] : []), '--', worktreePath], WRITE);
  if (removed.code === 0 && (await pathExists(worktreePath))) {
    await rm(worktreePath, { recursive: true, force: true });
  }
  return removed;
};

export const deleteFailureOf = (stderr: string): 'changes' | 'locked' | 'other' =>
  /locked working tree|is locked/i.test(stderr)
    ? 'locked'
    : /contains modified or untracked files|use --force|is dirty/i.test(stderr)
      ? 'changes'
      : 'other';

const isMergedInto = async (root: string, branch: string, target: string): Promise<boolean> => {
  const local = `refs/heads/${branch}`;
  if ((await runGit(root, ['merge-base', '--is-ancestor', local, target])).code === 0) {
    return true;
  }
  const cherry = await runGit(root, ['cherry', target, local]);
  const lines = cherry.stdout.split('\n').filter((line) => line !== '');
  if (cherry.code === 0 && lines.length > 0 && lines.every((line) => line.startsWith('-'))) {
    return true;
  }
  const [merged, targetTree] = await Promise.all([
    runGit(root, ['merge-tree', '--write-tree', target, local]),
    runGit(root, ['rev-parse', '--verify', `${target}^{tree}`]),
  ]);
  return merged.code === 0 && targetTree.code === 0 && merged.stdout.split('\n')[0] === targetTree.stdout.trim();
};

export const isBranchMerged = async (root: string, branch: string): Promise<boolean> => {
  const targets = [await configValue(root, `branch.${branch}.base`), 'refs/remotes/origin/HEAD', 'HEAD'];
  for (const target of targets) {
    if (target !== null && (await refExists(root, target)) && (await isMergedInto(root, branch, target))) {
      return true;
    }
  }
  return false;
};

export const deleteBranch = async (root: string, branch: string): Promise<'deleted' | 'kept'> => {
  if (!(await localBranchExists(root, branch))) {
    return 'deleted';
  }
  if ((await runGit(root, ['branch', '-d', '--', branch], WRITE)).code === 0) {
    return 'deleted';
  }
  if (!(await isBranchMerged(root, branch))) {
    return 'kept';
  }
  const oid = (await runGit(root, ['rev-parse', '--verify', `refs/heads/${branch}`])).stdout.trim();
  const removed = await runGit(root, ['update-ref', '-d', `refs/heads/${branch}`, oid], WRITE);
  if (removed.code !== 0) {
    return 'kept';
  }
  await runGit(root, ['config', '--remove-section', `branch.${branch}`], WRITE);
  return 'deleted';
};

export const forceDeleteBranch = async (root: string, branch: string): Promise<void> => {
  const deleted = await runGit(root, ['branch', '-D', '--', branch], WRITE);
  if (deleted.code !== 0) {
    throw failure(`mipa couldn't delete branch "${branch}".`, deleted);
  }
};

export const worktreeLoss = async (worktreePath: string): Promise<WorktreeLoss> => {
  const status = await runGit(worktreePath, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=normal',
    '--ignored=traditional',
  ]);
  if (status.code !== 0) {
    return { changes: 0, localOnly: [], localOnlyCount: 0, conflict: false };
  }
  let changes = 0;
  let conflict = false;
  const localOnly: string[] = [];
  const records = nulSeparated(status.stdout);
  for (let index = 0; index < records.length; index++) {
    const record = records[index] ?? '';
    const code = record.slice(0, 2);
    const file = record.slice(3);
    if (code === '??' || code === '!!') {
      localOnly.push(file);
      continue;
    }
    if (/^(?:DD|AU|UD|UA|DU|AA|UU)$/.test(code)) {
      conflict = true;
    }
    changes++;
    if (code.startsWith('R') || code.startsWith('C')) {
      index++;
    }
  }
  return {
    changes,
    localOnly: localOnly.slice(0, MAX_LOCAL_ONLY_PATHS),
    localOnlyCount: localOnly.length,
    conflict,
  };
};

export const commitsBeyond = async (worktreePath: string, base: string): Promise<number | null> => {
  const counted = await runGit(worktreePath, ['rev-list', '--count', `${base}..HEAD`]);
  return counted.code === 0 ? Number(counted.stdout.trim()) : null;
};

export const commitsSinceCreation = async (worktreePath: string, branch: string): Promise<number | null> => {
  const reflog = await runGit(worktreePath, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`, '--']);
  const start = reflog.code === 0 ? reflog.stdout.trim().split('\n').at(-1) : undefined;
  if (start === undefined || start === '') {
    return null;
  }
  return commitsBeyond(worktreePath, start);
};

export const unpushedCommits = async (worktreePath: string): Promise<number | null> => {
  if ((await remotes(worktreePath)).length === 0) {
    return null;
  }
  const counted = await runGit(worktreePath, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
  return counted.code === 0 ? Number(counted.stdout.trim()) : null;
};

export const currentBranchOf = async (worktreePath: string): Promise<string | null> => {
  const result = await runGit(worktreePath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return result.code === 0 ? result.stdout.trim() || null : null;
};

export const gitPath = async (worktreePath: string, relative: string): Promise<string> => {
  const resolved = await runGit(worktreePath, ['rev-parse', '--path-format=absolute', '--git-path', relative]);
  if (resolved.code !== 0) {
    throw failure("mipa couldn't locate this worktree's git directory.", resolved);
  }
  return resolved.stdout.trim();
};
