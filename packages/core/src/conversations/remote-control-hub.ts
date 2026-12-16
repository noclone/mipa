import type { Conversation, ConversationId } from '@mipa/protocol';
import type { Prompt, SessionMirror } from './provider';

export interface TranscriptReplay {
  readonly sessionId: string;
  readonly directory: string;
}

export interface RemoteControlHub {
  mirror(conversationId: ConversationId): SessionMirror;
  prompted(conversationId: ConversationId, messageId: string, prompt: Prompt): void;
  settled(conversationId: ConversationId, requestId: string): void;
  create(conversation: Conversation): Promise<string>;
  connect(conversationId: ConversationId, sessionId: string, replay: TranscriptReplay | null): void;
  disconnect(conversationId: ConversationId): Promise<void>;
}
