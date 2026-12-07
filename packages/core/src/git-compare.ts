import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type CommitHash, isValidBranchName, type LineCount, type LineTotals } from '@mipa/protocol';
import { codeKind } from './code-kind';
import { runGit } from './git-command';
import { isCommitHash } from './git-history';
import { classifyRemoteFailure, networkOptions } from './git-remote';
import { countLines, parseNumstat } from './git-status';

const DEFAULT_CANDIDATES = [
  'refs/remotes/origin/HEAD',
  'refs/remotes/origin/main',
  'refs/remotes/origin/master',
  'refs/heads/main',
  'refs/heads/master',
];

const shortRef = (ref: string): string => ref.replace(/^refs\/(?:remotes|heads|tags)\//, '');

export interface DefaultBase {
  readonly ref: string | null;
  readonly remoteCount: number;
  readonly autoStash: boolean;
}

export const defaultBaseRef = async (root: string): Promise<DefaultBase> => {
  const [listed, remotes, autoStash] = await Promise.all([
    runGit(root, ['for-each-ref', '--format=%(refname)%00%(symref)', ...DEFAULT_CANDIDATES]),
    runGit(root, ['remote']),
    rebaseAutoStash(root),
  ]);
  const remoteCount = remotes.stdout.split('\n').filter((name) => name !== '').length;
  const found = new Map(
    listed.stdout
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [ref = '', symref = ''] = line.split('\0');
        return [ref, symref] as const;
      }),
  );
  const head = found.get('refs/remotes/origin/HEAD');
  if (head !== undefined && head !== '') {
    return { ref: shortRef(head), remoteCount, autoStash };
  }
  const first = DEFAULT_CANDIDATES.slice(1).find((candidate) => found.has(candidate));
  return { ref: first === undefined ? null : shortRef(first), remoteCount, autoStash };
};

