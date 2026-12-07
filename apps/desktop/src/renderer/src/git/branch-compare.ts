import type { BranchCompare, GitCommit, GitStatus } from '@mipa/protocol';
import { relativeAge } from './branch-picker';

export type ChangeScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'uncommitted' }
  | { readonly kind: 'commit'; readonly commit: GitCommit };

export const ALL_CHANGES: ChangeScope = { kind: 'all' };

export const COMMIT_FILTER_THRESHOLD = 10;
export const SCOPE_COMMIT_LIMIT = 50;

export const shortRef = (ref: string): string => ref.replace(/^refs\/(?:remotes|heads|tags)\//, '');

export const effectiveBase = (pinned: string | null, fallback: string | null): string | null => pinned ?? fallback;

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export interface CompareChip {
  readonly text: string;
  readonly title: string;
}

export const compareChips = (compare: BranchCompare | null): CompareChip[] => {
  if (compare?.status !== 'ready') {
    return [];
  }
  const ref = shortRef(compare.baseRef);
  return [
    ...(compare.ahead > 0
      ? [{ text: `↑${compare.ahead}`, title: `${plural(compare.ahead, 'commit', 'commits')} ahead of ${ref}` }]
      : []),
    ...(compare.behind > 0
      ? [{ text: `↓${compare.behind}`, title: `${plural(compare.behind, 'commit', 'commits')} behind ${ref}` }]
      : []),
  ];
};

export const uncommittedCount = (status: GitStatus): number =>
  new Set([
    ...status.conflicts.map((entry) => entry.path),
    ...status.staged.map((entry) => entry.path),
    ...status.changes.map((entry) => entry.path),
  ]).size;

export const allChangesDetail = (status: GitStatus, compare: BranchCompare | null): string => {
  if (compare?.status === 'noMergeBase') {
    return `No shared history with ${shortRef(compare.baseRef)}`;
  }
  const files = plural(allChangesCount(status, compare), 'file', 'files');
  return compare?.status === 'ready' && compare.ahead > 0
    ? `${files} · ${plural(compare.ahead, 'commit', 'commits')}`
    : files;
};

export const allChangesCount = (status: GitStatus, compare: BranchCompare | null): number => {
  const uncommitted = [...status.conflicts, ...status.staged, ...status.changes].map((entry) => entry.path);
  const committed = compare?.status === 'ready' ? compare.changes.map((entry) => entry.path) : [];
  return new Set([...uncommitted, ...committed]).size;
};

export const uncommittedDetail = (status: GitStatus): string => {
  const count = uncommittedCount(status);
  return count === 0 ? 'None' : plural(count, 'file', 'files');
};

export const commitDetail = (commit: GitCommit, now: number): string =>
  `${commit.hash.slice(0, 7)} · ${commit.authorName} · ${relativeAge(commit.authoredAt * 1000, now)}`;

export const filterCommits = (commits: readonly GitCommit[], query: string): GitCommit[] => {
  const needle = query.trim().toLowerCase();
  if (needle === '') {
    return [...commits];
  }
  return commits.filter(
    (commit) =>
      commit.subject.toLowerCase().includes(needle) ||
      commit.hash.startsWith(needle) ||
      commit.authorName.toLowerCase().includes(needle),
  );
};

export const scopeLabel = (scope: ChangeScope): string => {
  switch (scope.kind) {
    case 'all':
      return 'All changes';
    case 'uncommitted':
      return 'Uncommitted';
    case 'commit':
      return scope.commit.subject;
  }
};

export const sameScope = (left: ChangeScope, right: ChangeScope): boolean =>
  left.kind === right.kind &&
  (left.kind !== 'commit' || (right.kind === 'commit' && left.commit.hash === right.commit.hash));

export interface RebaseMark {
  readonly branch: string;
  readonly upstreamRevision: string;
  readonly behind: number | null;
}

export const markAfterRebase = (branch: string | null, integratedUpstream: string | null): RebaseMark | null =>
  branch === null || integratedUpstream === null
    ? null
    : { branch, upstreamRevision: integratedUpstream, behind: null };

export const followRebaseMark = (mark: RebaseMark | null, status: GitStatus): RebaseMark | null => {
  if (mark === null) {
    return null;
  }
  const upstream = status.upstream;
  if (status.branch !== mark.branch || upstream === null || upstream.revision !== mark.upstreamRevision) {
    return null;
  }
  const diverged = upstream.ahead > 0 && upstream.behind > 0;
  if (mark.behind === null) {
    return diverged ? { ...mark, behind: upstream.behind } : mark;
  }
  return diverged && upstream.behind === mark.behind ? mark : null;
};

export const suppressesPull = (mark: RebaseMark | null): boolean => mark !== null && mark.behind !== null;

export const BASE_REF_SEARCH_LIMIT = 20;
export const BASE_REF_SEARCH_DELAY_MS = 200;

export const fullBaseRef = (ref: string): string => {
  if (ref.startsWith('refs/')) {
    return ref;
  }
  return ref === 'main' || ref === 'master' ? `refs/heads/${ref}` : `refs/remotes/${ref}`;
};

export const baseRefLabels = (refs: readonly string[]): Map<string, string> => {
  const counts = new Map<string, number>();
  for (const ref of refs) {
    counts.set(shortRef(ref), (counts.get(shortRef(ref)) ?? 0) + 1);
  }
  return new Map(refs.map((ref) => [ref, (counts.get(shortRef(ref)) ?? 0) > 1 ? ref : shortRef(ref)]));
};
