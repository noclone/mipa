import { type FSWatcher, watch } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ClipboardEntry, ConversationId } from '@mipa/protocol';

export const KEPT_COPIES = 20;
export const PREVIEW_LENGTH = 200;
const COPY_SUFFIX = '.copy';
const STORED_SUFFIX = '.txt';
const CONVERSATION_ID = /^[A-Za-z0-9_-]+$/;

export type ClipboardListener = (conversationId: ConversationId, entry: ClipboardEntry) => void;

export interface ClipboardLogOptions {
  onError(error: unknown): void;
}

const previewOf = (text: string): string => {
  const trimmed = text.trim();
  return trimmed.length > PREVIEW_LENGTH ? `${trimmed.slice(0, PREVIEW_LENGTH - 1)}…` : trimmed;
};

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';

const parseInboxName = (name: string): { conversationId: string; stamp: string } | null => {
  if (name.startsWith('.') || !name.endsWith(COPY_SUFFIX)) {
    return null;
  }
  const [conversationId = '', stamp = '', pid = ''] = name.slice(0, -COPY_SUFFIX.length).split('.');
  return CONVERSATION_ID.test(conversationId) && /^\d+$/.test(stamp) && /^\d+$/.test(pid)
    ? { conversationId, stamp: `${stamp}-${pid}` }
    : null;
};

export class ClipboardLog {
  readonly #root: string;
  readonly #options: ClipboardLogOptions;
  readonly #listeners = new Set<ClipboardListener>();
  #watcher: FSWatcher | null = null;
  #draining: Promise<void> = Promise.resolve();

  constructor(root: string, options: ClipboardLogOptions) {
    this.#root = root;
    this.#options = options;
  }

  get inbox(): string {
    return path.join(this.#root, 'inbox');
  }

  async open(): Promise<void> {
    await mkdir(this.inbox, { recursive: true, mode: 0o700 });
    await chmod(this.#root, 0o700);
    await chmod(this.inbox, 0o700);
    this.#watcher = watch(this.inbox, () => this.#drain());
    this.#watcher.on('error', (error) => this.#options.onError(error));
    this.#drain();
    await this.#draining;
  }

  close(): void {
    this.#watcher?.close();
    this.#watcher = null;
  }

  subscribe(listener: ClipboardListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async entries(conversationId: ConversationId): Promise<ClipboardEntry[]> {
    const stored = await this.#stored(conversationId);
    const entries = await Promise.all(stored.map(async (name) => await this.#entry(conversationId, name)));
    return entries.filter((entry): entry is ClipboardEntry => entry !== null).reverse();
  }

  async text(conversationId: ConversationId, entryId: string): Promise<string | null> {
    if (!CONVERSATION_ID.test(conversationId) || !/^\d+-\d+$/.test(entryId)) {
      return null;
    }
    try {
      return await readFile(path.join(this.#root, conversationId, `${entryId}${STORED_SUFFIX}`), 'utf8');
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }
      throw error;
    }
  }

  async forget(conversationId: ConversationId): Promise<void> {
    if (CONVERSATION_ID.test(conversationId)) {
      await rm(path.join(this.#root, conversationId), { recursive: true, force: true });
    }
  }

  #drain(): void {
    this.#draining = this.#draining
      .then(async () => {
        for (const name of await readdir(this.inbox)) {
          const parsed = parseInboxName(name);
          if (parsed !== null) {
            await this.#store(name, parsed.conversationId, parsed.stamp);
          }
        }
      })
      .catch((error: unknown) => this.#options.onError(error));
  }

  async #store(name: string, conversationId: string, stamp: string): Promise<void> {
    const directory = path.join(this.#root, conversationId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const target = path.join(directory, `${stamp}${STORED_SUFFIX}`);
    await rename(path.join(this.inbox, name), target);
    await chmod(target, 0o600);
    const stored = await this.#stored(conversationId);
    for (const old of stored.slice(0, Math.max(0, stored.length - KEPT_COPIES))) {
      await rm(path.join(directory, old), { force: true });
    }
    const entry = await this.#entry(conversationId, `${stamp}${STORED_SUFFIX}`);
    if (entry !== null) {
      for (const listener of this.#listeners) {
        listener(conversationId as ConversationId, entry);
      }
    }
  }

  async #stored(conversationId: string): Promise<string[]> {
    if (!CONVERSATION_ID.test(conversationId)) {
      return [];
    }
    try {
      const names = await readdir(path.join(this.#root, conversationId));
      return names
        .filter((name) => /^\d+-\d+\.txt$/.test(name))
        .sort((left, right) => {
          const [leftStamp = '0'] = left.split('-');
          const [rightStamp = '0'] = right.split('-');
          return BigInt(leftStamp) < BigInt(rightStamp) ? -1 : BigInt(leftStamp) > BigInt(rightStamp) ? 1 : 0;
        });
    } catch (error) {
      if (isMissing(error)) {
        return [];
      }
      throw error;
    }
  }

  async #entry(conversationId: string, name: string): Promise<ClipboardEntry | null> {
    try {
      const file = path.join(this.#root, conversationId, name);
      const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
      const [stamp = '0'] = name.split('-');
      return {
        id: name.slice(0, -STORED_SUFFIX.length),
        at: Number(BigInt(stamp) / 1_000_000n),
        preview: previewOf(text),
        length: info.size,
      };
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }
      throw error;
    }
  }
}
