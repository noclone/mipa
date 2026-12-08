import { readFile } from 'node:fs/promises';
import { PromptAttachment } from '@mipa/protocol';
import { z } from 'zod';
import { writeAtomically } from '../atomic-file';

export const QUEUED_MESSAGES_FORMAT = 'mipa-queued-messages';
export const QUEUED_MESSAGES_VERSION = 1;

export const StoredMessage = z.object({
  id: z.string().min(1),
  text: z.string(),
  attachments: z.array(PromptAttachment),
  at: z.number(),
});
export type StoredMessage = z.infer<typeof StoredMessage>;

const QueuedMessagesFile = z.object({
  format: z.literal(QUEUED_MESSAGES_FORMAT),
  version: z.literal(QUEUED_MESSAGES_VERSION),
  conversations: z.record(z.string(), z.array(StoredMessage)),
});
type QueuedMessagesFile = z.infer<typeof QueuedMessagesFile>;

export interface QueuedMessagesOptions {
  onError(error: unknown): void;
}

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';

export class QueuedMessageStore {
  readonly #file: string | null;
  readonly #options: QueuedMessagesOptions;
  readonly #queues = new Map<string, readonly StoredMessage[]>();
  #closed = false;
  #writing: Promise<void> = Promise.resolve();

  constructor(file: string | null, options: QueuedMessagesOptions) {
    this.#file = file;
    this.#options = options;
  }

  async open(): Promise<void> {
    const saved = await this.#read();
    for (const [conversationId, messages] of Object.entries(saved?.conversations ?? {})) {
      if (messages.length > 0) {
        this.#queues.set(conversationId, messages);
      }
    }
  }

  conversations(): string[] {
    return [...this.#queues.keys()];
  }

  messages(conversationId: string): readonly StoredMessage[] {
    return this.#queues.get(conversationId) ?? [];
  }

  set(conversationId: string, messages: readonly StoredMessage[]): void {
    if (this.#closed) {
      return;
    }
    if (messages.length === 0) {
      if (!this.#queues.delete(conversationId)) {
        return;
      }
    } else {
      this.#queues.set(conversationId, [...messages]);
    }
    void this.#save();
  }

  forget(keep: (conversationId: string) => boolean): void {
    const dropped = [...this.#queues.keys()].filter((conversationId) => !keep(conversationId));
    for (const conversationId of dropped) {
      this.#queues.delete(conversationId);
    }
    if (dropped.length > 0) {
      void this.#save();
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#writing;
  }

  #save(): Promise<void> {
    const file = this.#file;
    if (file === null) {
      return this.#writing;
    }
    const content: QueuedMessagesFile = {
      format: QUEUED_MESSAGES_FORMAT,
      version: QUEUED_MESSAGES_VERSION,
      conversations: Object.fromEntries([...this.#queues].map(([id, messages]) => [id, [...messages]])),
    };
    this.#writing = this.#writing
      .then(() => writeAtomically(file, `${JSON.stringify(content)}\n`))
      .catch((error: unknown) => this.#options.onError(error));
    return this.#writing;
  }

  async #read(): Promise<QueuedMessagesFile | null> {
    if (this.#file === null) {
      return null;
    }
    let content: string;
    try {
      content = await readFile(this.#file, 'utf8');
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }
      throw error;
    }
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch (error) {
      this.#options.onError(new Error(`ignoring an unreadable queued messages file: ${String(error)}`));
      return null;
    }
    const parsed = QueuedMessagesFile.safeParse(data);
    if (!parsed.success) {
      this.#options.onError(new Error(`ignoring an unreadable queued messages file: ${z.prettifyError(parsed.error)}`));
      return null;
    }
    return parsed.data;
  }
}
