import type { DraftAttachment } from './attachments';

export type DraftPart =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'image'; readonly attachmentId: string };

export type Draft = readonly DraftPart[];

export const EMPTY_DRAFT: Draft = [];

export const draftFromText = (text: string): Draft => (text === '' ? EMPTY_DRAFT : [{ kind: 'text', text }]);

export const isDraftBlank = (draft: Draft): boolean =>
  draft.every((part) => part.kind === 'text' && part.text.trim() === '');

export const imageNumber = (attachments: readonly DraftAttachment[], attachmentId: string): number | null => {
  const position = attachments
    .filter((attachment) => attachment.kind === 'image')
    .findIndex((attachment) => attachment.id === attachmentId);
  return position === -1 ? null : position + 1;
};

export const imageLabel = (attachments: readonly DraftAttachment[], attachmentId: string): string => {
  const number = imageNumber(attachments, attachmentId);
  return number === null ? 'Image removed' : `Image #${number}`;
};

export const draftPromptText = (draft: Draft, attachments: readonly DraftAttachment[]): string =>
  draft
    .map((part) => {
      if (part.kind === 'text') {
        return part.text;
      }
      const number = imageNumber(attachments, part.attachmentId);
      return number === null ? '' : `[Image #${number}]`;
    })
    .join('')
    .trim();

export const draftAfterRewind = (text: string, draft: Draft): Draft =>
  isDraftBlank(draft) ? draftFromText(text) : [{ kind: 'text', text: `${text}\n\n` }, ...draft];

export const sameDraft = (left: Draft, right: Draft): boolean =>
  left.length === right.length &&
  left.every((part, position) => {
    const other = right[position];
    if (other === undefined || other.kind !== part.kind) {
      return false;
    }
    return part.kind === 'text'
      ? other.kind === 'text' && other.text === part.text
      : other.kind === 'image' && other.attachmentId === part.attachmentId;
  });
