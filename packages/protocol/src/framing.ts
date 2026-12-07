export const MAX_LINE_LENGTH = 16 * 1024 * 1024;

export class FrameTooLargeError extends Error {
  override readonly name = 'FrameTooLargeError';
}

export const encodeMessage = (message: unknown): string => `${JSON.stringify(message)}\n`;

export class LineDecoder {
  #pending = '';
  readonly #maxLineLength: number;

  constructor(maxLineLength = MAX_LINE_LENGTH) {
    this.#maxLineLength = maxLineLength;
  }

  push(chunk: string): string[] {
    const parts = (this.#pending + chunk).split('\n');
    this.#pending = parts.pop() ?? '';
    if (this.#pending.length > this.#maxLineLength) {
      this.#pending = '';
      throw new FrameTooLargeError(`line exceeds ${this.#maxLineLength} characters`);
    }
    return parts.filter((line) => line.length > 0);
  }
}