const verify = async (root: string, ref: string): Promise<CommitHash | null> => {
  const result = await runGit(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  const revision = result.stdout.trim();
  return result.code === 0 && isCommitHash(revision) ? revision : null;
};

const baseCandidates = (base: string): string[] => {
  if (base.startsWith('refs/')) {
    return [base];
  }
  return base.includes('/') ? [`refs/remotes/${base}`, `refs/heads/${base}`] : [`refs/heads/${base}`];
};

export const resolveBase = async (root: string, base: string): Promise<CommitHash | null> => {
  for (const candidate of baseCandidates(base)) {
    const revision = await verify(root, candidate);
    if (revision !== null) {
      return revision;
    }
  }
  return null;
};

export type CompareRange =
  | {
      readonly status: 'ready';
      readonly base: CommitHash;
      readonly head: CommitHash;
      readonly mergeBase: CommitHash;
      readonly ahead: number;
      readonly behind: number;
    }
  | { readonly status: 'unbornHead' | 'invalidBase' | 'noMergeBase' }
  | { readonly status: 'error'; readonly message: string };

export const compareRange = async (root: string, baseRef: string): Promise<CompareRange> => {
  const head = await verify(root, 'HEAD');
  if (head === null) {
    return { status: 'unbornHead' };
  }
  const base = await resolveBase(root, baseRef);
  if (base === null) {
    return { status: 'invalidBase' };
  }
  const merged = await runGit(root, ['merge-base', base, head]);
  const mergeBase = merged.stdout.trim();
  if (merged.code === 1 && mergeBase === '') {
    return { status: 'noMergeBase' };
  }
  if (merged.code !== 0 || !isCommitHash(mergeBase)) {
    return { status: 'error', message: merged.stderr.trim() || 'Failed to load branch compare' };
  }
  if (base === head && head === mergeBase) {
    return { status: 'ready', base, head, mergeBase, ahead: 0, behind: 0 };
  }
  const counted = await runGit(root, ['rev-list', '--left-right', '--count', `${base}...${head}`]);
  if (counted.code !== 0) {
    return { status: 'error', message: counted.stderr.trim() || 'Failed to load branch compare' };
  }
  const [behind = 0, ahead = 0] = counted.stdout.trim().split(/\s+/).map(Number);
  return { status: 'ready', base, head, mergeBase, ahead, behind };
};

const ZERO: LineCount = { additions: 0, deletions: 0 };

const add = (count: LineCount, additions: number, deletions: number): LineCount => ({
  additions: count.additions + additions,
  deletions: count.deletions + deletions,
});

export const totalsSince = async (root: string, mergeBase: CommitHash): Promise<LineTotals> => {
  const [tracked, untracked] = await Promise.all([
    runGit(root, [
      '-c',
      'diff.autoRefreshIndex=false',
      'diff',
      '-z',
      '--numstat',
      '-M',
      '--relative',
      mergeBase,
      '--',
      '.',
    ]),
    runGit(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', '.']),
  ]);
  const files = untracked.stdout.split('\0').filter((file) => file !== '');
  const added = await Promise.all(files.map(async (file) => [file, await countUntracked(root, file)] as const));
  const counts: (readonly [string, number, number])[] = [
    ...[...parseNumstat(tracked.stdout)].map(
      ([file, count]) => [file, count.additions ?? 0, count.deletions ?? 0] as const,
    ),
    ...added.map(([file, lines]) => [file, lines, 0] as const),
  ];
  let totals: LineTotals = { total: ZERO, tests: ZERO, generated: ZERO };
  for (const [file, additions, deletions] of counts) {
    const kind = codeKind(file);
    totals = {
      total: add(totals.total, additions, deletions),
      tests: kind === 'test' ? add(totals.tests, additions, deletions) : totals.tests,
      generated: kind === 'generated' ? add(totals.generated, additions, deletions) : totals.generated,
    };
  }
  return totals;
};

const countUntracked = async (root: string, file: string): Promise<number> => {
  try {
    const bytes = await readFile(path.join(root, file));
    return bytes.subarray(0, 8000).includes(0) ? 0 : countLines(bytes.toString('utf8'));
  } catch {
    return 0;
  }
};

export type RebaseOntoBaseOutcome =
  | { readonly kind: 'done'; readonly autostashConflict: boolean; readonly integratedUpstream: CommitHash | null }
  | { readonly kind: 'failed'; readonly reason: RebaseFailureReason; readonly detail: string | null };

export type RebaseFailureReason = 'notRemote' | 'localChanges' | 'untrackedFiles' | 'conflicts' | 'unmerged' | 'other';

const remoteOf = async (root: string, base: string): Promise<{ remote: string; branch: string } | null> => {
  const listed = await runGit(root, ['remote']);
  const remote = listed.stdout
    .split('\n')
    .filter((name) => name !== '' && base.startsWith(`${name}/`))
    .sort((left, right) => right.length - left.length)[0];
  if (remote === undefined) {
    return null;
  }
  const branch = base.slice(remote.length + 1);
  if (!isValidBranchName(branch)) {
    return null;
  }
  const checked = await runGit(root, ['check-ref-format', '--branch', branch]);
  return checked.code === 0 ? { remote, branch } : null;
};

const REBASE_FAILURES: readonly (readonly [RebaseFailureReason, RegExp])[] = [
  ['unmerged', /you have unmerged files|unmerged files/i],
  ['conflicts', /^CONFLICT \(|could not apply|Resolve all conflicts manually/m],
  ['untrackedFiles', /untracked working tree files would be overwritten/i],
  [
    'localChanges',
    /cannot rebase: You have unstaged changes|Your local changes to the following files would be overwritten|Please commit or stash them/i,
  ],
];

const rebaseFailure = (output: string): RebaseOntoBaseOutcome => ({
  kind: 'failed',
  reason: REBASE_FAILURES.find(([, pattern]) => pattern.test(output))?.[0] ?? 'other',
  detail: classifyRemoteFailure(output).detail,
});

export const rebaseOntoBase = async (root: string, baseRef: string): Promise<RebaseOntoBaseOutcome> => {
  const target = await remoteOf(root, shortRef(baseRef));
  if (target === null) {
    return { kind: 'failed', reason: 'notRemote', detail: null };
  }
  const tracking = `refs/remotes/${target.remote}/${target.branch}`;
  const temporary = `refs/mipa/rebase/${randomBytes(8).toString('hex')}`;
  const integrated = await integratedUpstream(root);
  const forkPoint = await runGit(root, ['merge-base', '--fork-point', tracking, 'HEAD']);
  const fork = forkPoint.code === 0 && isCommitHash(forkPoint.stdout.trim()) ? forkPoint.stdout.trim() : null;
  try {
    const fetched = await runGit(
      root,
      [
        'fetch',
        '--no-write-fetch-head',
        target.remote,
        `+refs/heads/${target.branch}:${temporary}`,
        `+refs/heads/${target.branch}:${tracking}`,
      ],
      await networkOptions(root),
    );
    if (fetched.code !== 0) {
      return rebaseFailure(`${fetched.stderr}\n${fetched.stdout}`);
    }
    const hasHead = (await verify(root, 'HEAD')) !== null;
    const args = !hasHead
      ? ['merge', '--ff-only', temporary]
      : fork === null
        ? ['rebase', temporary]
        : ['rebase', '--onto', temporary, fork];
    const rebased = await runGit(root, args, { readOnly: false, skipEditor: true });
    const output = `${rebased.stderr}\n${rebased.stdout}`;
    if (rebased.code !== 0) {
      return rebaseFailure(output);
    }
    return {
      kind: 'done',
      autostashConflict: /Applying autostash resulted in conflicts/i.test(output),
      integratedUpstream: integrated,
    };
  } finally {
    await runGit(root, ['update-ref', '-d', temporary], { readOnly: false });
  }
};

const GLOB_CHARACTERS = /[*?[\]\\]/g;

const segmentsMatch = (label: string, query: string): boolean => {
  const wanted = query.split('/');
  const parts = label.split('/');
  const anchoredStart = !query.startsWith('/');
  const anchoredEnd = !query.endsWith('/');
  const needles = wanted.filter((part, index) => part !== '' || (index !== 0 && index !== wanted.length - 1));
  for (let start = 0; start + needles.length <= parts.length; start += 1) {
    if (anchoredStart && anchoredEnd && needles.length !== parts.length) {
      continue;
    }
    if (needles.every((needle, index) => (parts[start + index] ?? '').includes(needle))) {
      return true;
    }
  }
  return false;
};

export const matchesBaseQuery = (label: string, rawQuery: string): boolean => {
  const query = rawQuery.trim().toLowerCase().replace(GLOB_CHARACTERS, '');
  const lower = label.toLowerCase();
  if (query === '' || lower.includes(query)) {
    return true;
  }
  return query.includes('/') && segmentsMatch(lower, query);
};

export const searchBaseRefs = async (root: string, query: string, limit: number): Promise<string[]> => {
  const listed = await runGit(root, [
    'for-each-ref',
    '--sort=refname',
    '--sort=-committerdate',
    '--format=%(refname)%00%(symref)',
    'refs/heads',
    'refs/remotes',
  ]);
  const refs: string[] = [];
  for (const line of listed.stdout.split('\n')) {
    const [ref = '', symref = ''] = line.split('\0');
    if (ref !== '' && symref === '' && matchesBaseQuery(shortRef(ref), query)) {
      refs.push(ref);
      if (refs.length >= limit) {
        break;
      }
    }
  }
  return refs;
};

export const rebaseAutoStash = async (root: string): Promise<boolean> =>
  (await runGit(root, ['config', '--bool', '--get', '--default=false', 'rebase.autoStash'])).stdout.trim() === 'true';

export const integratedUpstream = async (root: string): Promise<CommitHash | null> => {
  const upstream = await verify(root, '@{upstream}');
  if (upstream === null) {
    return null;
  }
  const ancestor = await runGit(root, ['merge-base', '--is-ancestor', upstream, 'HEAD']);
  return ancestor.code === 0 ? upstream : null;
};

export type HistoryRange = { readonly mode: 'branch'; readonly base: CommitHash } | { readonly mode: 'recent' };

export const historyRange = async (root: string, baseRef: string | null): Promise<HistoryRange> => {
  const branch = await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const name = branch.stdout.trim();
  if (branch.code !== 0 || name === '' || baseRef === null) {
    return { mode: 'recent' };
  }
  const base = await resolveBase(root, baseRef);
  if (base === null) {
    return { mode: 'recent' };
  }
  const remotes = (await runGit(root, ['remote'])).stdout.split('\n').filter((remote) => remote !== '');
  const short = shortRef(baseRef);
  const ownCopy = short === name || remotes.some((remote) => short === `${remote}/${name}`);
  return ownCopy ? { mode: 'recent' } : { mode: 'branch', base };
};
