import type { TokenUsage } from '@mipa/protocol';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

export const NO_TOKENS: TokenUsage = { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 };

export const addTokens = (left: TokenUsage, right: TokenUsage): TokenUsage => ({
  input: left.input + right.input,
  cacheCreation: left.cacheCreation + right.cacheCreation,
  cacheRead: left.cacheRead + right.cacheRead,
  output: left.output + right.output,
});

const usageFrom = (usage: Record<string, unknown>): TokenUsage => ({
  input: count(usage.input_tokens),
  cacheCreation: count(usage.cache_creation_input_tokens),
  cacheRead: count(usage.cache_read_input_tokens),
  output: count(usage.output_tokens),
});

const largest = (left: TokenUsage, right: TokenUsage): TokenUsage => ({
  input: Math.max(left.input, right.input),
  cacheCreation: Math.max(left.cacheCreation, right.cacheCreation),
  cacheRead: Math.max(left.cacheRead, right.cacheRead),
  output: Math.max(left.output, right.output),
});

const STREAM_KEY_MAIN = '';

export class TokenMeter {
  readonly #byMessage = new Map<string, TokenUsage>();
  readonly #streaming = new Map<string, string>();

  add(message: unknown): boolean {
    if (!isRecord(message)) {
      return false;
    }
    if (message.type === 'assistant') {
      const body = message.message;
      return isRecord(body) && typeof body.id === 'string' && isRecord(body.usage)
        ? this.#record(body.id, usageFrom(body.usage))
        : false;
    }
    if (message.type === 'stream_event' && isRecord(message.event)) {
      return this.#streamEvent(
        typeof message.parent_tool_use_id === 'string' ? message.parent_tool_use_id : STREAM_KEY_MAIN,
        message.event,
      );
    }
    return false;
  }

  #streamEvent(stream: string, event: Record<string, unknown>): boolean {
    if (event.type === 'message_start' && isRecord(event.message) && typeof event.message.id === 'string') {
      this.#streaming.set(stream, event.message.id);
      return isRecord(event.message.usage) ? this.#record(event.message.id, usageFrom(event.message.usage)) : false;
    }
    const id = this.#streaming.get(stream);
    if (event.type === 'message_delta' && id !== undefined && isRecord(event.usage)) {
      return this.#record(id, usageFrom(event.usage));
    }
    return false;
  }

  #record(id: string, usage: TokenUsage): boolean {
    const known = this.#byMessage.get(id);
    const next = known === undefined ? usage : largest(known, usage);
    if (known !== undefined && JSON.stringify(known) === JSON.stringify(next)) {
      return false;
    }
    this.#byMessage.set(id, next);
    return true;
  }

  total(): TokenUsage {
    let total = NO_TOKENS;
    for (const usage of this.#byMessage.values()) {
      total = addTokens(total, usage);
    }
    return total;
  }

  clear(): void {
    this.#byMessage.clear();
    this.#streaming.clear();
  }
}
