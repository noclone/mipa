import type { ConversationStatus } from '@mipa/protocol';
import type { DraftAttachment } from './attachments';
import type { Draft } from './draft';

export interface SuggestionContext {
  readonly status: ConversationStatus;
  readonly draft: Draft;
  readonly attachments: readonly DraftAttachment[];
  readonly sideMode: boolean;
}

type SuggestionKey = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>;

const isEmpty = (draft: Draft, attachments: readonly DraftAttachment[]): boolean =>
  attachments.length === 0 && draft.every((part) => part.kind === 'text' && part.text === '');

export const offeredSuggestion = ({ status, draft, attachments, sideMode }: SuggestionContext): string | null =>
  status.suggestion !== null && status.activity === 'idle' && !sideMode && isEmpty(draft, attachments)
    ? status.suggestion
    : null;

export const takesSuggestion = (event: SuggestionKey): boolean =>
  (event.key === 'Tab' || event.key === 'ArrowRight') &&
  !event.shiftKey &&
  !event.ctrlKey &&
  !event.altKey &&
  !event.metaKey;
