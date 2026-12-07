import type { DiffSide, FileDiff } from '@mipa/protocol';

export type DiffContent =
  | { readonly kind: 'text'; readonly original: string; readonly modified: string }
  | { readonly kind: 'notice'; readonly message: string };

const textOf = (side: DiffSide): string | null => {
  switch (side.kind) {
    case 'text':
      return side.text;
    case 'missing':
      return '';
    default:
      return null;
  }
};

export type WholeFileTint = 'added' | 'deleted' | null;

export const wholeFileTint = (original: string, modified: string): WholeFileTint => {
  if (original.length === 0 && modified.length > 0) {
    return 'added';
  }
  if (modified.length === 0 && original.length > 0) {
    return 'deleted';
  }
  return null;
};

export const diffContent = (file: FileDiff): DiffContent => {
  const kinds = [file.original.kind, file.modified.kind];
  if (kinds.includes('binary')) {
    return { kind: 'notice', message: 'Binary file not shown.' };
  }
  if (kinds.includes('tooLarge')) {
    return { kind: 'notice', message: 'This file is too large to show.' };
  }
  return { kind: 'text', original: textOf(file.original) ?? '', modified: textOf(file.modified) ?? '' };
};
