import type { SubmoduleCommit, SubmoduleMove } from '@mipa/protocol';
import { shortHash } from '../git/graph-actions';

export interface SubmoduleCommitLine {
  readonly sign: '+' | '-';
  readonly hash: string;
  readonly subject: string;
}

export interface SubmoduleSummary {
  readonly title: string;
  readonly lines: readonly SubmoduleCommitLine[];
  readonly note: string | null;
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const titleOf = (move: SubmoduleMove): string => {
  if (move.from === null && move.to === null) {
    return 'Submodule';
  }
  if (move.from === null) {
    return `Submodule added at ${shortHash(move.to ?? '')}`;
  }
  if (move.to === null) {
    return `Submodule removed, was at ${shortHash(move.from)}`;
  }
  return move.from === move.to
    ? `Submodule at ${shortHash(move.to)}`
    : `Submodule moved from ${shortHash(move.from)} to ${shortHash(move.to)}`;
};

const linesOf = (sign: '+' | '-', commits: readonly SubmoduleCommit[]): SubmoduleCommitLine[] =>
  commits.map((commit) => ({ sign, hash: shortHash(commit.hash), subject: commit.subject }));

export const submoduleSummary = (move: SubmoduleMove): SubmoduleSummary => {
  const title = titleOf(move);
  const commits = move.commits;
  if (commits === null) {
    return { title, lines: [], note: null };
  }
  if (commits.kind === 'unavailable') {
    return {
      title,
      lines: [],
      note: 'The commits between them are not available: the submodule is not checked out here or does not have them.',
    };
  }
  const counts = [
    ...(commits.added.length > 0 ? [`${plural(commits.added.length, 'commit')} added`] : []),
    ...(commits.removed.length > 0 ? [`${plural(commits.removed.length, 'commit')} removed`] : []),
  ];
  return {
    title: counts.length === 0 ? title : `${title} · ${counts.join(', ')}${commits.more ? ' and more' : ''}`,
    lines: [...linesOf('+', commits.added), ...linesOf('-', commits.removed)],
    note: commits.more ? 'Only the first commits are listed.' : null,
  };
};
