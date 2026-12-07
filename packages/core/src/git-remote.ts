import type { GitUpstream, RemoteAction, RemoteFailureReason, RemoteOutcome } from '@mipa/protocol';
import { type GitOutput, type GitRunOptions, runGit } from './git-command';

interface UpstreamRef {
  readonly ref: string;
  readonly name: string;
  readonly configured: boolean;
  readonly remote: string;
  readonly branch: string;
}

const DEFAULT_REMOTE = 'origin';

const DIVERGENT = /Need to specify how to reconcile divergent branches/i;

const FAILURES: readonly (readonly [RemoteFailureReason, RegExp])[] = [
  ['unmerged', /you have unmerged files|unmerged files/i],
  ['conflicts', /^CONFLICT \(|Automatic merge failed/m],
  ['divergent', DIVERGENT],
  ['localChanges', /Your local changes to the following files would be overwritten/i],
  ['untrackedFiles', /untracked working tree files would be overwritten/i],
  ['staleLease', /stale info/i],
  ['rejected', /non-fast-forward|fetch first|Updates were rejected/i],
  ['authentication', /could not read Username|could not read Password|Authentication failed|unable to get password/i],
  ['network', /Could not resolve host|Network is unreachable/i],
  ['noUpstream', /no tracking information|has no upstream branch/i],
];

const withoutCredentials = (line: string): string => line.replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, '$1');

const detailOf = (output: string): string | null => {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const telling = lines.filter((line) => /^(fatal|error|remote):/i.test(line)).at(-1);
  const chosen = telling ?? lines.at(-1);
  return chosen === undefined ? null : withoutCredentials(chosen);
};

export const classifyRemoteFailure = (output: string): { reason: RemoteFailureReason; detail: string | null } => ({
  reason: FAILURES.find(([, pattern]) => pattern.test(output))?.[0] ?? 'other',
  detail: detailOf(output),
});

const configValue = async (root: string, key: string): Promise<string | null> => {
  const result = await runGit(root, ['config', '--get', key]);
  const value = result.stdout.trim();
  return result.code === 0 && value !== '' ? value : null;
};

const refExists = async (root: string, ref: string): Promise<boolean> =>
  (await runGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).code === 0;

