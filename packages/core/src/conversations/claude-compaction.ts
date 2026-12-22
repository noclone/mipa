import type { ProviderListener } from './provider';

const SYNTHETIC_MODEL = '<synthetic>';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export class ClaudeCompaction {
  readonly #listener: Pick<ProviderListener, 'compacting' | 'update'>;
  readonly #newId: () => string;
  #running = false;
  #failure: string | null = null;

  constructor(listener: Pick<ProviderListener, 'compacting' | 'update'>, newId: () => string) {
    this.#listener = listener;
    this.#newId = newId;
  }

  consume(message: unknown, interrupting: boolean): void {
    if (!isRecord(message)) {
      return;
    }
    if (message.type === 'system') {
      this.#system(message, interrupting);
    } else if (message.type === 'result') {
      this.#end();
      this.#report();
    } else if (
      (message.type === 'assistant' || message.type === 'stream_event') &&
      message.parent_tool_use_id == null
    ) {
      if (isRecord(message.message) && message.message.model === SYNTHETIC_MODEL) {
        this.#failure = null;
      }
      this.#report();
    }
  }

  #system(message: Record<string, unknown>, interrupting: boolean): void {
    if (message.subtype === 'compact_boundary') {
      this.#end();
    } else if (message.subtype === 'status' && message.status === 'compacting') {
      this.#failure = null;
      if (!this.#running) {
        this.#running = true;
        this.#listener.compacting(true);
      }
    } else if (message.subtype === 'status' && message.compact_result !== undefined) {
      this.#end();
      if (message.compact_result === 'failed' && !interrupting) {
        this.#failure = typeof message.compact_error === 'string' ? message.compact_error : 'unknown error';
      }
    }
  }

  #end(): void {
    if (this.#running) {
      this.#running = false;
      this.#listener.compacting(false);
    }
  }

  #report(): void {
    if (this.#failure === null) {
      return;
    }
    const text = `The conversation could not be compacted: ${this.#failure}`;
    this.#failure = null;
    this.#listener.update({ type: 'item', item: { kind: 'notice', id: this.#newId(), level: 'error', text } });
  }
}
