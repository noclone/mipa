import { type ImageMediaType, MAX_IMAGE_BYTES } from '@mipa/protocol';

export type PhoneFileDownload =
  | { readonly kind: 'downloaded'; readonly bytes: Buffer }
  | { readonly kind: 'failed'; readonly reason: string };

export interface PhoneFiles {
  download(fileUuid: string): Promise<PhoneFileDownload>;
}

export interface ClaudeAiFilesOptions {
  accessToken(): Promise<string | null>;
  readonly baseUrl: string;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 30_000;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const startsWith = (bytes: Uint8Array, offset: number, signature: readonly number[]): boolean =>
  bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);

const ascii = (text: string): number[] => [...text].map((character) => character.charCodeAt(0));

export const imageMediaType = (bytes: Uint8Array): ImageMediaType | null => {
  if (startsWith(bytes, 0, [0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }
  if (startsWith(bytes, 0, ascii('GIF87a')) || startsWith(bytes, 0, ascii('GIF89a'))) {
    return 'image/gif';
  }
  if (startsWith(bytes, 0, ascii('RIFF')) && startsWith(bytes, 8, ascii('WEBP'))) {
    return 'image/webp';
  }
  return null;
};

export class ClaudeAiFiles implements PhoneFiles {
  readonly #options: ClaudeAiFilesOptions;
  readonly #maxBytes: number;
  readonly #fetch: typeof fetch;

  constructor(options: ClaudeAiFilesOptions) {
    this.#options = options;
    this.#maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
    this.#fetch = options.fetch ?? fetch;
  }

  async download(fileUuid: string): Promise<PhoneFileDownload> {
    const route = `/api/oauth/files/${encodeURIComponent(fileUuid)}/content`;
    const url = new URL(route, this.#options.baseUrl);
    if (fileUuid === '' || url.pathname !== route) {
      return { kind: 'failed', reason: 'the file id is not a single path segment' };
    }
    const token = await this.#options.accessToken();
    if (token === null) {
      return { kind: 'failed', reason: 'no claude.ai login' };
    }
    try {
      const response = await this.#fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return { kind: 'failed', reason: `status ${response.status}` };
      }
      const length = Number(response.headers.get('content-length'));
      if (Number.isFinite(length) && length > this.#maxBytes) {
        await response.body?.cancel();
        return { kind: 'failed', reason: `${length} bytes, above the limit` };
      }
      return await this.#read(response);
    } catch (error) {
      return { kind: 'failed', reason: messageOf(error) };
    }
  }

  async #read(response: Response): Promise<PhoneFileDownload> {
    const reader = response.body?.getReader();
    if (reader === undefined) {
      return { kind: 'failed', reason: 'empty response' };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > this.#maxBytes) {
        await reader.cancel();
        return { kind: 'failed', reason: 'above the size limit' };
      }
      chunks.push(value);
    }
    return { kind: 'downloaded', bytes: Buffer.concat(chunks, total) };
  }
}