const resolveUpstream = async (root: string, branch: string): Promise<UpstreamRef | null> => {
  const listed = await runGit(root, [
    'for-each-ref',
    '--format=%(upstream)%00%(upstream:short)%00%(upstream:remotename)',
    `refs/heads/${branch}`,
  ]);
  const [ref = '', name = '', remote = ''] = listed.stdout.trim().split('\0');
  if (listed.code === 0 && ref !== '' && (await refExists(root, ref))) {
    return { ref, name, configured: true, remote, branch: ref.replace(/^refs\/remotes\/[^/]+\//, '') };
  }
  const inferred = `refs/remotes/${DEFAULT_REMOTE}/${branch}`;
  return (await refExists(root, inferred))
    ? { ref: inferred, name: `${DEFAULT_REMOTE}/${branch}`, configured: false, remote: DEFAULT_REMOTE, branch }
    : null;
};

const olderCopiesOnly = async (root: string, ref: string): Promise<boolean> => {
  const result = await runGit(root, [
    'log',
    '--no-show-signature',
    '--no-color',
    '--format=%m',
    '--topo-order',
    '--cherry-mark',
    '--right-only',
    `HEAD...${ref}`,
    '--',
  ]);
  const marks = result.stdout.split('\n').filter((line) => line !== '');
  return result.code === 0 && marks.length > 0 && marks.every((mark) => mark === '=');
};

export const upstreamStatus = async (root: string, branch: string | null): Promise<GitUpstream | null> => {
  if (branch === null) {
    return null;
  }
  const upstream = await resolveUpstream(root, branch);
  if (upstream === null) {
    return null;
  }
  const counted = await runGit(root, ['rev-list', '--left-right', '--count', `HEAD...${upstream.ref}`]);
  if (counted.code !== 0) {
    return null;
  }
  const [ahead = 0, behind = 0] = counted.stdout.trim().split(/\s+/).map(Number);
  const olderCopies = ahead > 0 && behind > 0 && (await olderCopiesOnly(root, upstream.ref));
  const revision = (await runGit(root, ['rev-parse', '--verify', '--quiet', `${upstream.ref}^{commit}`])).stdout.trim();
  return { name: upstream.name, revision, ahead, behind, olderCopies };
};

export const networkOptions = async (root: string): Promise<GitRunOptions> => {
  const custom =
    process.env.GIT_SSH_COMMAND !== undefined ||
    process.env.GIT_SSH !== undefined ||
    (await configValue(root, 'core.sshCommand')) !== null;
  return { readOnly: false, skipEditor: true, batchSsh: !custom };
};

const currentBranch = async (root: string): Promise<string | null> => {
  const result = await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = result.stdout.trim();
  return result.code === 0 && branch !== '' ? branch : null;
};

const pushTarget = async (root: string, branch: string): Promise<string[]> => {
  const [pushRemote, pushDefault, trackingRemote, merge, listed] = await Promise.all([
    configValue(root, `branch.${branch}.pushRemote`),
    configValue(root, 'remote.pushDefault'),
    configValue(root, `branch.${branch}.remote`),
    configValue(root, `branch.${branch}.merge`),
    runGit(root, ['remote']),
  ]);
  const remotes = new Set(listed.stdout.split('\n').filter((name) => name !== ''));
  const remote = pushRemote ?? pushDefault ?? trackingRemote;
  if (remote === null || !remotes.has(remote)) {
    return [DEFAULT_REMOTE, 'HEAD'];
  }
  if (merge === null) {
    return [remote, 'HEAD'];
  }
  const target = merge.startsWith('refs/heads/') ? merge.slice('refs/heads/'.length) : null;
  if (target !== null && (target === branch || remote === trackingRemote)) {
    return [remote, `HEAD:${target}`];
  }
  return [DEFAULT_REMOTE, 'HEAD'];
};

const outcomeOf = (result: GitOutput<string>, pushStage = false): RemoteOutcome =>
  result.code === 0
    ? { kind: 'done' }
    : { kind: 'failed', ...classifyRemoteFailure(`${result.stderr}\n${result.stdout}`), pushStage };

const NOT_ON_BRANCH: RemoteOutcome = {
  kind: 'failed',
  reason: 'other',
  detail: 'Check out a branch first.',
  pushStage: false,
};

const NO_UPSTREAM: RemoteOutcome = { kind: 'failed', reason: 'noUpstream', detail: null, pushStage: false };

const push = async (root: string, branch: string, force: boolean, pushStage = false): Promise<RemoteOutcome> => {
  const target = await pushTarget(root, branch);
  const args = ['push', ...(force ? ['--force-with-lease'] : []), '--set-upstream', ...target];
  return outcomeOf(await runGit(root, args, await networkOptions(root)), pushStage);
};

const pull = async (root: string, branch: string, fastForwardOnly: boolean): Promise<RemoteOutcome> => {
  const upstream = await resolveUpstream(root, branch);
  if (upstream === null) {
    return NO_UPSTREAM;
  }
  const source = upstream.configured ? [] : [upstream.remote, upstream.branch];
  const options = await networkOptions(root);
  const result = await runGit(root, ['pull', ...(fastForwardOnly ? ['--ff-only'] : []), ...source], options);
  if (result.code !== 0 && !fastForwardOnly && DIVERGENT.test(result.stderr)) {
    return outcomeOf(await runGit(root, ['pull', '--no-rebase', ...source], options));
  }
  return outcomeOf(result);
};

const fetch = async (root: string): Promise<RemoteOutcome> =>
  outcomeOf(await runGit(root, ['fetch', '--prune'], await networkOptions(root)));

const sync = async (root: string, branch: string): Promise<RemoteOutcome> => {
  const fetched = await fetch(root);
  if (fetched.kind === 'failed') {
    return fetched;
  }
  const before = await upstreamStatus(root, branch);
  if (before === null) {
    return NO_UPSTREAM;
  }
  if (before.olderCopies) {
    return await push(root, branch, true, true);
  }
  if (before.behind > 0) {
    const pulled = await pull(root, branch, false);
    if (pulled.kind === 'failed') {
      return pulled;
    }
  }
  const after = await upstreamStatus(root, branch);
  return after !== null && after.ahead > 0 ? await push(root, branch, false, true) : { kind: 'done' };
};

export const runRemoteAction = async (root: string, action: RemoteAction): Promise<RemoteOutcome> => {
  if (action === 'fetch') {
    return await fetch(root);
  }
  const branch = await currentBranch(root);
  if (branch === null) {
    return NOT_ON_BRANCH;
  }
  switch (action) {
    case 'push':
    case 'publish':
      return await push(root, branch, false);
    case 'forcePush':
      return await push(root, branch, true);
    case 'pull':
      return await pull(root, branch, false);
    case 'fastForward':
      return await pull(root, branch, true);
    case 'sync':
      return await sync(root, branch);
  }
};
