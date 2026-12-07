import type { ConversationId } from '@mipa/protocol';
import type { CoreConnection } from '../core/connection';

export const COPIED_MS = 1500;

export const copyAgain = async (
  core: CoreConnection,
  conversationId: ConversationId,
  entryId: string,
): Promise<boolean> => {
  const { text } = await core.requestQuietly('conversation.clipboardText', { conversationId, entryId });
  if (text === null) {
    return false;
  }
  await navigator.clipboard.writeText(text);
  return true;
};

export const copyLength = (length: number): string =>
  length < 1024 ? `${length} ${length === 1 ? 'character' : 'characters'}` : `${Math.round(length / 1024)} KB`;
