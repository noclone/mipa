import { describe, expect, it } from 'vitest';
import { ClaudeAiFiles, imageMediaType } from './phone-files';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const filesWith = (
  respond: (url: string, init: RequestInit | undefined) => Response,
  options: { token?: string | null; maxBytes?: number } = {},
) => {
  const requests: { url: string; authorization: string | null }[] = [];
  const files = new ClaudeAiFiles({
    accessToken: async () => (options.token === undefined ? 'token-1' : options.token),
    baseUrl: 'https://api.example.com',
    ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    fetch: async (input, init) => {
      const url = String(input);
      requests.push({ url, authorization: new Headers(init?.headers).get('authorization') });
      return respond(url, init);
    },
  });
  return { files, requests };
};

describe('imageMediaType', () => {
  it('recognises the image formats a prompt accepts from their first bytes', () => {
    expect(imageMediaType(JPEG)).toBe('image/jpeg');
    expect(imageMediaType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(imageMediaType(Buffer.from('GIF89a...'))).toBe('image/gif');
    expect(imageMediaType(Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 '))).toBe('image/webp');
    expect(imageMediaType(Buffer.from('%PDF-1.7'))).toBeNull();
    expect(imageMediaType(Buffer.from([0xff]))).toBeNull();
  });
});

describe('ClaudeAiFiles', () => {
  it('downloads a file with the stored login', async () => {
    const { files, requests } = filesWith(() => new Response(JPEG));
    const download = await files.download('bcf8b4d5-2cc9-4b0e-ba92-bf0564eb3d73');
    expect(download).toEqual({ kind: 'downloaded', bytes: JPEG });
    expect(requests).toEqual([
      {
        url: 'https://api.example.com/api/oauth/files/bcf8b4d5-2cc9-4b0e-ba92-bf0564eb3d73/content',
        authorization: 'Bearer token-1',
      },
    ]);
  });

  it('refuses an id that would leave the files route', async () => {
    const { files, requests } = filesWith(() => new Response(JPEG));
    expect((await files.download('../../v1/messages')).kind).toBe('downloaded');
    expect(requests[0]?.url).toBe('https://api.example.com/api/oauth/files/..%2F..%2Fv1%2Fmessages/content');
    for (const id of ['', '..']) {
      await expect(files.download(id)).resolves.toEqual({
        kind: 'failed',
        reason: 'the file id is not a single path segment',
      });
    }
    expect(requests).toHaveLength(1);
  });

  it('fails without a login, on an error status or on a network error', async () => {
    await expect(filesWith(() => new Response(JPEG), { token: null }).files.download('f1')).resolves.toEqual({
      kind: 'failed',
      reason: 'no claude.ai login',
    });
    await expect(filesWith(() => new Response('gone', { status: 404 })).files.download('f1')).resolves.toEqual({
      kind: 'failed',
      reason: 'status 404',
    });
    await expect(
      filesWith(() => {
        throw new Error('offline');
      }).files.download('f1'),
    ).resolves.toEqual({ kind: 'failed', reason: 'offline' });
  });

  it('stops at the size limit, announced or not', async () => {
    const announced = filesWith(() => new Response(Buffer.alloc(10), { headers: { 'content-length': '10' } }), {
      maxBytes: 8,
    });
    await expect(announced.files.download('f1')).resolves.toEqual({
      kind: 'failed',
      reason: '10 bytes, above the limit',
    });
    const streamed = filesWith(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(5));
              controller.enqueue(new Uint8Array(5));
              controller.close();
            },
          }),
        ),
      { maxBytes: 8 },
    );
    await expect(streamed.files.download('f1')).resolves.toEqual({ kind: 'failed', reason: 'above the size limit' });
  });
});
