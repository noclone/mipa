import type { GitChange, GitSection } from '@mipa/protocol';

export interface DiscardText {
  readonly title: string;
  readonly message: string;
  readonly subject: string;
  readonly confirmLabel: string;
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const fileCount = (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`;

export const discardFileText = (section: GitSection, change: GitChange): DiscardText => {
  const name = baseName(change.path);
  if (section === 'changes' && change.kind === 'untracked') {
    return {
      title: `Delete "${name}"?`,
      message: 'This will permanently delete this untracked file. This cannot be undone.',
      subject: change.path,
      confirmLabel: 'Delete',
    };
  }
  return {
    title: `Discard changes to "${name}"?`,
    message:
      section === 'staged'
        ? 'This will unstage and revert the staged changes to this file. This cannot be undone.'
        : 'This will revert the unstaged changes to this file. This cannot be undone.',
    subject: change.path,
    confirmLabel: 'Discard',
  };
};

export const discardSectionText = (section: GitSection, changes: readonly GitChange[]): DiscardText =>
  section === 'staged'
    ? {
        title: 'Discard all staged changes?',
        message:
          'This will unstage and revert all staged changes. Staged new files will be deleted. This cannot be undone.',
        subject: fileCount(changes.length),
        confirmLabel: 'Discard all',
      }
    : {
        title: 'Discard all unstaged changes?',
        message: `This will revert unstaged changes and permanently delete any untracked files among these ${fileCount(changes.length)}. This cannot be undone.`,
        subject: fileCount(changes.length),
        confirmLabel: 'Discard all',
      };
